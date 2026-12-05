import crypto from "node:crypto";
import fs from "node:fs/promises";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { generatedClips, processingJobs, projects } from "@/db/schema";
import { config } from "./env";
import { AbortedError } from "./ffmpeg";
import { PermanentError, runAnalyze, runRenderJob } from "./pipeline";
import { StageTracker } from "./stages";
import { STAGES } from "./i18n";
import { storagePath } from "./storage";
import { cleanupStaleUploads } from "./uploads";

export type JobRow = typeof processingJobs.$inferSelect;

/**
 * Postgres-backed durable job queue (FOR UPDATE SKIP LOCKED). Replaces Redis/Celery in this deployment:
 * jobs survive restarts, are retried with backoff, de-duplicated by `dedupeKey` and cancellable.
 */
export async function enqueueJob(input: {
  userId: string;
  type: "analyze" | "render_clip";
  projectId?: string;
  clipId?: string;
  dedupeKey: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
}): Promise<{ job: JobRow; created: boolean }> {
  try {
    const [job] = await db
      .insert(processingJobs)
      .values({
        userId: input.userId, type: input.type, projectId: input.projectId, clipId: input.clipId,
        dedupeKey: input.dedupeKey, payload: input.payload ?? {}, maxAttempts: input.maxAttempts ?? 3,
      })
      .returning();
    return { job, created: true };
  } catch (e) {
    if ((e as { code?: string }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") {
      const [existing] = await db
        .select()
        .from(processingJobs)
        .where(and(eq(processingJobs.dedupeKey, input.dedupeKey), inArray(processingJobs.status, ["queued", "running"])))
        .limit(1);
      if (existing) return { job: existing, created: false };
    }
    throw e;
  }
}

export async function cancelJob(userId: string, jobId: string) {
  const [job] = await db.select().from(processingJobs).where(and(eq(processingJobs.id, jobId), eq(processingJobs.userId, userId))).limit(1);
  if (!job) return null;
  if (job.status === "queued") {
    await db.update(processingJobs).set({ status: "canceled", finishedAt: new Date(), error: "Отменено пользователем" }).where(eq(processingJobs.id, jobId));
    await afterCancel(job);
  } else if (job.status === "running") {
    await db.update(processingJobs).set({ cancelRequested: true }).where(eq(processingJobs.id, jobId));
    controllers.get(jobId)?.abort();
  }
  return job;
}

async function afterCancel(job: JobRow) {
  if (job.type === "analyze" && job.projectId) {
    await db.update(projects).set({ status: "canceled", updatedAt: new Date() }).where(eq(projects.id, job.projectId));
  }
}

const controllers = new Map<string, AbortController>();

async function claim(workerId: string): Promise<string | null> {
  const res = await db.execute(sql`
    update processing_jobs set status='running', locked_by=${workerId}, heartbeat_at=now(),
      started_at=coalesce(started_at, now()), attempts=attempts+1, cancel_requested=false
    where id = (select id from processing_jobs where status='queued' and run_after <= now()
                order by created_at asc limit 1 for update skip locked)
    returning id`);
  const rows = (res as unknown as { rows: Array<{ id: string }> }).rows;
  return rows[0]?.id ?? null;
}

async function runJob(jobId: string) {
  const ac = new AbortController();
  controllers.set(jobId, ac);
  const hb = setInterval(async () => {
    try {
      const [r] = await db.update(processingJobs).set({ heartbeatAt: new Date() }).where(eq(processingJobs.id, jobId)).returning({ c: processingJobs.cancelRequested });
      if (r?.c) ac.abort();
    } catch {
      /* ignore */
    }
  }, 4000);
  const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, jobId)).limit(1);
  try {
    if (job.type === "analyze" && job.projectId) {
      const st = new StageTracker(job.id, STAGES);
      await runAnalyze(job.id, job.projectId, ac.signal, st);
    } else if (job.type === "render_clip" && job.clipId) {
      const st = new StageTracker(job.id, ["render"]);
      await runRenderJob((job.payload as { versionId: string }).versionId, job.clipId, ac.signal, st);
    } else {
      throw new PermanentError("Неизвестный тип задачи");
    }
    await db.update(processingJobs).set({ status: "done", progress: 100, stage: null, finishedAt: new Date(), error: null }).where(eq(processingJobs.id, jobId));
  } catch (e) {
    const err = e as Error;
    const canceled = ac.signal.aborted || err instanceof AbortedError;
    if (canceled) {
      await db.update(processingJobs).set({ status: "canceled", finishedAt: new Date(), error: "Отменено пользователем", stage: null }).where(eq(processingJobs.id, jobId));
      await afterCancel(job);
    } else {
      const permanent = err instanceof PermanentError || err.name === "SourceError";
      const message = friendlyError(err);
      console.error(`[queue] job ${jobId} (${job.type}) failed (attempt ${job.attempts + 1}/${job.maxAttempts}):`, err);
      const [cur] = await db.select({ attempts: processingJobs.attempts }).from(processingJobs).where(eq(processingJobs.id, jobId)).limit(1);
      if (permanent || (cur?.attempts ?? 1) >= job.maxAttempts) {
        await db
          .update(processingJobs)
          .set({ status: "failed", error: message, errorCode: err instanceof PermanentError ? err.code : "error", finishedAt: new Date(), stage: null })
          .where(eq(processingJobs.id, jobId));
        if (job.type === "analyze" && job.projectId) {
          await db.update(projects).set({ status: "failed", error: message, updatedAt: new Date() }).where(eq(projects.id, job.projectId));
        }
      } else {
        const delay = 15_000 * (cur?.attempts ?? 1);
        await db
          .update(processingJobs)
          .set({ status: "queued", error: `Временная ошибка, повтор через ${Math.round(delay / 1000)} с: ${message}`, runAfter: new Date(Date.now() + delay), lockedBy: null })
          .where(eq(processingJobs.id, jobId));
      }
    }
  } finally {
    clearInterval(hb);
    controllers.delete(jobId);
  }
}

function friendlyError(e: Error): string {
  const m = e.message || String(e);
  if (/ENOSPC/.test(m)) return "На сервере закончилось место на диске.";
  if (/API 401|API 403/.test(m)) return "AI-провайдер отклонил ключ API (401/403). Проверьте настройки ключей.";
  if (/API 429/.test(m)) return "AI-провайдер ограничил число запросов (429). Задача будет повторена.";
  return m.length > 600 ? m.slice(0, 600) + "…" : m;
}

type WorkerState = { started: boolean; running: Set<string>; id: string };

/** Re-queues jobs whose worker died (no heartbeat) and removes leftovers. */
async function maintenance() {
  const staleBefore = new Date(Date.now() - 60_000);
  await db
    .update(processingJobs)
    .set({ status: "queued", lockedBy: null, error: "Воркер был перезапущен — задача продолжена" })
    .where(and(eq(processingJobs.status, "running"), lt(processingJobs.heartbeatAt, staleBefore)));
  await cleanupStaleUploads().catch(() => undefined);
  // orphan work dirs older than 24h
  try {
    const dir = storagePath("work");
    for (const name of await fs.readdir(dir)) {
      const st = await fs.stat(`${dir}/${name}`);
      if (Date.now() - st.mtimeMs > 24 * 3600_000) await fs.rm(`${dir}/${name}`, { recursive: true, force: true });
    }
  } catch {
    /* work dir may not exist yet */
  }
  // clips stuck in 'rendering' without an active job
  await db.execute(sql`update generated_clips set status='failed', error='Рендеринг был прерван' where status='rendering' and not exists (select 1 from processing_jobs j where j.clip_id = generated_clips.id and j.status in ('queued','running')) and not exists (select 1 from processing_jobs j2 where j2.project_id = generated_clips.project_id and j2.type='analyze' and j2.status in ('queued','running'))`);
}

export function startWorker() {
  const g = globalThis as typeof globalThis & { __clipperWorker?: WorkerState };
  if (!config.workerEnabled() || g.__clipperWorker?.started) return;
  const state: WorkerState = { started: true, running: new Set(), id: `w-${process.pid}-${crypto.randomBytes(3).toString("hex")}` };
  g.__clipperWorker = state;
  // at startup every previously "running" job belongs to a dead process
  db.update(processingJobs)
    .set({ status: "queued", lockedBy: null, error: "Сервер был перезапущен — задача продолжена" })
    .where(eq(processingJobs.status, "running"))
    .then(() => maintenance())
    .catch((e) => console.error("[worker] startup recovery failed", e));
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      while (state.running.size < config.workerConcurrency()) {
        const id = await claim(state.id);
        if (!id) break;
        state.running.add(id);
        void runJob(id).finally(() => state.running.delete(id));
      }
    } catch (e) {
      console.error("[worker] tick failed", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  setInterval(tick, 2000).unref?.();
  setInterval(() => maintenance().catch(() => undefined), 10 * 60_000).unref?.();
  console.log(`[worker] started ${state.id}, concurrency ${config.workerConcurrency()}`);
}

export async function clipRenderOwner(clipId: string) {
  const [c] = await db.select({ userId: generatedClips.userId }).from(generatedClips).where(eq(generatedClips.id, clipId)).limit(1);
  return c?.userId;
}

export async function startProject(userId: string, projectId: string) {
  await db.update(projects).set({ status: "queued", error: null, updatedAt: new Date() }).where(eq(projects.id, projectId));
  return enqueueJob({ userId, type: "analyze", projectId, dedupeKey: `analyze:${projectId}` });
}
