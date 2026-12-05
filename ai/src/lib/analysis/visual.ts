import { streamGrayFrames } from "../ffmpeg";
import { clamp } from "../format";

export interface VisualAnalysis {
  seconds: number;
  motion: Float32Array; // 0..1
  cut: Float32Array; // 0..1 scene change strength
  cx: Float32Array; // 0..1 horizontal centroid of motion
  spread: Float32Array; // 0..1 horizontal spread of motion
  /** motion relative to the recent baseline — "something just happened on screen" */
  surprise: Float32Array;
}

const W = 64;
const H = 36;

export function diffFrames(a: Uint8Array, b: Uint8Array, w: number, h: number) {
  let sum = 0;
  const cols = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.abs(a[y * w + x] - b[y * w + x]);
      sum += d;
      cols[x] += d;
    }
  }
  const mean = sum / (w * h * 255);
  let cxNum = 0;
  for (let x = 0; x < w; x++) cxNum += cols[x] * x;
  const cx = sum > 0 ? cxNum / sum / (w - 1) : 0.5;
  let v = 0;
  if (sum > 0) for (let x = 0; x < w; x++) v += cols[x] * (x / (w - 1) - cx) ** 2;
  const spread = sum > 0 ? Math.sqrt(v / sum) : 0;
  return { mean, cx, spread };
}

/** 1 fps decoded gray thumbnails → motion / scene-cut timeline. Streams, so 5 h videos use constant memory. */
export async function analyzeVisual(
  file: string,
  durationSec: number,
  opts: { signal?: AbortSignal; onProgress?: (f: number) => void },
): Promise<VisualAnalysis> {
  const seconds = Math.ceil(durationSec) + 1;
  const motion = new Float32Array(seconds);
  const cut = new Float32Array(seconds);
  const cx = new Float32Array(seconds).fill(0.5);
  const spread = new Float32Array(seconds);
  let prev: Uint8Array | null = null;
  let lastReport = 0;
  await streamGrayFrames(file, { fps: 1, w: W, h: H, signal: opts.signal }, (frame, idx) => {
    const cur = new Uint8Array(frame); // copy (frame is a view into a reusable buffer)
    if (prev && idx < seconds) {
      const d = diffFrames(prev, cur, W, H);
      motion[idx] = clamp(d.mean / 0.12, 0, 1);
      cut[idx] = d.mean > 0.22 ? clamp(0.5 + (d.mean - 0.22) / 0.2, 0, 1) : 0;
      cx[idx] = d.cx;
      spread[idx] = d.spread;
    }
    prev = cur;
    if (opts.onProgress && idx - lastReport >= 20) {
      lastReport = idx;
      opts.onProgress(Math.min(0.99, idx / Math.max(1, durationSec)));
    }
  });
  const surprise = new Float32Array(seconds);
  for (let s = 0; s < seconds; s++) {
    const lo = Math.max(0, s - 45);
    const w = Array.from(motion.subarray(lo, Math.max(lo, s - 2))).sort((a, b) => a - b);
    const base = w.length ? w[Math.floor(w.length / 2)] : 0;
    surprise[s] = clamp((motion[s] - base) / 0.5, 0, 1) * 0.7 + cut[s] * 0.3;
  }
  return { seconds, motion, cut, cx, spread, surprise };
}

/** Where is the action inside a clip? Used for smart cropping. */
export async function analyzeMotionRange(file: string, startSec: number, durSec: number, signal?: AbortSignal) {
  const w = 128;
  const h = 72;
  let prev: Uint8Array | null = null;
  let wsum = 0;
  let cxAcc = 0;
  let spreadAcc = 0;
  let n = 0;
  await streamGrayFrames(file, { fps: 4, w, h, startSec, durationSec: durSec, signal }, (frame) => {
    const cur = new Uint8Array(frame);
    if (prev) {
      const d = diffFrames(prev, cur, w, h);
      const weight = d.mean + 1e-4;
      wsum += weight;
      cxAcc += d.cx * weight;
      spreadAcc += d.spread * weight;
      n++;
    }
    prev = cur;
  });
  if (!n || wsum <= 0) return { cx: 0.5, spread: 0.2, samples: n };
  return { cx: cxAcc / wsum, spread: spreadAcc / wsum, samples: n };
}
