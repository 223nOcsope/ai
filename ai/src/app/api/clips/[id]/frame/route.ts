import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, sourceVideos } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned } from "@/lib/data";
import { extractFrameJpeg } from "@/lib/ffmpeg";
import { HttpError, handle } from "@/lib/http";
import { serveFile } from "@/lib/serve";
import { ensureDir, exists, storagePath } from "@/lib/storage";

export const dynamic = "force-dynamic";

// A source frame from the middle of the clip — used by the editor to position the crop window.
export const GET = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  if (!video.filePath) throw new HttpError(404, "Исходное видео недоступно");
  const t = Math.round(((clip.startSec + clip.endSec) / 2) * 10) / 10;
  const dir = await ensureDir(storagePath("clips", user.id, id));
  const out = path.join(dir, `frame-${t}.jpg`);
  if (!(await exists(out))) await extractFrameJpeg(video.filePath, t, out, 640);
  return serveFile(req, out, { contentType: "image/jpeg", cache: "private, max-age=300" });
});
