import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { processingJobs, projects, sourceVideos } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getUserSettings, getVideoOwned } from "@/lib/data";
import { HttpError, handle, readJson } from "@/lib/http";
import { startProject } from "@/lib/queue";
import { mergeSettings, settingsPatchSchema } from "@/lib/settings";
import { resolveSource, SourceError } from "@/lib/sources";

export const dynamic = "force-dynamic";

const schema = z.object({
  videoId: z.string().uuid().optional(),
  url: z.string().url().max(2000).optional(),
  title: z.string().trim().max(200).optional(),
  settings: settingsPatchSchema.optional(),
  start: z.boolean().optional(),
});

export const GET = handle(async () => {
  const user = await requireApiUser();
  const rows = await db
    .select({
      id: projects.id, title: projects.title, status: projects.status, error: projects.error, momentsCount: projects.momentsCount, clipsCount: projects.clipsCount,
      createdAt: projects.createdAt, videoId: projects.sourceVideoId, durationSec: sourceVideos.durationSec, hasThumb: sql<boolean>`${sourceVideos.thumbPath} is not null`,
      progress: sql<number | null>`(select j.progress from ${processingJobs} j where j.project_id = ${projects.id} and j.type='analyze' order by j.created_at desc limit 1)`,
      stage: sql<string | null>`(select j.stage from ${processingJobs} j where j.project_id = ${projects.id} and j.type='analyze' order by j.created_at desc limit 1)`,
    })
    .from(projects)
    .innerJoin(sourceVideos, eq(sourceVideos.id, projects.sourceVideoId))
    .where(eq(projects.userId, user.id))
    .orderBy(desc(projects.createdAt))
    .limit(200);
  return Response.json({ projects: rows });
});

export const POST = handle(async (req) => {
  const user = await requireApiUser();
  const body = schema.parse(await readJson(req));
  if (!body.videoId && !body.url) throw new HttpError(400, "Укажите videoId загруженного видео или ссылку на видео");

  let videoId = body.videoId;
  let title = body.title;
  if (videoId) {
    const v = await getVideoOwned(user.id, videoId);
    title ||= v.title;
  } else {
    try {
      const { info, url } = await resolveSource(body.url!);
      const [v] = await db
        .insert(sourceVideos)
        .values({ userId: user.id, title: title || info.title || url.hostname, origin: "url", originUrl: url.toString(), platform: info.platform, status: "pending_fetch" })
        .returning();
      videoId = v.id;
      title ||= v.title;
    } catch (e) {
      if (e instanceof SourceError) throw new HttpError(422, e.message, { suggestion: e.suggestion, code: e.code });
      throw e;
    }
  }
  const userSettings = await getUserSettings(user.id);
  const settings = mergeSettings(userSettings, body.settings);
  const [project] = await db.insert(projects).values({ userId: user.id, sourceVideoId: videoId!, title: title!, settings, status: "draft" }).returning();
  if (body.start) {
    await startProject(user.id, project.id);
  }
  return Response.json({ id: project.id });
});
