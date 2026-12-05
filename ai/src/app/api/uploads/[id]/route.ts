import { requireApiUser } from "@/lib/auth";
import { config } from "@/lib/env";
import { HttpError, assertUuid, handle } from "@/lib/http";
import { appendChunk, cancelUpload, getUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";

type P = { id: string };

// Resume support: the client asks how many bytes the server already has.
export const GET = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const u = await getUpload(user.id, assertUuid(id));
  return Response.json({ id: u.id, received: u.received, size: u.size, status: u.status, videoId: u.videoId, chunkSize: config.uploadChunkBytes });
});

// Append one chunk. Header `Upload-Offset` must equal the number of bytes already stored.
export const PATCH = handle<P>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const offset = Number(req.headers.get("upload-offset"));
  if (!Number.isInteger(offset) || offset < 0) throw new HttpError(400, "Нужен заголовок Upload-Offset");
  const res = await appendChunk(user.id, assertUuid(id), offset, req.body);
  return Response.json(res);
});

export const DELETE = handle<P>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  await cancelUpload(user.id, assertUuid(id));
  return Response.json({ ok: true });
});
