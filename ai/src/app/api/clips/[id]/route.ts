import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { clipVersions, detectedMoments, generatedClips, projects, sourceVideos, subtitles } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned, rebuildCues } from "@/lib/data";
import { HttpError, handle, readJson } from "@/lib/http";
import { clipSettingsSchema, MAX_CLIP_SEC, MIN_CLIP_SEC, mergeClipSettings, mergeSettings, subtitleStyleSchema } from "@/lib/settings";
import { removePath, storagePath } from "@/lib/storage";

export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  const versions = await db.select().from(clipVersions).where(eq(clipVersions.clipId, id)).orderBy(desc(clipVersions.versionNo));
  const cues = await db.select().from(subtitles).where(eq(subtitles.clipId, id)).orderBy(asc(subtitles.idx));
  const moment = clip.momentId ? (await db.select().from(detectedMoments).where(eq(detectedMoments.id, clip.momentId)).limit(1))[0] : null;
  return Response.json({
    clip: { ...clip, settings: mergeClipSettings(clip.settings, null, mergeSettings(project.settings)) },
    project: { id: project.id, title: project.title },
    video: { id: video.id, title: video.title, durationSec: video.durationSec, width: video.width, height: video.height },
    versions: versions.map((v) => ({ id: v.id, versionNo: v.versionNo, kind: v.kind, status: v.status, durationSec: v.durationSec, startSec: v.startSec, endSec: v.endSec, sizeBytes: v.sizeBytes, error: v.error, createdAt: v.createdAt, params: v.params })),
    subtitles: cues.map((c) => ({ id: c.id, idx: c.idx, startSec: c.startSec, endSec: c.endSec, text: c.text, edited: c.edited })),
    moment: moment && { startSec: moment.startSec, endSec: moment.endSec, peakSec: moment.peakSec, score: moment.score, funny: moment.funny, interesting: moment.interesting, emotional: moment.emotional, surprise: moment.surprise, chat: moment.chat, laughter: moment.laughter, context: moment.context, standalone: moment.standalone, signals: moment.signals },
  });
});

const patchSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  startSec: z.number().min(0).optional(),
  endSec: z.number().min(0).optional(),
  settings: z
    .object({
      aspect: clipSettingsSchema.shape.aspect.optional(),
      removePauses: z.boolean().optional(),
      cropMode: clipSettingsSchema.shape.cropMode.optional(),
      cropX: z.number().min(0).max(1).optional(),
      subtitles: subtitleStyleSchema.partial().optional(),
    })
    .optional(),
  currentVersionId: z.string().uuid().optional(),
});

export const PATCH = handle<P>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  const body = patchSchema.parse(await readJson(req));
  const upd: Partial<typeof generatedClips.$inferInsert> = {};
  if (body.title) upd.title = body.title;
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  const settings = mergeClipSettings(clip.settings, body.settings, mergeSettings(project.settings));
  if (body.settings) upd.settings = settings;
  let rangeChanged = false;
  if (body.startSec !== undefined || body.endSec !== undefined) {
    const start = body.startSec ?? clip.startSec;
    const end = body.endSec ?? clip.endSec;
    const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
    if (end - start < MIN_CLIP_SEC - 0.01 || end - start > MAX_CLIP_SEC + 0.01) throw new HttpError(400, `Длительность клипа должна быть от ${MIN_CLIP_SEC} до ${MAX_CLIP_SEC} секунд`);
    if (video.durationSec && end > video.durationSec + 0.01) throw new HttpError(400, "Конец клипа за пределами видео");
    rangeChanged = start !== clip.startSec || end !== clip.endSec;
    upd.startSec = start;
    upd.endSec = end;
  }
  if (body.currentVersionId) {
    const [v] = await db.select().from(clipVersions).where(eq(clipVersions.id, body.currentVersionId)).limit(1);
    if (!v || v.clipId !== id || v.status !== "ready") throw new HttpError(400, "Версия недоступна");
    upd.currentVersionId = v.id;
  }
  if (Object.keys(upd).length) await db.update(generatedClips).set(upd).where(eq(generatedClips.id, id));
  if (rangeChanged || (body.settings?.aspect && body.settings.aspect !== clip.settings && false)) {
    await rebuildCues(id, { keepEdited: true, aspect: settings.aspect });
  }
  return Response.json({ ok: true });
});

export const DELETE = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  await removePath(storagePath("clips", user.id, id));
  await db.delete(generatedClips).where(eq(generatedClips.id, id));
  const rest = await db.select({ id: generatedClips.id }).from(generatedClips).where(eq(generatedClips.projectId, clip.projectId));
  await db.update(projects).set({ clipsCount: rest.length, updatedAt: new Date() }).where(eq(projects.id, clip.projectId));
  return Response.json({ ok: true });
});
