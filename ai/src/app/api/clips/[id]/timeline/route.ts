import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { analysisSegments, projects, sourceVideos } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getClipOwned, loadTranscript } from "@/lib/data";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

// Signal timeline around the clip (for the editor): energy, laughter, chat, speech, motion per second + transcript.
export const GET = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const clip = await getClipOwned(user.id, id);
  const [project] = await db.select().from(projects).where(eq(projects.id, clip.projectId)).limit(1);
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  const dur = video.durationSec ?? clip.endSec + 30;
  const from = Math.max(0, Math.floor(clip.startSec - 40));
  const to = Math.min(Math.ceil(dur), Math.ceil(clip.endSec + 40));
  const rows = await db
    .select()
    .from(analysisSegments)
    .where(and(eq(analysisSegments.projectId, project.id), eq(analysisSegments.kind, "signal"), lte(analysisSegments.startSec, to), gte(analysisSegments.endSec, from)));
  const keys = ["energy", "laughter", "speech", "motion", "chat"] as const;
  const out: Record<string, number[]> = {};
  for (const k of keys) out[k] = new Array(to - from).fill(0);
  for (const r of rows) {
    const d = r.data as { t0: number } & Record<string, number[] | undefined>;
    for (const k of keys) {
      const arr = d[k];
      if (!arr) continue;
      for (let t = from; t < to; t++) {
        const v = arr[t - d.t0];
        if (v !== undefined) out[k][t - from] = v;
      }
    }
  }
  const transcript = await loadTranscript(project.id, from, to);
  return Response.json({
    from, to, duration: dur, signals: out,
    transcript: transcript.map((s) => ({ start: s.start, end: s.end, text: s.text })),
  });
});
