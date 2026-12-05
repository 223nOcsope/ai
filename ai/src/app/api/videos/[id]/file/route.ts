import path from "node:path";
import { requireApiUser } from "@/lib/auth";
import { getVideoOwned } from "@/lib/data";
import { handle } from "@/lib/http";
import { serveFile } from "@/lib/serve";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
};

export const GET = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const v = await getVideoOwned(user.id, id);
  return serveFile(req, v.filePath, { contentType: TYPES[path.extname(v.filePath ?? "").toLowerCase()] ?? "application/octet-stream" });
});
