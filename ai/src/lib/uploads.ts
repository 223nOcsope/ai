import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { sourceVideos, uploads } from "@/db/schema";
import { config } from "./env";
import { extractFrameJpeg, probe } from "./ffmpeg";
import { HttpError } from "./http";
import { ensureDir, extOf, removePath, safeFileName, storagePath } from "./storage";

const locks = new Set<string>();

export async function createUpload(userId: string, input: { filename: string; size: number; mime?: string }) {
  const limit = config.maxUploadBytes();
  if (!Number.isFinite(input.size) || input.size <= 0) throw new HttpError(400, "Пустой файл");
  if (limit && input.size > limit) throw new HttpError(413, "Файл превышает лимит, настроенный на сервере (MAX_UPLOAD_BYTES)");
  const mime = (input.mime ?? "").toLowerCase();
  if (mime && !mime.startsWith("video/") && !mime.startsWith("audio/") && mime !== "application/octet-stream" && mime !== "application/x-matroska") {
    throw new HttpError(415, "Неподдерживаемый MIME-тип: " + mime);
  }
  const filename = safeFileName(input.filename, "video");
  const [row] = await db.insert(uploads).values({ userId, filename, size: input.size, mime, tmpPath: "" }).returning();
  const tmp = storagePath("uploads", userId, `${row.id}.part`);
  await ensureDir(path.dirname(tmp));
  await fsp.writeFile(tmp, "");
  await db.update(uploads).set({ tmpPath: tmp }).where(eq(uploads.id, row.id));
  return { ...row, tmpPath: tmp };
}

export async function getUpload(userId: string, id: string) {
  const [row] = await db.select().from(uploads).where(and(eq(uploads.id, id), eq(uploads.userId, userId))).limit(1);
  if (!row) throw new HttpError(404, "Загрузка не найдена");
  return row;
}

/** Appends one chunk at `offset` by streaming the body to disk (never buffered in RAM). */
export async function appendChunk(userId: string, id: string, offset: number, body: ReadableStream<Uint8Array> | null) {
  const row = await getUpload(userId, id);
  if (row.status !== "uploading") throw new HttpError(409, "Загрузка уже завершена или отменена", { received: row.received, status: row.status });
  if (offset !== row.received) throw new HttpError(409, "Неверное смещение — продолжите с позиции сервера", { received: row.received });
  if (!body) throw new HttpError(400, "Пустое тело запроса");
  if (locks.has(id)) throw new HttpError(409, "Предыдущий фрагмент ещё записывается", { received: row.received });
  locks.add(id);
  try {
    let written = 0;
    const counter = new Transform({
      transform(chunk, _e, cb) {
        written += chunk.length;
        if (offset + written > row.size) return cb(new HttpError(413, "Получено больше данных, чем заявлено"));
        cb(null, chunk);
      },
    });
    const ws = fs.createWriteStream(row.tmpPath, { flags: "r+", start: offset });
    await pipeline(Readable.fromWeb(body as never), counter, ws);
    const received = offset + written;
    await db.update(uploads).set({ received, updatedAt: new Date() }).where(eq(uploads.id, id));
    return { received, size: row.size, complete: received >= row.size };
  } finally {
    locks.delete(id);
  }
}

/** Validates the real container format with ffprobe, moves into originals and creates the SourceVideo. */
export async function completeUpload(userId: string, id: string) {
  const row = await getUpload(userId, id);
  if (row.status === "complete" && row.videoId) return { videoId: row.videoId };
  if (row.received !== row.size) throw new HttpError(409, "Файл загружен не полностью", { received: row.received });
  await fsp.truncate(row.tmpPath, row.size);

  let info;
  try {
    info = await probe(row.tmpPath);
    if (!info.hasVideo || !(info.durationSec > 0)) throw new Error("В файле нет видеодорожки");
  } catch (e) {
    await removePath(row.tmpPath);
    await db.update(uploads).set({ status: "failed", error: String((e as Error).message) }).where(eq(uploads.id, id));
    throw new HttpError(415, "Файл не является поддерживаемым видео: " + (e as Error).message);
  }

  const [video] = await db
    .insert(sourceVideos)
    .values({
      userId,
      title: row.filename.replace(/\.[^.]+$/, "") || row.filename,
      origin: "upload",
      sizeBytes: row.size,
      durationSec: info.durationSec,
      width: info.width,
      height: info.height,
      fps: info.fps,
      videoCodec: info.videoCodec,
      audioCodec: info.audioCodec,
      audioTracks: info.audioTracks,
      container: info.container,
    })
    .returning();

  const dest = storagePath("originals", userId, `${video.id}${extOf(row.filename)}`);
  await ensureDir(path.dirname(dest));
  await fsp.rename(row.tmpPath, dest);
  let thumb: string | null = storagePath("originals", userId, `${video.id}.jpg`);
  try {
    await extractFrameJpeg(dest, Math.min(info.durationSec * 0.1, 30), thumb, 480);
  } catch {
    thumb = null;
  }
  await db.update(sourceVideos).set({ filePath: dest, thumbPath: thumb }).where(eq(sourceVideos.id, video.id));
  await db.update(uploads).set({ status: "complete", videoId: video.id, tmpPath: "" }).where(eq(uploads.id, id));
  return { videoId: video.id };
}

export async function cancelUpload(userId: string, id: string) {
  const row = await getUpload(userId, id);
  if (row.status === "uploading") {
    await removePath(row.tmpPath);
    await db.update(uploads).set({ status: "canceled", tmpPath: "" }).where(eq(uploads.id, id));
  }
}

/** Removes abandoned partial uploads. */
export async function cleanupStaleUploads() {
  const cutoff = new Date(Date.now() - config.uploadTtlHours() * 3600_000);
  const stale = await db.select().from(uploads).where(and(eq(uploads.status, "uploading"), lt(uploads.updatedAt, cutoff)));
  for (const u of stale) {
    await removePath(u.tmpPath);
    await db.update(uploads).set({ status: "canceled", tmpPath: "" }).where(eq(uploads.id, u.id));
  }
  return stale.length;
}
