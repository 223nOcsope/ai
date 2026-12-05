import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clipVersions } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned } from "@/lib/data";
import { HttpError, handle, isUuid } from "@/lib/http";
import { serveFile } from "@/lib/serve";
import { safeFileName } from "@/lib/storage";

export const dynamic = "force-dynamic";

// ?version=<id> picks a version (default: current); ?download=1 forces a download; ?thumb=1 returns the poster.
export const GET = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  const sp = req.nextUrl.searchParams;
  const versionId = sp.get("version") && isUuid(sp.get("version")!) ? sp.get("version")! : clip.currentVersionId;
  if (!versionId) throw new HttpError(404, "Клип ещё не готов");
  const [v] = await db.select().from(clipVersions).where(and(eq(clipVersions.id, versionId), eq(clipVersions.clipId, id))).limit(1);
  if (!v || v.status !== "ready") throw new HttpError(404, "Версия клипа не готова");
  if (sp.get("thumb")) return serveFile(req, v.thumbPath, { contentType: "image/jpeg", cache: "private, max-age=300" });
  return serveFile(req, v.filePath, {
    contentType: "video/mp4",
    downloadName: sp.get("download") ? `${safeFileName(clip.title, "clip")} v${v.versionNo}.mp4` : undefined,
  });
});
