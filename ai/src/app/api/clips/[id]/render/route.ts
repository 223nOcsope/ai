import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { clipVersions, detectedMoments, generatedClips, projects } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned, rebuildCues } from "@/lib/data";
import { HttpError, handle, readJson } from "@/lib/http";
import { enqueueJob } from "@/lib/queue";
import { defaultClipSettings, mergeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: z.enum(["edited", "regenerate"]).default("edited") });

// Creates a NEW version; previous versions (including the original auto version) are never overwritten.
export const POST = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const { kind } = schema.parse(await readJson(req).catch(() => ({})));
  let clip = await getClipOwned(user.id, id);
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  if (project.status === "processing" || project.status === "queued") throw new HttpError(409, "Проект ещё обрабатывается");

  if (kind === "regenerate") {
    const [m] = clip.momentId ? await db.select().from(detectedMoments).where(eq(detectedMoments.id, clip.momentId)).limit(1) : [];
    const settings = defaultClipSettings(mergeSettings(project.settings));
    await db
      .update(generatedClips)
      .set({ startSec: m?.startSec ?? clip.startSec, endSec: m?.endSec ?? clip.endSec, settings, title: m?.title ?? clip.title })
      .where(eq(generatedClips.id, id));
    await rebuildCues(id, { keepEdited: false, aspect: settings.aspect });
    [clip] = await db.select().from(generatedClips).where(eq(generatedClips.id, id)).limit(1);
  }

  const [last] = await db.select({ n: clipVersions.versionNo }).from(clipVersions).where(eq(clipVersions.clipId, id)).orderBy(desc(clipVersions.versionNo)).limit(1);
  const [ver] = await db
    .insert(clipVersions)
    .values({ clipId: id, versionNo: (last?.n ?? 0) + 1, kind: kind === "regenerate" ? "auto" : "edited", startSec: clip.startSec, endSec: clip.endSec })
    .returning();
  const { job, created } = await enqueueJob({ userId: user.id, type: "render_clip", projectId: clip.projectId, clipId: id, dedupeKey: `render:${id}`, payload: { versionId: ver.id } });
  if (!created) {
    await db.delete(clipVersions).where(eq(clipVersions.id, ver.id));
    throw new HttpError(409, "Рендеринг этого клипа уже идёт", { jobId: job.id });
  }
  return Response.json({ jobId: job.id, versionId: ver.id });
});
