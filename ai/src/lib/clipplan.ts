import { clamp } from "./format";
import type { Range } from "./analysis/types";
import { MAX_CLIP_SEC } from "./settings";

/** Planning minimum is a bit above 10 s so that pause removal and frame rounding can't drop below the hard limit. */
export const PLAN_MIN_SEC = 10.6;
export const PLAN_MAX_SEC = MAX_CLIP_SEC - 0.2;

const asc = (a: number, b: number) => a - b;

/**
 * Fits [start,end] into the 10–25 s window while keeping the peak inside, preferring cuts at
 * "safe" points (sentence/phrase boundaries) given in `cutIns` / `cutOuts`.
 */
export function fitDuration(start: number, end: number, peak: number, duration: number, cutIns: number[], cutOuts: number[]): Range {
  const MIN = PLAN_MIN_SEC;
  const MAX = PLAN_MAX_SEC;
  start = clamp(start, 0, duration);
  end = clamp(end, 0, duration);

  if (end - start > MAX) {
    // too long: trim the set-up first, but keep >= 3 s before the peak
    const inCand = cutIns.filter((t) => t >= end - MAX && t <= peak - 3).sort(asc)[0];
    if (inCand !== undefined && inCand > start) start = inCand;
    if (end - start > MAX) {
      const outCand = cutOuts.filter((t) => t <= start + MAX && t >= peak + 2).sort((a, b) => b - a)[0];
      end = outCand !== undefined ? outCand : start + MAX;
    }
    if (end - start > MAX) end = start + MAX;
    if (peak > end - 1) {
      start = Math.max(0, peak - MAX * 0.45);
      end = start + MAX;
    }
  }

  let guard = 0;
  while (end - start < MIN && guard++ < 8) {
    if (guard % 2 === 1 && end < duration) {
      const next = cutOuts.filter((t) => t > end && t <= Math.min(duration, start + PLAN_MAX_SEC) && t - end <= 6).sort(asc)[0];
      end = next !== undefined ? next : Math.min(duration, end + Math.min(3, MIN - (end - start)));
    } else if (start > 0) {
      const prev = cutIns.filter((t) => t < start && t >= Math.max(0, end - PLAN_MAX_SEC) && start - t <= 6).sort((a, b) => b - a)[0];
      start = prev !== undefined ? prev : Math.max(0, start - Math.min(3, MIN - (end - start)));
    }
  }
  if (end - start < MIN) {
    if (start <= 0) end = Math.min(duration, MIN + 0.4);
    else start = Math.max(0, end - (MIN + 0.4));
    if (end - start < MIN) start = Math.max(0, end - (MIN + 0.4));
  }
  return [round(start), round(end)];
}

const round = (v: number) => Math.round(v * 100) / 100;

export interface PausePlan {
  segments: Range[];
  removedSec: number;
  removals: Range[];
}

/**
 * Removes long silences but keeps rhythm: leaves a short natural pause, preserves comedic pauses
 * right before the peak, skips silences where something happens on screen and never shrinks below `minTotal`.
 */
export function planPauses(
  start: number,
  end: number,
  peak: number,
  silences: Range[],
  o: { minPause?: number; keep?: number; comedicKeep?: number; minTotal?: number; activityAt?: (s: number, e: number) => number } = {},
): PausePlan {
  const minPause = o.minPause ?? 0.9;
  const keep = o.keep ?? 0.35;
  const comedicKeep = o.comedicKeep ?? 1.2;
  const minTotal = o.minTotal ?? 10.3;
  const cands: Range[] = [];
  for (const [a, b] of silences) {
    const s = Math.max(a, start);
    const e = Math.min(b, end);
    const len = e - s;
    if (len < minPause) continue;
    if (o.activityAt && o.activityAt(s, e) > 0.5) continue; // visual action during the silence — it is content
    const leading = s <= start + 0.01;
    const trailing = e >= end - 0.01;
    if (leading) {
      if (len > 0.7) cands.push([s, e - 0.3]);
      continue;
    }
    if (trailing) {
      if (len > 1.0) cands.push([s + 0.6, e]);
      continue;
    }
    const comedic = e > peak - 6 && s < peak + 0.5 && len <= 2.5;
    const keepLen = comedic ? Math.min(len, comedicKeep) : keep;
    if (len - keepLen < 0.25) continue;
    cands.push([s + keepLen / 2, e - keepLen / 2]);
  }
  cands.sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
  let total = end - start;
  const chosen: Range[] = [];
  for (const c of cands) {
    const l = c[1] - c[0];
    if (total - l >= minTotal) {
      chosen.push(c);
      total -= l;
    }
  }
  chosen.sort((a, b) => a[0] - b[0]);
  const segments: Range[] = [];
  let cursor = start;
  for (const [a, b] of chosen) {
    if (a > cursor) segments.push([cursor, a]);
    cursor = b;
  }
  if (end > cursor) segments.push([cursor, end]);
  return { segments, removedSec: end - start - total, removals: chosen };
}

export const totalLength = (segs: Range[]) => segs.reduce((a, [s, e]) => a + (e - s), 0);

/** Maps a time on the source timeline to the timeline of the clip after pauses were cut out. */
export function mapToOutput(segments: Range[], t: number): number {
  let acc = 0;
  for (const [s, e] of segments) {
    if (t < s) return acc;
    if (t <= e) return acc + (t - s);
    acc += e - s;
  }
  return acc;
}
