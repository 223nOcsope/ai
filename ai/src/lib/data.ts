import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { analysisSegments, generatedClips, projects, sourceVideos, subtitles, userSettings } from "@/db/schema";
import type { TranscriptSeg } from "./analysis/types";
import { HttpError, assertUuid } from "./http";
import { mergeSettings, type Settings } from "./settings";
import { buildCues } from "./subtitles";

export async function getProjectOwned(userId: string, id: string) {
  assertUuid(id);
  const [p] = await db.select().from(projects).where(and(eq(projects.id, id), eq(projects.userId, userId))).limit(1);
  if (!p) throw new HttpError(404, "Проект не найден");
  return p;
}

export async function getClipOwned(userId: string, id: string) {
  assertUuid(id);
  const [c] = await db.select().from(generatedClips).where(and(eq(generatedClips.id, id), eq(generatedClips.userId, userId))).limit(1);
  if (!c) throw new HttpError(404, "Клип не найден");
  return c;
}

export async function getVideoOwned(userId: string, id: string) {
  assertUuid(id);
  const [v] = await db.select().from(sourceVideos).where(and(eq(sourceVideos.id, id), eq(sourceVideos.userId, userId))).limit(1);
  if (!v) throw new HttpError(404, "Видео не найдено");
  return v;
}

export async function getUserSettings(userId: string): Promise<Settings> {
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return mergeSettings(row?.data);
}

export async function loadTranscript(projectId: string, from: number, to: number): Promise<TranscriptSeg[]> {
  const rows = await db
    .select()
    .from(analysisSegments)
    .where(and(eq(analysisSegments.projectId, projectId), eq(analysisSegments.kind, "transcript"), gte(analysisSegments.endSec, from), lte(analysisSegments.startSec, to)))
    .orderBy(asc(analysisSegments.startSec));
  return rows.map((r) => ({ start: r.startSec, end: r.endSec, text: r.text ?? "", words: (r.data as { words?: TranscriptSeg["words"] }).words }));
}

/** Rebuilds subtitle cues after the clip range changed; manually edited cues are preserved. */
export async function rebuildCues(clipId: string, opts: { keepEdited: boolean; aspect: string }) {
  const [clip] = await db.select().from(generatedClips).where(eq(generatedClips.id, clipId)).limit(1);
  const existing = await db.select().from(subtitles).where(eq(subtitles.clipId, clipId));
  const kept = opts.keepEdited ? existing.filter((e) => e.edited && e.endSec > clip.startSec && e.startSec < clip.endSec) : [];
  const transcript = await loadTranscript(clip.projectId, clip.startSec - 2, clip.endSec + 2);
  const generated = buildCues(transcript, clip.startSec, clip.endSec, opts.aspect).filter(
    (c) => !kept.some((k) => Math.min(k.endSec, c.end) - Math.max(k.startSec, c.start) > 0.3 * (c.end - c.start)),
  );
  const all = [
    ...kept.map((k) => ({ start: k.startSec, end: k.endSec, text: k.text, edited: true })),
    ...generated.map((g) => ({ ...g, edited: false })),
  ].sort((a, b) => a.start - b.start);
  await db.delete(subtitles).where(eq(subtitles.clipId, clipId));
  if (all.length) {
    await db.insert(subtitles).values(all.map((c, idx) => ({ clipId, idx, startSec: c.start, endSec: c.end, text: c.text, edited: c.edited })));
  }
}
