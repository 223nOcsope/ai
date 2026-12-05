import { z } from "zod";
import { requireApiUser } from "@/lib/auth";
import { config } from "@/lib/env";
import { handle, readJson } from "@/lib/http";
import { createUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";

const schema = z.object({ filename: z.string().min(1).max(300), size: z.number().int().positive(), mime: z.string().max(100).optional() });

export const POST = handle(async (req) => {
  const user = await requireApiUser();
  const body = schema.parse(await readJson(req));
  const up = await createUpload(user.id, body);
  return Response.json({ id: up.id, chunkSize: config.uploadChunkBytes, received: 0 });
});
