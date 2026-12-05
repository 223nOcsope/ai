import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";

export async function serveFile(
  req: Request,
  filePath: string | null | undefined,
  opts: { contentType: string; downloadName?: string; cache?: string },
): Promise<Response> {
  if (!filePath) return Response.json({ error: "Файл не найден" }, { status: 404 });
  const st = await fsp.stat(filePath).catch(() => null);
  if (!st || !st.isFile()) return Response.json({ error: "Файл не найден" }, { status: 404 });
  const size = st.size;
  const headers = new Headers({
    "Content-Type": opts.contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": opts.cache ?? "private, max-age=0, must-revalidate",
    "X-Content-Type-Options": "nosniff",
  });
  if (opts.downloadName) {
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`);
  }
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.get("range");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      if (m[1] === "" && m[2] !== "") {
        start = Math.max(0, size - Number(m[2]));
      } else {
        start = Number(m[1]);
        if (m[2] !== "") end = Math.min(size - 1, Number(m[2]));
      }
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      }
      status = 206;
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
  }
  headers.set("Content-Length", String(end - start + 1));
  if (size === 0) return new Response(null, { status: 200, headers });
  const stream = fs.createReadStream(filePath, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream, { status, headers });
}
