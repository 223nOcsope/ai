import { eq } from "drizzle-orm";
import { db } from "@/db";
import { generatedClips, processingJobs, projects, sourceVideos } from "@/db/schema";
import { and, inArray } from "drizzle-orm";
import { requireApiUser } from "@/lib/auth";
import { getVideoOwned } from "@/lib/data";
import { HttpError, handle } from "@/lib/http";
import { cancelJob } from "@/lib/queue";
import { removePath, storagePath } from "@/lib/storage";

export const dynamic = "force-dynamic";

export const DELETE = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const video = await getVideoOwned(user.id, id);
  const projs = await db.select({ id: projects.id }).from(projects).where(eq(projects.sourceVideoId, video.id));
  const ids = projs.map((p) => p.id);
  if (ids.length) {
    const active = await db.select().from(processingJobs).where(and(inArray(processingJobs.projectId, ids), inArray(processingJobs.status, ["queued", "running"])));
    if (active.some((j) => j.status === "running")) {
      for (const j of active) await cancelJob(user.id, j.id);
      throw new HttpError(409, "Идёт обработка этого видео. Отмена запрошена — повторите удаление через несколько секунд.");
    }
    for (const j of active) await cancelJob(user.id, j.id);
    const clips = await db.select({ id: generatedClips.id }).from(generatedClips).where(inArray(generatedClips.projectId, ids));
    for (const c of clips) await removePath(storagePath("clips", user.id, c.id));
  }
  await db.delete(sourceVideos).where(eq(sourceVideos.id, video.id));
  await removePath(video.filePath);
  await removePath(video.thumbPath);
  return Response.json({ ok: true });
});
