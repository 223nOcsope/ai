import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { analysisSegments, clipVersions, generatedClips, projects, sourceVideos, subtitles } from "@/db/schema";
import { analyzeMotionRange } from "./analysis/visual";
import type { Cue, Range } from "./analysis/types";
import { planPauses, totalLength } from "./clipplan";
import { extractFrameJpeg, probe, runFfmpeg } from "./ffmpeg";
import { clamp } from "./format";
import { mergeClipSettings, mergeSettings, type ClipSettings } from "./settings";
import { ensureDir, removePath, storagePath } from "./storage";
import { buildAss } from "./subtitles";

export const FONTS_DIR = path.resolve(process.cwd(), "assets", "fonts");

export function outputSize(aspect: ClipSettings["aspect"], srcH: number) {
  const base = Math.max(480, Math.min(1080, Math.floor((srcH || 1080) / 2) * 2));
  if (aspect === "9:16") return { W: base, H: Math.floor((base * 16) / 9 / 2) * 2 };
  if (aspect === "16:9") return { W: Math.floor((base * 16) / 9 / 2) * 2, H: base };
  return { W: base, H: base };
}

export function buildVideoFilter(o: { srcW: number; srcH: number; W: number; H: number; mode: "fill" | "fit"; cropX: number }): string {
  const { srcW, srcH, W, H } = o;
  const targetAR = W / H;
  const srcAR = srcW / srcH;
  if (o.mode === "fit") {
    return (
      `split=2[bgi][fgi];` +
      `[bgi]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:6,eq=brightness=-0.08[bgb];` +
      `[fgi]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[fgs];` +
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1`
    );
  }
  if (Math.abs(srcAR - targetAR) < 0.01) return `scale=${W}:${H}:flags=lanczos,setsar=1`;
  if (srcAR > targetAR) {
    const cw = Math.floor((srcH * targetAR) / 2) * 2;
    const x = Math.floor((clamp(o.cropX, 0, 1) * (srcW - cw)) / 2) * 2;
    return `crop=${cw}:${srcH}:${x}:0,scale=${W}:${H}:flags=lanczos,setsar=1`;
  }
  const ch = Math.floor(srcW / targetAR / 2) * 2;
  const y = Math.floor(((srcH - ch) * 0.4) / 2) * 2;
  return `crop=${srcW}:${ch}:0:${y},scale=${W}:${H}:flags=lanczos,setsar=1`;
}

export function buildFilterComplex(o: {
  segments: Range[];
  clipStart: number;
  hasAudio: boolean;
  videoFilter: string;
  assFile?: string;
}): string {
  const n = o.segments.length;
  const parts: string[] = [];
  if (n > 1) {
    parts.push(`[0:v:0]split=${n}${o.segments.map((_, i) => `[sv${i}]`).join("")}`);
    if (o.hasAudio) parts.push(`[0:a:0]asplit=${n}${o.segments.map((_, i) => `[sa${i}]`).join("")}`);
  }
  o.segments.forEach(([s, e], i) => {
    const a = (s - o.clipStart).toFixed(3);
    const b = (e - o.clipStart).toFixed(3);
    const vin = n > 1 ? `[sv${i}]` : `[0:v:0]`;
    parts.push(`${vin}trim=start=${a}:end=${b},setpts=PTS-STARTPTS[v${i}]`);
    if (o.hasAudio) {
      const ain = n > 1 ? `[sa${i}]` : `[0:a:0]`;
      const len = e - s;
      const fade = Math.min(0.04, len / 4).toFixed(3);
      parts.push(
        `${ain}atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fade},afade=t=out:st=${(len - Number(fade)).toFixed(3)}:d=${fade}[a${i}]`,
      );
    }
  });
  const inputs = o.segments.map((_, i) => `[v${i}]${o.hasAudio ? `[a${i}]` : ""}`).join("");
  parts.push(`${inputs}concat=n=${n}:v=1:a=${o.hasAudio ? 1 : 0}[vc]${o.hasAudio ? "[ac]" : ""}`);
  const sub = o.assFile ? `,ass=filename='${o.assFile}':fontsdir='${FONTS_DIR.replace(/'/g, "")}'` : "";
  parts.push(`[vc]${o.videoFilter}${sub}[vout]`);
  if (o.hasAudio) parts.push(`[ac]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`);
  return parts.join(";");
}

async function loadSignalSlice(projectId: string, from: number, to: number) {
  const rows = await db
    .select()
    .from(analysisSegments)
    .where(and(eq(analysisSegments.projectId, projectId), eq(analysisSegments.kind, "signal"), lte(analysisSegments.startSec, to), gte(analysisSegments.endSec, from)));
  return rows;
}

export async function renderClipVersion(opts: {
  clipId: string;
  versionId: string;
  signal?: AbortSignal;
  onProgress?: (f: number) => void;
}) {
  const [clip] = await db.select().from(generatedClips).where(eq(generatedClips.id, opts.clipId)).limit(1);
  const [version] = await db.select().from(clipVersions).where(eq(clipVersions.id, opts.versionId)).limit(1);
  if (!clip || !version) throw new Error("Клип не найден");
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  if (!video.filePath) throw new Error("Исходный файл недоступен");

  const workDir = await ensureDir(storagePath("work", `render-${version.id}`));
  try {
    if (!clip.currentVersionId) await db.update(generatedClips).set({ status: "rendering", error: null }).where(eq(generatedClips.id, clip.id));
    const settings = mergeClipSettings(clip.settings, null, mergeSettings(project.settings));
    const info = await probe(video.filePath, opts.signal);
    const { startSec: start, endSec: end } = version;

    // silences (VAD) + visual activity for pause planning
    const [vad] = await db
      .select()
      .from(analysisSegments)
      .where(and(eq(analysisSegments.projectId, project.id), eq(analysisSegments.kind, "vad")))
      .limit(1);
    const silences = ((vad?.data as { silences?: Range[] } | undefined)?.silences ?? []) as Range[];
    const sigRows = await loadSignalSlice(project.id, start, end);
    const motionAt = (s: number, e: number) => {
      let sum = 0, n = 0;
      for (const r of sigRows) {
        const d = r.data as { t0: number; motion?: number[] };
        if (!d.motion) continue;
        for (let t = Math.floor(s); t <= Math.floor(e); t++) {
          const v = d.motion[t - d.t0];
          if (v !== undefined) { sum += v; n++; }
        }
      }
      return n ? sum / n : 0;
    };
    const plan = settings.removePauses
      ? planPauses(start, end, clip.peakSec || (start + end) / 2, silences, { activityAt: motionAt })
      : { segments: [[start, end]] as Range[], removedSec: 0, removals: [] as Range[] };

    // framing
    const { W, H } = outputSize(settings.aspect, info.height);
    let mode: "fill" | "fit" = "fill";
    let cropX = settings.cropX;
    let framing = "manual";
    const srcAR = info.width / info.height;
    const targetAR = W / H;
    if (Math.abs(srcAR - targetAR) >= 0.01) {
      if (settings.cropMode === "fit") { mode = "fit"; framing = "fit"; }
      else if (settings.cropMode === "auto") {
        if (srcAR < targetAR) { mode = "fit"; framing = "fit"; }
        else {
          const m = await analyzeMotionRange(video.filePath, start, Math.min(end - start, 25), opts.signal).catch(() => ({ cx: 0.5, spread: 0.1, samples: 0 }));
          const spreadLimit = settings.aspect === "1:1" ? 0.33 : 0.28;
          if (m.samples > 3 && m.spread > spreadLimit) { mode = "fit"; framing = "fit (действие по всему кадру)"; }
          else {
            const cw = info.height * targetAR;
            cropX = clamp((m.cx * info.width - cw / 2) / Math.max(1, info.width - cw), 0, 1);
            framing = "auto (центр движения)";
          }
        }
      }
    } else framing = "original";

    // subtitles
    let assFile: string | undefined;
    const cueRows = await db.select().from(subtitles).where(eq(subtitles.clipId, clip.id)).orderBy(asc(subtitles.idx));
    const cues: Cue[] = cueRows.filter((c) => c.endSec > start && c.startSec < end).map((c) => ({ start: c.startSec, end: c.endSec, text: c.text }));
    if (settings.subtitles.enabled && cues.length && info.hasAudio) {
      const ass = buildAss(cues, { width: W, height: H, aspect: settings.aspect, style: settings.subtitles, segments: plan.segments });
      await fs.writeFile(path.join(workDir, "subs.ass"), ass, "utf8");
      assFile = "subs.ass";
    }

    const hasAudio = info.hasAudio;
    const fc = buildFilterComplex({
      segments: plan.segments,
      clipStart: start,
      hasAudio,
      videoFilter: buildVideoFilter({ srcW: info.width, srcH: info.height, W, H, mode, cropX }),
      assFile,
    });
    const outDir = await ensureDir(storagePath("clips", clip.userId, clip.id));
    const outFile = path.join(outDir, `v${version.versionNo}.mp4`);
    const outTotal = totalLength(plan.segments);
    const args = [
      "-ss", start.toFixed(3), "-t", (end - start + 0.2).toFixed(3), "-i", video.filePath,
      "-filter_complex", fc, "-map", "[vout]",
      ...(hasAudio ? ["-map", "[aout]"] : ["-an"]),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
      ...(hasAudio ? ["-c:a", "aac", "-b:a", "160k"] : []),
      "-t", outTotal.toFixed(3),
      "-movflags", "+faststart", "-y", outFile,
    ];
    await runFfmpeg(args, { signal: opts.signal, cwd: workDir, durationSec: outTotal, onProgress: opts.onProgress });

    const out = await probe(outFile, opts.signal);
    const thumb = path.join(outDir, `v${version.versionNo}.jpg`);
    const peakOut = Math.min(out.durationSec * 0.6, Math.max(0.5, out.durationSec - 0.5));
    await extractFrameJpeg(outFile, peakOut, thumb, 540, opts.signal).catch(() => undefined);
    const st = await fs.stat(outFile);
    await db
      .update(clipVersions)
      .set({
        status: "ready",
        filePath: outFile,
        thumbPath: thumb,
        durationSec: out.durationSec,
        sizeBytes: st.size,
        error: null,
        params: { ...settings, resolvedCropMode: framing, resolvedCropX: cropX, pausesRemovedSec: plan.removedSec, subtitleCues: assFile ? cues.length : 0, width: W, height: H },
      })
      .where(eq(clipVersions.id, version.id));
    await db
      .update(generatedClips)
      .set({ status: "ready", error: null, currentVersionId: version.id, autoVersionId: clip.autoVersionId ?? version.id })
      .where(eq(generatedClips.id, clip.id));
    return { durationSec: out.durationSec };
  } catch (e) {
    if ((e as Error).name !== "AbortedError") {
      await db.update(clipVersions).set({ status: "failed", error: String((e as Error).message).slice(0, 800) }).where(eq(clipVersions.id, version.id));
      if (!clip.currentVersionId) await db.update(generatedClips).set({ status: "failed", error: String((e as Error).message).slice(0, 800) }).where(eq(generatedClips.id, clip.id));
    } else {
      await db.update(clipVersions).set({ status: "failed", error: "Отменено" }).where(eq(clipVersions.id, version.id));
      if (!clip.currentVersionId) await db.update(generatedClips).set({ status: "failed", error: "Отменено" }).where(eq(generatedClips.id, clip.id));
    }
    throw e;
  } finally {
    await removePath(workDir);
  }
}
