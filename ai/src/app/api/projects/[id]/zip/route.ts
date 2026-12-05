import { ZipArchive } from "archiver";
import { Readable } from "node:stream";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clipVersions, generatedClips } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getProjectOwned } from "@/lib/data";
import { HttpError, handle } from "@/lib/http";
import { safeFileName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const project = await getProjectOwned(user.id, id);
  const rows = await db
    .select({ title: generatedClips.title, score: generatedClips.score, file: clipVersions.filePath })
    .from(generatedClips)
    .innerJoin(clipVersions, eq(clipVersions.id, generatedClips.currentVersionId))
    .where(and(eq(generatedClips.projectId, id), eq(generatedClips.status, "ready"), eq(clipVersions.status, "ready")))
    .orderBy(asc(generatedClips.startSec));
  const files = rows.filter((r) => r.file);
  if (!files.length) throw new HttpError(404, "Нет готовых клипов для архива");
  const archive = new ZipArchive({ zlib: { level: 0 } }); // mp4 is already compressed — store only
  archive.on("error", (e: Error) => console.error("[zip]", e));
  files.forEach((f, i) => archive.file(f.file!, { name: `${String(i + 1).padStart(2, "0")} ${safeFileName(f.title, "clip")} [${f.score}].mp4` }));
  void archive.finalize();
  return new Response(Readable.toWeb(archive) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeFileName(project.title, "clips"))}.zip`,
      "Cache-Control": "no-store",
    },
  });
});
