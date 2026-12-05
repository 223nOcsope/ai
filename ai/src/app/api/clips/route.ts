import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { clipVersions, generatedClips, projects } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getUserSettings } from "@/lib/data";
import { handle, isUuid } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const user = await requireApiUser();
  const sp = req.nextUrl.searchParams;
  const projectId = sp.get("projectId");
  const sort = sp.get("sort") ?? "best";
  const conds = [eq(generatedClips.userId, user.id)];
  if (projectId && isUuid(projectId)) conds.push(eq(generatedClips.projectId, projectId));
  const order =
    sort === "funny" ? [desc(generatedClips.funny)]
    : sort === "emotional" ? [desc(generatedClips.emotional)]
    : sort === "chat" ? [sql`${generatedClips.chatActivity} desc nulls last`, desc(generatedClips.score)]
    : sort === "time" ? [asc(projects.createdAt), asc(generatedClips.startSec)]
    : [desc(generatedClips.score)];
  const rows = await db
    .select({
      id: generatedClips.id, projectId: generatedClips.projectId, projectTitle: projects.title, title: generatedClips.title,
      description: generatedClips.description, reason: generatedClips.reason, category: generatedClips.category,
      score: generatedClips.score, funny: generatedClips.funny, emotional: generatedClips.emotional, chatActivity: generatedClips.chatActivity,
      startSec: generatedClips.startSec, endSec: generatedClips.endSec, status: generatedClips.status, error: generatedClips.error,
      currentVersionId: generatedClips.currentVersionId, settings: generatedClips.settings, createdAt: generatedClips.createdAt,
      durationSec: clipVersions.durationSec, versionStatus: clipVersions.status,
      versionsCount: sql<number>`(select count(*)::int from ${clipVersions} v where v.clip_id = ${generatedClips.id})`,
      renderingNew: sql<boolean>`exists (select 1 from ${clipVersions} v where v.clip_id = ${generatedClips.id} and v.status = 'rendering')`,
    })
    .from(generatedClips)
    .innerJoin(projects, eq(projects.id, generatedClips.projectId))
    .leftJoin(clipVersions, eq(clipVersions.id, generatedClips.currentVersionId))
    .where(and(...conds))
    .orderBy(...order)
    .limit(500);
  return Response.json({ clips: rows, tiers: (await getUserSettings(user.id)).tiers });
});
