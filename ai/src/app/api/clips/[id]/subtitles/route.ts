import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { subtitles } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned } from "@/lib/data";
import { handle, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  cues: z.array(z.object({ startSec: z.number().min(0), endSec: z.number().min(0), text: z.string().max(400), edited: z.boolean().optional() })).max(400),
});

export const GET = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  await getClipOwned(user.id, id);
  const rows = await db.select().from(subtitles).where(eq(subtitles.clipId, id)).orderBy(asc(subtitles.idx));
  return Response.json({ cues: rows });
});

// Replaces the full cue list (text and timing edits from the editor).
export const PUT = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  await getClipOwned(user.id, id);
  const body = schema.parse(await readJson(req));
  const cues = body.cues.filter((c) => c.text.trim() && c.endSec > c.startSec).sort((a, b) => a.startSec - b.startSec);
  await db.delete(subtitles).where(eq(subtitles.clipId, id));
  if (cues.length) await db.insert(subtitles).values(cues.map((c, idx) => ({ clipId: id, idx, startSec: c.startSec, endSec: c.endSec, text: c.text.trim(), edited: c.edited ?? true })));
  return Response.json({ ok: true, count: cues.length });
});
