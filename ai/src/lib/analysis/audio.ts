import { clamp } from "../format";

export const FRAME_SEC = 0.02;
const FRAME_SAMPLES = 320; // 20 ms @ 16 kHz
const FPS = 1 / FRAME_SEC; // 50 frames per second

/** Builds a 20 ms loudness (dB) + zero-crossing envelope from streamed s16le PCM in constant memory. */
export class EnvelopeBuilder {
  private env: Float32Array;
  private zcr: Float32Array;
  private n = 0;
  private ss = 0;
  private zc = 0;
  private cnt = 0;
  private prev = 0;

  constructor(durationSec: number) {
    const cap = Math.ceil(durationSec * FPS) + 500;
    this.env = new Float32Array(cap);
    this.zcr = new Float32Array(cap);
  }

  push(buf: Buffer) {
    const len = buf.length >> 1;
    for (let i = 0; i < len; i++) {
      const s = buf.readInt16LE(i * 2);
      this.ss += s * s;
      if ((s >= 0) !== (this.prev >= 0)) this.zc++;
      this.prev = s;
      if (++this.cnt === FRAME_SAMPLES) this.flush();
    }
  }

  private flush() {
    if (this.n >= this.env.length) {
      const grow = (a: Float32Array) => {
        const b = new Float32Array(a.length * 2);
        b.set(a);
        return b;
      };
      this.env = grow(this.env);
      this.zcr = grow(this.zcr);
    }
    const rms = Math.sqrt(this.ss / FRAME_SAMPLES) / 32768;
    this.env[this.n] = Math.max(-90, 20 * Math.log10(rms + 1e-5));
    this.zcr[this.n] = this.zc / FRAME_SAMPLES;
    this.n++;
    this.ss = 0;
    this.zc = 0;
    this.cnt = 0;
  }

  result() {
    return { env: this.env.slice(0, this.n), zcr: this.zcr.slice(0, this.n) };
  }
}

export interface AudioAnalysis {
  seconds: number;
  /** all per-second arrays are normalised 0..1 */
  energy: Float32Array;
  emotion: Float32Array;
  laughter: Float32Array;
  speech: Float32Array;
  loudDb: Float32Array;
  speechSegments: Array<[number, number]>;
  silences: Array<[number, number]>;
  thresholdDb: number;
  noiseFloorDb: number;
}

function percentile(sorted: Float32Array, p: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

function median(arr: number[]) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Voice activity detection on the envelope: returns speech segments and silences (>= minSilence). */
export function detectVoice(env: Float32Array, thresholdDb: number, opts: { mergeGap?: number; minSpeech?: number; minSilence?: number } = {}) {
  const mergeGap = opts.mergeGap ?? 0.3;
  const minSpeech = opts.minSpeech ?? 0.12;
  const minSilence = opts.minSilence ?? 0.6;
  const total = env.length * FRAME_SEC;
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < env.length; i++) {
    const on = env[i] > thresholdDb;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      runs.push([start * FRAME_SEC, i * FRAME_SEC]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start * FRAME_SEC, total]);
  const merged: Array<[number, number]> = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < mergeGap) last[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  const speechSegments = merged.filter((r) => r[1] - r[0] >= minSpeech);
  const silences: Array<[number, number]> = [];
  let cursor = 0;
  for (const [s, e] of speechSegments) {
    if (s - cursor >= minSilence) silences.push([cursor, s]);
    cursor = e;
  }
  if (total - cursor >= minSilence) silences.push([cursor, total]);
  return { speechSegments, silences };
}

/** Periodicity of loudness bursts at 2–6 Hz — a rough fingerprint of laughter ("ha-ha-ha"). */
function burstiness(env: Float32Array, from: number, to: number): { r: number; depth: number } {
  const n = to - from;
  if (n < 80) return { r: 0, depth: 0 };
  let mean = 0;
  for (let i = from; i < to; i++) mean += env[i];
  mean /= n;
  let r0 = 0;
  for (let i = from; i < to; i++) r0 += (env[i] - mean) ** 2;
  if (r0 < 1e-6) return { r: 0, depth: 0 };
  let best = 0;
  for (let lag = 8; lag <= 25; lag++) {
    let acc = 0;
    for (let i = from; i + lag < to; i++) acc += (env[i] - mean) * (env[i + lag] - mean);
    best = Math.max(best, acc / r0);
  }
  const win = Array.from(env.subarray(from, to)).sort((a, b) => a - b);
  const depth = win[Math.floor(n * 0.9)] - win[Math.floor(n * 0.1)];
  return { r: best, depth };
}

export function analyzeEnvelope(env: Float32Array, zcr: Float32Array): AudioAnalysis {
  const seconds = Math.ceil(env.length / FPS);
  const sample = new Float32Array(Math.ceil(env.length / 4));
  for (let i = 0; i < sample.length; i++) sample[i] = env[i * 4];
  sample.sort();
  const p10 = percentile(sample, 0.1);
  const p90 = percentile(sample, 0.9);
  const thresholdDb = clamp(p10 + 0.4 * (p90 - p10), p10 + 6, p10 + 18);

  const { speechSegments, silences } = detectVoice(env, thresholdDb);

  const meanDb = new Float32Array(seconds);
  const maxDb = new Float32Array(seconds);
  const stdDb = new Float32Array(seconds);
  const voiced = new Float32Array(seconds);
  for (let s = 0; s < seconds; s++) {
    const a = s * FPS;
    const b = Math.min(env.length, a + FPS);
    let sum = 0, mx = -90, on = 0;
    for (let i = a; i < b; i++) {
      sum += env[i];
      if (env[i] > mx) mx = env[i];
      if (env[i] > thresholdDb) on++;
    }
    const m = sum / Math.max(1, b - a);
    let v = 0;
    for (let i = a; i < b; i++) v += (env[i] - m) ** 2;
    meanDb[s] = m;
    maxDb[s] = mx;
    stdDb[s] = Math.sqrt(v / Math.max(1, b - a));
    voiced[s] = on / Math.max(1, b - a);
  }

  const energy = new Float32Array(seconds);
  const emotion = new Float32Array(seconds);
  const laughter = new Float32Array(seconds);
  const speech = new Float32Array(seconds);
  for (let s = 0; s < seconds; s++) {
    const lo = Math.max(0, s - 60);
    const hi = Math.max(0, s - 3);
    const base = hi > lo ? median(Array.from(meanDb.subarray(lo, hi))) : median(Array.from(meanDb.subarray(0, Math.min(seconds, 30))));
    const active = meanDb[s] > thresholdDb;
    energy[s] = active ? clamp((meanDb[s] - base) / 12, 0, 1) : 0;
    emotion[s] = voiced[s] > 0.3 ? clamp(((maxDb[s] - base) / 18) * 0.6 + (stdDb[s] / 12) * 0.4, 0, 1) : 0;
    speech[s] = voiced[s];
    const a = Math.max(0, s * FPS - 25);
    const b = Math.min(env.length, s * FPS + 75);
    if (voiced[s] >= 0.5 && b - a >= 80) {
      const { r, depth } = burstiness(env, a, b);
      laughter[s] = clamp((r - 0.3) / 0.4, 0, 1) * clamp((depth - 6) / 8, 0, 1) * Math.min(1, 0.4 + energy[s]);
    }
  }
  return { seconds, energy, emotion, laughter, speech, loudDb: meanDb, speechSegments, silences, thresholdDb, noiseFloorDb: p10 };
}
