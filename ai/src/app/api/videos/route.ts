import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects, sourceVideos } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireApiUser();
  const rows = await db
    .select({
      id: sourceVideos.id, title: sourceVideos.title, origin: sourceVideos.origin, originUrl: sourceVideos.originUrl, platform: sourceVideos.platform,
      sizeBytes: sourceVideos.sizeBytes, durationSec: sourceVideos.durationSec, width: sourceVideos.width, height: sourceVideos.height,
      status: sourceVideos.status, createdAt: sourceVideos.createdAt, hasThumb: sql<boolean>`${sourceVideos.thumbPath} is not null`,
      projectsCount: sql<number>`(select count(*)::int from ${projects} p where p.source_video_id = ${sourceVideos.id})`,
    })
    .from(sourceVideos)
    .where(eq(sourceVideos.userId, user.id))
    .orderBy(desc(sourceVideos.createdAt));
  return Response.json({ videos: rows });
});
