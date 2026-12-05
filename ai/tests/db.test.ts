import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { projects, sourceVideos, users } from "../src/db/schema";
import { runFfmpeg } from "../src/lib/ffmpeg";
import { HttpError } from "../src/lib/http";
import { cancelJob, enqueueJob } from "../src/lib/queue";
import { appendChunk, cancelUpload, completeUpload, createUpload, getUpload } from "../src/lib/uploads";

let userId = "";
let other = "";
const tmp = path.join(os.tmpdir(), "clipper-db-test");

const stream = (b: Uint8Array) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(b); c.close(); } });

before(async () => {
  process.env.STORAGE_DIR = path.join(tmp, "storage");
  await fs.mkdir(tmp, { recursive: true });
  const suffix = Math.random().toString(36).slice(2);
  [{ id: userId }] = await db.insert(users).values({ email: `t1-${suffix}@test.local`, name: "T1", passwordHash: "x" }).returning({ id: users.id });
  [{ id: other }] = await db.insert(users).values({ email: `t2-${suffix}@test.local`, name: "T2", passwordHash: "x" }).returning({ id: users.id });
});

after(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, other));
  await fs.rm(tmp, { recursive: true, force: true });
  await pool.end();
});

test("resumable chunked upload: resume from server offset, reject wrong offsets, validate real video format, isolate users", async () => {
  const src = path.join(tmp, "real.mp4");
  await runFfmpeg(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=12", "-f", "lavfi", "-i", "sine=duration=12", "-shortest", "-pix_fmt", "yuv420p", "-y", src]);
  const data = await fs.readFile(src);
  const up = await createUpload(userId, { filename: "real.mp4", size: data.length, mime: "video/mp4" });

  const half = Math.floor(data.length / 2);
  const r1 = await appendChunk(userId, up.id, 0, stream(data.subarray(0, half)));
  assert.equal(r1.received, half);
  // connection "dropped": client retries the same chunk → server answers 409 with the real offset
  await assert.rejects(() => appendChunk(userId, up.id, 0, stream(data.subarray(0, half))), (e: unknown) => e instanceof HttpError && e.status === 409 && e.extra?.received === half);
  assert.equal((await getUpload(userId, up.id)).received, half); // state survives (what a resuming client would read)
  await assert.rejects(() => getUpload(other, up.id), /не найдена/); // other user can't see it
  await assert.rejects(() => completeUpload(userId, up.id), (e: unknown) => e instanceof HttpError && e.status === 409); // incomplete
  const r2 = await appendChunk(userId, up.id, half, stream(data.subarray(half)));
  assert.ok(r2.complete);
  const { videoId } = await completeUpload(userId, up.id);
  const [v] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, videoId));
  assert.equal(v.userId, userId);
  assert.ok(Math.abs((v.durationSec ?? 0) - 12) < 1);
  assert.equal(v.width, 320);
  assert.ok(v.filePath && (await fs.stat(v.filePath)).size === data.length);
  assert.ok(v.thumbPath);
  // idempotent completion
  assert.equal((await completeUpload(userId, up.id)).videoId, videoId);

  // project persists in the DB
  const [p] = await db.insert(projects).values({ userId, sourceVideoId: videoId, title: "persist", status: "draft" }).returning();
  const [again] = await db.select().from(projects).where(eq(projects.id, p.id));
  assert.equal(again.title, "persist");
});

test("fake video is rejected after upload (real format check, not just the extension)", async () => {
  const junk = new Uint8Array(200_000).map((_, i) => (i * 7) % 251);
  const up = await createUpload(userId, { filename: "fake.mp4", size: junk.length, mime: "video/mp4" });
  await appendChunk(userId, up.id, 0, stream(junk));
  await assert.rejects(() => completeUpload(userId, up.id), (e: unknown) => e instanceof HttpError && e.status === 415);
  await assert.rejects(() => createUpload(userId, { filename: "x.exe", size: 10, mime: "application/x-msdownload" }), (e: unknown) => e instanceof HttpError && e.status === 415);
});

test("large upload streams to disk in chunks without buffering the whole file in RAM", async () => {
  const total = 96 * 1024 * 1024;
  const chunk = 8 * 1024 * 1024;
  const up = await createUpload(userId, { filename: "big.mkv", size: total, mime: "video/x-matroska" });
  const before = process.memoryUsage().rss;
  const buf = new Uint8Array(chunk).fill(7);
  for (let off = 0; off < total; off += chunk) {
    const r = await appendChunk(userId, up.id, off, stream(buf));
    assert.equal(r.received, off + chunk);
  }
  const growth = process.memoryUsage().rss - before;
  assert.ok(growth < 160 * 1024 * 1024, `rss grew ${(growth / 1e6).toFixed(0)} MB`);
  assert.equal((await fs.stat((await getUpload(userId, up.id)).tmpPath)).size, total);
  await cancelUpload(userId, up.id);
  assert.equal((await getUpload(userId, up.id)).status, "canceled");
  await assert.rejects(() => fs.stat(up.tmpPath)); // temp file cleaned up
});

test("job queue: duplicate jobs are deduplicated, cancel works, a canceled job can be restarted", async () => {
  const [v] = await db.insert(sourceVideos).values({ userId, title: "q", status: "ready" }).returning();
  const [p] = await db.insert(projects).values({ userId, sourceVideoId: v.id, title: "q", status: "queued" }).returning();
  const key = `analyze:${p.id}`;
  const a = await enqueueJob({ userId, type: "analyze", projectId: p.id, dedupeKey: key });
  const b = await enqueueJob({ userId, type: "analyze", projectId: p.id, dedupeKey: key });
  assert.ok(a.created && !b.created);
  assert.equal(a.job.id, b.job.id);
  await cancelJob(userId, a.job.id);
  const c = await enqueueJob({ userId, type: "analyze", projectId: p.id, dedupeKey: key });
  assert.ok(c.created, "after cancellation the same work can be queued again (retry)");
  assert.notEqual(c.job.id, a.job.id);
  assert.equal(await cancelJob(other, c.job.id), null); // can't touch someone else's job
});
