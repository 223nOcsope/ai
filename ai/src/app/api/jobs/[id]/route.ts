import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { clipVersions, processingJobs, projects } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { HttpError, assertUuid, handle, readJson } from "@/lib/http";
import { cancelJob, enqueueJob } from "@/lib/queue";

export const dynamic = "force-dynamic";

const schema = z.object({ action: z.enum(["cancel", "retry"]) });

export const POST = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const { action } = schema.parse(await readJson(req));
  const [job] = await db.select().from(processingJobs).where(and(eq(processingJobs.id, assertUuid(id)), eq(processingJobs.userId, user.id))).limit(1);
  if (!job) throw new HttpError(404, "Задача не найдена");
  if (action === "cancel") {
    await cancelJob(user.id, id);
    return Response.json({ ok: true });
  }
  if (job.status !== "failed" && job.status !== "canceled") throw new HttpError(409, "Повторить можно только завершившуюся ошибкой или отменённую задачу");
  if (job.type === "analyze" && job.projectId) {
    await db.update(projects).set({ status: "queued", error: null, updatedAt: new Date() }).where(eq(projects.id, job.projectId));
    const r = await enqueueJob({ userId: user.id, type: "analyze", projectId: job.projectId, dedupeKey: `analyze:${job.projectId}` });
    return Response.json({ jobId: r.job.id });
  }
  if (job.type === "render_clip" && job.clipId) {
    const payload = job.payload as { versionId: string };
    await db.update(clipVersions).set({ status: "rendering", error: null }).where(eq(clipVersions.id, payload.versionId));
    const r = await enqueueJob({ userId: user.id, type: "render_clip", projectId: job.projectId ?? undefined, clipId: job.clipId, dedupeKey: `render:${job.clipId}`, payload });
    return Response.json({ jobId: r.job.id });
  }
  throw new HttpError(400, "Неизвестный тип задачи");
});
