import { mapToOutput } from "./clipplan";
import type { Cue, Range, TranscriptSeg, Word } from "./analysis/types";
import type { SubtitleStyle } from "./settings";

export const FONT_FAMILY: Record<SubtitleStyle["font"], string> = {
  sans: "DejaVu Sans",
  serif: "DejaVu Serif",
  mono: "DejaVu Sans Mono",
};

export function maxCharsForAspect(aspect: string) {
  return aspect === "9:16" ? 34 : aspect === "1:1" ? 44 : 64;
}

function segmentWords(seg: TranscriptSeg): Word[] {
  const tokens = seg.text.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  if (seg.words && seg.words.length === tokens.length) {
    return tokens.map((t, i) => ({ w: t, s: seg.words![i].s, e: seg.words![i].e }));
  }
  // word timing unavailable/mismatched → distribute proportionally to word length inside the segment
  const total = tokens.reduce((a, t) => a + t.length + 1, 0);
  let cursor = seg.start;
  const dur = Math.max(0.1, seg.end - seg.start);
  return tokens.map((t) => {
    const d = (dur * (t.length + 1)) / total;
    const w = { w: t, s: cursor, e: cursor + d };
    cursor += d;
    return w;
  });
}

/** Builds readable cues (source-time) for [start,end] without cutting words. */
export function buildCues(transcript: TranscriptSeg[], start: number, end: number, aspect: string): Cue[] {
  const maxChars = maxCharsForAspect(aspect);
  const words: Word[] = [];
  for (const seg of transcript) {
    if (seg.end < start - 0.5 || seg.start > end + 0.5) continue;
    for (const w of segmentWords(seg)) {
      const mid = (w.s + w.e) / 2;
      if (mid >= start && mid <= end) words.push(w);
    }
  }
  const cues: Cue[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    cues.push({ start: cur[0].s, end: cur[cur.length - 1].e, text: cur.map((w) => w.w).join(" ") });
    cur = [];
  };
  for (const w of words) {
    if (cur.length) {
      const chars = cur.reduce((a, x) => a + x.w.length + 1, 0) + w.w.length;
      const gap = w.s - cur[cur.length - 1].e;
      const dur = w.e - cur[0].s;
      const prevEnds = /[.!?…]$/.test(cur[cur.length - 1].w);
      if (chars > maxChars || gap > 0.7 || dur > 3.2 || (prevEnds && chars >= 12)) flush();
    }
    cur.push(w);
  }
  flush();
  // timing polish: small tail, min duration, no overlaps
  for (let i = 0; i < cues.length; i++) {
    const next = cues[i + 1];
    const limit = next ? next.start - 0.02 : end;
    cues[i].end = Math.min(limit, Math.max(cues[i].end + 0.15, cues[i].start + 0.7));
    if (cues[i].end <= cues[i].start) cues[i].end = cues[i].start + 0.3;
  }
  return cues;
}

/** Greedy balanced word-wrap. */
export function wrapText(text: string, maxPerLine: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && (line + " " + w).length > maxPerLine) {
      lines.push(line);
      line = w;
    } else line = line ? line + " " + w : w;
  }
  if (line) lines.push(line);
  if (lines.length === 2) {
    // balance two lines so the second isn't a single orphan word
    const all = words;
    let best = lines;
    let bestDiff = Math.abs(lines[0].length - lines[1].length);
    for (let i = 1; i < all.length; i++) {
      const a = all.slice(0, i).join(" ");
      const b = all.slice(i).join(" ");
      if (a.length <= maxPerLine && b.length <= maxPerLine && Math.abs(a.length - b.length) < bestDiff) {
        best = [a, b];
        bestDiff = Math.abs(a.length - b.length);
      }
    }
    return best;
  }
  return lines;
}

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};

const escapeAss = (s: string) => s.replace(/\\/g, "＼").replace(/[{}]/g, "").replace(/\r?\n/g, " ");

/**
 * Generates an ASS file for the output video. Text is wrapped by measured width and the font
 * shrinks per cue when needed, so nothing can leave the frame.
 */
export function buildAss(
  cues: Cue[],
  o: { width: number; height: number; aspect: string; style: SubtitleStyle; segments: Range[] },
): string {
  const { width, height, style } = o;
  const marginLR = Math.round(width * 0.07);
  const usable = width - 2 * marginLR;
  const baseFs = Math.round((height * style.sizePct) / 100);
  const charW = (fs: number) => fs * (style.font === "mono" ? 0.66 : 0.64);
  const perLine = (fs: number) => Math.max(8, Math.floor(usable / charW(fs)));
  const align = style.position === "top" ? 8 : style.position === "center" ? 5 : 2;
  const marginV = style.position === "center" ? 0 : Math.round(height * (style.position === "top" ? 0.09 : o.aspect === "9:16" ? 0.16 : 0.07));
  const outline = Math.max(2, Math.round(baseFs * 0.075));
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${FONT_FAMILY[style.font]},${baseFs},&H00FFFFFF,&H000000FF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},1,${align},${marginLR},${marginLR},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events: string[] = [];
  for (const cue of cues) {
    const s = mapToOutput(o.segments, cue.start);
    const e = mapToOutput(o.segments, cue.end);
    if (e - s < 0.25 || !cue.text.trim()) continue;
    let fs = baseFs;
    let lines = wrapText(escapeAss(cue.text), perLine(fs));
    while (lines.length > 2 && fs > baseFs * 0.6) {
      fs = Math.round(fs * 0.92);
      lines = wrapText(escapeAss(cue.text), perLine(fs));
    }
    const override = fs !== baseFs ? `{\\fs${fs}}` : "";
    events.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Default,,0,0,0,,${override}${lines.join("\\N")}`);
  }
  return header.concat(events).join("\n") + "\n";
}
