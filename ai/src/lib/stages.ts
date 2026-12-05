import { eq } from "drizzle-orm";
import { db } from "@/db";
import { processingJobs } from "@/db/schema";
import { STAGES } from "./i18n";

export type StageStatus = "pending" | "running" | "done" | "skipped" | "failed";
export interface StageState {
  status: StageStatus;
  progress: number; // 0..100 — real progress reported by the worker
  note?: string;
}

const WEIGHTS: Record<string, number> = { fetch: 5, audio: 14, speech: 20, visual: 14, chat: 3, detect: 5, score: 9, clips: 3, subtitles: 3, render: 24 };

/** Persists real per-stage progress into processing_jobs (throttled). */
export class StageTracker {
  state: Record<string, StageState>;
  private last = 0;
  private writing: Promise<void> = Promise.resolve();

  constructor(private jobId: string, stageKeys: readonly string[] = STAGES, initial?: Record<string, StageState>) {
    this.state = {};
    for (const k of stageKeys) this.state[k] = initial?.[k] ?? { status: "pending", progress: 0 };
  }

  overall() {
    let sum = 0, tot = 0;
    for (const [k, v] of Object.entries(this.state)) {
      const w = WEIGHTS[k] ?? 10;
      tot += w;
      sum += w * (v.status === "done" || v.status === "skipped" ? 100 : v.progress);
    }
    return tot ? sum / tot : 0;
  }

  async set(key: string, patch: Partial<StageState>) {
    const cur = this.state[key] ?? { status: "pending" as StageStatus, progress: 0 };
    const next = { ...cur, ...patch };
    if (next.status === "done") next.progress = 100;
    this.state[key] = next;
    const statusChanged = patch.status !== undefined && patch.status !== cur.status;
    const now = Date.now();
    if (!statusChanged && now - this.last < 600) return;
    await this.flush();
  }

  async flush() {
    this.last = Date.now();
    const running = Object.entries(this.state).find(([, v]) => v.status === "running")?.[0] ?? null;
    const snapshot = JSON.parse(JSON.stringify(this.state));
    const progress = this.overall();
    this.writing = this.writing
      .then(async () => {
        await db.update(processingJobs).set({ stages: snapshot, stage: running, progress }).where(eq(processingJobs.id, this.jobId));
      })
      .catch(() => undefined);
    await this.writing;
  }
}
