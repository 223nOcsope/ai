import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { generatedClips, processingJobs, projects } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireApiUser();
  const rows = await db
    .select({
      id: processingJobs.id, type: processingJobs.type, status: processingJobs.status, stage: processingJobs.stage, progress: processingJobs.progress,
      stages: processingJobs.stages, error: processingJobs.error, attempts: processingJobs.attempts, maxAttempts: processingJobs.maxAttempts,
      createdAt: processingJobs.createdAt, startedAt: processingJobs.startedAt, finishedAt: processingJobs.finishedAt, runAfter: processingJobs.runAfter,
      projectId: processingJobs.projectId, projectTitle: projects.title, clipId: processingJobs.clipId, clipTitle: generatedClips.title,
    })
    .from(processingJobs)
    .leftJoin(projects, eq(projects.id, processingJobs.projectId))
    .leftJoin(generatedClips, eq(generatedClips.id, processingJobs.clipId))
    .where(eq(processingJobs.userId, user.id))
    .orderBy(desc(processingJobs.createdAt))
    .limit(100);
  return Response.json({ jobs: rows });
});
