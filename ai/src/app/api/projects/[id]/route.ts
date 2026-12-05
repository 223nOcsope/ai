import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { generatedClips, processingJobs, projects, sourceVideos } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getProjectOwned } from "@/lib/data";
import { HttpError, handle } from "@/lib/http";
import { cancelJob, enqueueJob } from "@/lib/queue";
import { removePath, storagePath } from "@/lib/storage";

export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const project = await getProjectOwned(user.id, id);
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  const [job] = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.projectId, id), eq(processingJobs.type, "analyze")))
    .orderBy(desc(processingJobs.createdAt))
    .limit(1);
  return Response.json({
    project: { ...project, settings: project.settings },
    video: video && { id: video.id, title: video.title, durationSec: video.durationSec, width: video.width, height: video.height, sizeBytes: video.sizeBytes, origin: video.origin, originUrl: video.originUrl, hasThumb: !!video.thumbPath },
    job: job && {
      id: job.id, status: job.status, stage: job.stage, progress: job.progress, stages: job.stages, error: job.error, errorCode: job.errorCode,
      attempts: job.attempts, maxAttempts: job.maxAttempts, startedAt: job.startedAt, finishedAt: job.finishedAt,
    },
  });
});

// start / re-run analysis (also used to retry after a failure)
export const POST = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const project = await getProjectOwned(user.id, id);
  if (project.status === "processing" || project.status === "queued") {
    const { job } = await enqueueJob({ userId: user.id, type: "analyze", projectId: id, dedupeKey: `analyze:${id}` });
    return Response.json({ jobId: job.id, alreadyRunning: true });
  }
  await db.update(projects).set({ status: "queued", error: null, updatedAt: new Date() }).where(eq(projects.id, id));
  const { job, created } = await enqueueJob({ userId: user.id, type: "analyze", projectId: id, dedupeKey: `analyze:${id}` });
  return Response.json({ jobId: job.id, alreadyRunning: !created });
});

export const DELETE = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const project = await getProjectOwned(user.id, id);
  const active = await db.select().from(processingJobs).where(and(eq(processingJobs.projectId, id), inArray(processingJobs.status, ["queued", "running"])));
  for (const j of active) await cancelJob(user.id, j.id);
  if (active.some((j) => j.status === "running")) throw new HttpError(409, "Идёт обработка. Отмена запрошена — повторите удаление через несколько секунд.");
  const clips = await db.select({ id: generatedClips.id }).from(generatedClips).where(eq(generatedClips.projectId, project.id));
  for (const c of clips) await removePath(storagePath("clips", user.id, c.id));
  await db.delete(projects).where(eq(projects.id, project.id));
  return Response.json({ ok: true });
});
