import { clamp } from "../format";
import type { Settings } from "../settings";
import { fitDuration } from "../clipplan";
import type { AudioAnalysis } from "./audio";
import type { ChatAnalysis } from "./chat";
import type { Range, TranscriptSeg } from "./types";
import type { VisualAnalysis } from "./visual";

export interface DetectInput {
  duration: number;
  audio?: AudioAnalysis;
  visual?: VisualAnalysis;
  chat?: ChatAnalysis;
  transcript: TranscriptSeg[];
}

export interface CandidateStats {
  laughter: number;
  energy: number;
  emotion: number;
  textLaugh: number;
  textExc: number;
  chat: number;
  chatRate: number;
  chatBaseline: number;
  visual: number;
  motion: number;
  speechRatio: number;
  setupSpeech: number;
  energyJump: number;
  laughAfter: number;
  silenceRatio: number;
}

export interface Candidate {
  start: number;
  end: number;
  peak: number;
  excitement: number;
  percentile: number;
  alignedStart: boolean;
  alignedEnd: boolean;
  stats: CandidateStats;
}

const LAUGH_RE = /(ха-?ха|хах|ахах|хихи|ржу|смешн|умор|угар|lol|lmao|haha|hehe|funny|hilarious|😂|🤣)/i;
const SURPRISE_RE = /(что\s*\?!|не может быть|ничего себе|офигеть|охренеть|капец|пипец|wtf|omg|what the|no way|вау|wow|ого\b|да ладно|серьёзно\s*\?|божечки|невероятно|unbelievable|oh my)/i;

/** Per-second keyword/punctuation based signals from the transcript. */
export function textSignals(transcript: TranscriptSeg[], seconds: number) {
  const laugh = new Float32Array(seconds);
  const excite = new Float32Array(seconds);
  for (const seg of transcript) {
    const t = seg.text;
    let l = LAUGH_RE.test(t) ? 1 : 0;
    let e = SURPRISE_RE.test(t) ? 0.7 : 0;
    e += Math.min(0.45, (t.match(/!/g)?.length ?? 0) * 0.15);
    if (/\?!|!\?/.test(t)) e += 0.3;
    const caps = (t.match(/\b[A-ZА-ЯЁ]{3,}\b/g) ?? []).length;
    if (caps >= 2) e += 0.2;
    l = Math.min(1, l);
    e = Math.min(1, e);
    for (let s = Math.floor(seg.start); s <= Math.min(seconds - 1, Math.floor(seg.end)); s++) {
      if (s < 0) continue;
      laugh[s] = Math.max(laugh[s], l);
      excite[s] = Math.max(excite[s], e);
    }
  }
  return { laugh, excite };
}

const WEIGHTS = { energy: 0.18, emotion: 0.12, laughter: 0.2, textLaugh: 0.12, textExc: 0.08, chat: 0.22, visual: 0.08, speech: 0.0 };
const MODE_MULT: Record<Settings["mode"], Partial<Record<keyof typeof WEIGHTS, number>>> = {
  all: {},
  funny: { laughter: 1.7, textLaugh: 1.7, chat: 1.2 },
  interesting: { speech: 0.12, textExc: 1.4 },
  emotional: { emotion: 1.8, energy: 1.3, textExc: 1.3 },
  unexpected: { visual: 2.2, energy: 1.2, textExc: 1.4 },
  meme: { chat: 1.8, textLaugh: 1.4 },
  best: { chat: 1.2, emotion: 1.1 },
};

const SENS = {
  strict: { pct: 0.985, floor: 0.42, sep: 30 },
  balanced: { pct: 0.96, floor: 0.32, sep: 22 },
  max: { pct: 0.92, floor: 0.24, sep: 16 },
} as const;

function pad(arr: Float32Array | undefined, n: number) {
  if (arr && arr.length >= n) return arr;
  const a = new Float32Array(n);
  if (arr) a.set(arr);
  return a;
}

function maxIn(a: Float32Array, from: number, to: number) {
  let m = 0;
  for (let i = Math.max(0, Math.floor(from)); i <= Math.min(a.length - 1, Math.floor(to)); i++) if (a[i] > m) m = a[i];
  return m;
}
function meanIn(a: Float32Array, from: number, to: number) {
  let s = 0, n = 0;
  for (let i = Math.max(0, Math.floor(from)); i <= Math.min(a.length - 1, Math.floor(to)); i++) { s += a[i]; n++; }
  return n ? s / n : 0;
}

export function combineExcitement(inp: DetectInput, mode: Settings["mode"]) {
  const n = Math.ceil(inp.duration) + 1;
  const { laugh: tLaugh, excite: tExc } = textSignals(inp.transcript, n);
  const energy = pad(inp.audio?.energy, n);
  const emotion = pad(inp.audio?.emotion, n);
  const laughter = pad(inp.audio?.laughter, n);
  const speech = pad(inp.audio?.speech, n);
  const chat = pad(inp.chat?.score, n);
  const visual = pad(inp.visual?.surprise, n);
  const mult = MODE_MULT[mode];
  const w = { ...WEIGHTS };
  (Object.keys(w) as Array<keyof typeof w>).forEach((k) => (w[k] = (WEIGHTS[k] ?? 0) * (mult[k] ?? 1)));
  if (mode === "interesting") w.speech = mult.speech ?? 0.12;
  const hasAudio = !!inp.audio, hasText = inp.transcript.length > 0, hasChat = !!inp.chat, hasVisual = !!inp.visual;
  const exc = new Float32Array(n);
  for (let s = 0; s < n; s++) {
    let sum = 0, wt = 0;
    if (hasAudio) {
      sum += w.energy * energy[s] + w.emotion * emotion[s] + w.laughter * laughter[s] + w.speech * speech[s];
      wt += w.energy + w.emotion + w.laughter + w.speech;
    }
    if (hasText) { sum += w.textLaugh * tLaugh[s] + w.textExc * tExc[s]; wt += w.textLaugh + w.textExc; }
    if (hasChat) { sum += w.chat * chat[s]; wt += w.chat; }
    if (hasVisual) { sum += w.visual * visual[s]; wt += w.visual; }
    exc[s] = wt > 0 ? clamp((sum / wt) * 2.2, 0, 1) : 0;
  }
  const smooth = new Float32Array(n);
  for (let s = 0; s < n; s++) smooth[s] = meanIn(exc, s - 1, s + 1);
  return { exc, smooth, tLaugh, tExc, energy, emotion, laughter, speech, chat, visual };
}

export function safePoints(inp: DetectInput) {
  const cutIns: number[] = [];
  const cutOuts: number[] = [];
  for (const seg of inp.transcript) {
    cutIns.push(Math.max(0, seg.start - 0.3));
    cutOuts.push(Math.min(inp.duration, seg.end + 0.4));
  }
  for (const [s, e] of inp.audio?.silences ?? []) {
    if (e - s < 0.5) continue;
    cutIns.push(e - Math.min(0.3, (e - s) / 2));
    cutOuts.push(s + Math.min(0.35, (e - s) / 2));
  }
  cutIns.sort((a, b) => a - b);
  cutOuts.sort((a, b) => a - b);
  return { cutIns, cutOuts };
}

export function detectCandidates(inp: DetectInput, settings: Pick<Settings, "mode" | "sensitivity" | "maxClips">): Candidate[] {
  const n = Math.ceil(inp.duration) + 1;
  const sig = combineExcitement(inp, settings.mode);
  const cfg = SENS[settings.sensitivity];
  const sorted = Float32Array.from(sig.smooth).sort();
  const pctVal = sorted[Math.min(sorted.length - 1, Math.floor(cfg.pct * (sorted.length - 1)))];
  const thr = Math.max(cfg.floor, pctVal);
  const { cutIns, cutOuts } = safePoints(inp);
  const familiesAvail = [!!inp.audio, inp.transcript.length > 0, !!inp.chat, !!inp.visual].filter(Boolean).length;

  const peaks: number[] = [];
  for (let s = 0; s < n; s++) {
    if (sig.smooth[s] < thr) continue;
    let isMax = true;
    for (let k = Math.max(0, s - 6); k <= Math.min(n - 1, s + 6); k++) {
      if (sig.smooth[k] > sig.smooth[s] || (sig.smooth[k] === sig.smooth[s] && k < s)) { isMax = false; break; }
    }
    if (isMax) peaks.push(s);
  }
  peaks.sort((a, b) => sig.smooth[b] - sig.smooth[a]);
  const picked: number[] = [];
  for (const p of peaks) if (picked.every((q) => Math.abs(q - p) >= cfg.sep)) picked.push(p);

  const cands: Candidate[] = [];
  for (const peak of picked.slice(0, settings.maxClips * 3)) {
    // corroboration: loud alone is not interesting
    const a = Math.max(maxIn(sig.energy, peak - 4, peak + 4), maxIn(sig.emotion, peak - 4, peak + 4));
    const l = Math.max(maxIn(sig.laughter, peak - 4, peak + 6), maxIn(sig.tLaugh, peak - 4, peak + 6));
    const c = maxIn(sig.chat, peak - 4, peak + 6);
    const v = maxIn(sig.visual, peak - 4, peak + 4);
    const te = maxIn(sig.tExc, peak - 4, peak + 4);
    const speechAround = meanIn(sig.speech, peak - 6, peak + 2);
    const count = [a > 0.35, l > 0.3, c > 0.3, v > 0.35, te > 0.4].filter(Boolean).length;
    if (familiesAvail >= 2) {
      if (count < 2) continue;
    } else if (!(a >= 0.5 && speechAround >= 0.3)) continue;

    // set-up: nearest phrase start before the peak
    const target = peak - 7;
    const ins = cutIns.filter((t) => t >= peak - 14 && t <= peak - 2);
    let start = target;
    let alignedStart = false;
    if (ins.length) {
      start = ins.reduce((best, t) => (Math.abs(t - target) < Math.abs(best - target) ? t : best), ins[0]);
      alignedStart = true;
    }
    // reaction end: until excitement decays
    const pv = sig.smooth[peak];
    let last = peak;
    let quiet = 0;
    for (let t = peak; t <= Math.min(n - 1, peak + 14); t++) {
      if (sig.smooth[t] >= pv * 0.4 || sig.laughter[t] > 0.3 || sig.chat[t] > 0.3) { last = t; quiet = 0; }
      else if (++quiet >= 2) break;
    }
    const endTarget = last + 1.5;
    const outs = cutOuts.filter((t) => t >= endTarget && t <= endTarget + 4);
    const alignedEnd = outs.length > 0;
    const end = alignedEnd ? outs[0] : endTarget + 0.5;
    const [fs, fe] = fitDuration(start, end, peak, inp.duration, cutIns, cutOuts);
    if (fe - fs < 10) continue;
    cands.push({
      start: fs,
      end: fe,
      peak,
      excitement: pv,
      percentile: 0,
      alignedStart: alignedStart && Math.abs(fs - start) < 0.01,
      alignedEnd: alignedEnd && Math.abs(fe - end) < 0.01,
      stats: computeStats(inp, sig, fs, fe, peak),
    });
  }
  // percentile of the peak among all seconds → "relative to this video"
  for (const cd of cands) {
    let below = 0;
    for (let i = 0; i < sorted.length; i++) if (sorted[i] <= sig.smooth[cd.peak]) below++;
    cd.percentile = sorted.length ? below / sorted.length : 0;
  }
  return mergeOverlapping(cands, inp, cutIns, cutOuts, sig);
}

type Sig = ReturnType<typeof combineExcitement>;

export function computeStats(inp: DetectInput, sig: Sig, start: number, end: number, peak: number): CandidateStats {
  const prevEnergy = meanIn(sig.energy, peak - 10, peak - 2);
  const silentSec = (inp.audio?.silences ?? []).reduce((acc, [a, b]) => acc + Math.max(0, Math.min(b, end) - Math.max(a, start)), 0);
  const rateArr = inp.chat?.rate;
  const baseArr = inp.chat?.baseline;
  return {
    laughter: maxIn(sig.laughter, start, end),
    energy: maxIn(sig.energy, start, end),
    emotion: maxIn(sig.emotion, start, end),
    textLaugh: maxIn(sig.tLaugh, start, end),
    textExc: maxIn(sig.tExc, start, end),
    chat: maxIn(sig.chat, start, end),
    chatRate: rateArr ? maxIn(rateArr, start, end) : 0,
    chatBaseline: baseArr ? meanIn(baseArr, start, end) : 0,
    visual: maxIn(sig.visual, start, end),
    motion: inp.visual ? meanIn(inp.visual.motion, start, end) : 0,
    speechRatio: meanIn(sig.speech, start, end),
    setupSpeech: meanIn(sig.speech, start, peak - 1),
    energyJump: clamp(maxIn(sig.energy, peak - 1, peak + 2) - prevEnergy, 0, 1),
    laughAfter: maxIn(sig.laughter, peak, peak + 6),
    silenceRatio: clamp(silentSec / Math.max(1, end - start), 0, 1),
  };
}

/** Overlapping/adjacent candidates describe the same event: keep the strongest and widen it if the union still fits. */
function mergeOverlapping(cands: Candidate[], inp: DetectInput, cutIns: number[], cutOuts: number[], sig: Sig): Candidate[] {
  const sorted = [...cands].sort((a, b) => b.excitement - a.excitement);
  const out: Candidate[] = [];
  for (const c of sorted) {
    const hit = out.find((o) => Math.min(o.end, c.end) - Math.max(o.start, c.start) > -2);
    if (!hit) { out.push(c); continue; }
    const us = Math.min(hit.start, c.start);
    const ue = Math.max(hit.end, c.end);
    if (ue - us <= 24.5) {
      const [fs, fe] = fitDuration(us, ue, hit.peak, inp.duration, cutIns, cutOuts);
      hit.start = fs;
      hit.end = fe;
      hit.stats = computeStats(inp, sig, fs, fe, hit.peak);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Final de-duplication after scoring: strongest wins, near-identical events are dropped. */
export function dedupeScored<T extends { start: number; end: number; peak: number; score: number }>(items: T[], limit: number): T[] {
  const out: T[] = [];
  for (const it of [...items].sort((a, b) => b.score - a.score)) {
    const dup = out.some((o) => {
      const ov = Math.min(o.end, it.end) - Math.max(o.start, it.start);
      const minDur = Math.min(o.end - o.start, it.end - it.start);
      return ov / minDur > 0.25 || Math.abs(o.peak - it.peak) < 12;
    });
    if (!dup) out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

export function overlapsAny(r: Range, list: Range[]) {
  return list.some((x) => Math.min(x[1], r[1]) - Math.max(x[0], r[0]) > 0);
}

/** Returns a function that recomputes candidate stats for any range (used after LLM boundary adjustments). */
export function makeStatsFn(inp: DetectInput, mode: Settings["mode"]) {
  const sig = combineExcitement(inp, mode);
  return (start: number, end: number, peak: number) => computeStats(inp, sig, start, end, peak);
}
