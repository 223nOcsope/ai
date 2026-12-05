import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import ffmpegStatic from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";

export const FFMPEG: string = process.env.FFMPEG_PATH || (ffmpegStatic as unknown as string) || "ffmpeg";
export const FFPROBE: string = process.env.FFPROBE_PATH || ffprobeStatic.path || "ffprobe";

export class AbortedError extends Error {
  constructor() {
    super("Операция отменена");
    this.name = "AbortedError";
  }
}

function lowPriority(child: ChildProcess) {
  try {
    if (child.pid) os.setPriority(child.pid, 10);
  } catch {
    /* ignore */
  }
}

function bindAbort(child: ChildProcess, signal?: AbortSignal) {
  if (!signal) return () => undefined;
  const onAbort = () => child.kill("SIGKILL");
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

export interface ProbeInfo {
  durationSec: number;
  sizeBytes: number;
  container: string;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  audioTracks: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export function probe(file: string, signal?: AbortSignal): Promise<ProbeInfo> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
    const unbind = bindAbort(child, signal);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      unbind();
      if (signal?.aborted) return reject(new AbortedError());
      if (code !== 0) return reject(new Error("Файл не распознан как медиа: " + err.slice(-300)));
      try {
        const j = JSON.parse(out);
        const streams: Array<Record<string, any>> = j.streams ?? [];
        const v = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
        const audio = streams.filter((s) => s.codec_type === "audio");
        let w = Number(v?.width ?? 0);
        let h = Number(v?.height ?? 0);
        const rot = Number(v?.tags?.rotate ?? v?.side_data_list?.find((x: any) => x.rotation !== undefined)?.rotation ?? 0);
        if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [w, h] = [h, w];
        const [n, d] = String(v?.avg_frame_rate ?? "0/1").split("/").map(Number);
        const dur = Number(j.format?.duration ?? v?.duration ?? 0);
        resolve({
          durationSec: Number.isFinite(dur) ? dur : 0,
          sizeBytes: Number(j.format?.size ?? 0),
          container: String(j.format?.format_name ?? ""),
          width: w,
          height: h,
          fps: d ? n / d : 0,
          videoCodec: v?.codec_name ?? null,
          audioCodec: audio[0]?.codec_name ?? null,
          audioTracks: audio.length,
          hasVideo: !!v,
          hasAudio: audio.length > 0,
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

export interface RunOpts {
  signal?: AbortSignal;
  cwd?: string;
  durationSec?: number;
  onProgress?: (fraction: number) => void;
}

export function runFfmpeg(args: string[], opts: RunOpts = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-nostdin", "-loglevel", "error", "-progress", "pipe:1", "-nostats", ...args], {
      cwd: opts.cwd,
    });
    lowPriority(child);
    const unbind = bindAbort(child, opts.signal);
    let tail = "";
    let buf = "";
    child.stderr.on("data", (d) => {
      tail = (tail + d).slice(-4000);
    });
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (opts.onProgress && opts.durationSec && (line.startsWith("out_time_us=") || line.startsWith("out_time_ms="))) {
          const us = Number(line.split("=")[1]);
          if (Number.isFinite(us) && us >= 0) opts.onProgress(Math.min(1, us / 1e6 / opts.durationSec));
        }
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      unbind();
      if (opts.signal?.aborted) return reject(new AbortedError());
      if (code === 0) return resolve();
      reject(new Error(`ffmpeg завершился с кодом ${code}: ${tail.trim().slice(-600)}`));
    });
  });
}

/** Streams mono 16 kHz s16le PCM of the audio track to `onData` in constant memory. */
export function streamPcm(
  file: string,
  opts: { signal?: AbortSignal; track?: number; startSec?: number; durationSec?: number },
  onData: (buf: Buffer) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = ["-nostdin", "-loglevel", "error"];
    if (opts.startSec) args.push("-ss", String(opts.startSec));
    if (opts.durationSec) args.push("-t", String(opts.durationSec));
    args.push("-i", file, "-map", `0:a:${opts.track ?? 0}`, "-vn", "-sn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1");
    const child = spawn(FFMPEG, args);
    lowPriority(child);
    const unbind = bindAbort(child, opts.signal);
    let tail = "";
    let carry: Buffer | null = null;
    child.stderr.on("data", (d) => (tail = (tail + d).slice(-2000)));
    child.stdout.on("data", (chunk: Buffer) => {
      let b = carry ? Buffer.concat([carry, chunk]) : chunk;
      carry = null;
      if (b.length % 2 === 1) {
        carry = b.subarray(b.length - 1);
        b = b.subarray(0, b.length - 1);
      }
      if (b.length) onData(b);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      unbind();
      if (opts.signal?.aborted) return reject(new AbortedError());
      if (code === 0) return resolve();
      reject(new Error(`Не удалось извлечь аудио: ${tail.trim().slice(-400)}`));
    });
  });
}

/** Streams gray raw frames at `fps` scaled to w×h. */
export function streamGrayFrames(
  file: string,
  opts: { signal?: AbortSignal; fps: number; w: number; h: number; startSec?: number; durationSec?: number },
  onFrame: (frame: Buffer, index: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = ["-nostdin", "-loglevel", "error"];
    if (opts.startSec) args.push("-ss", String(opts.startSec));
    if (opts.durationSec) args.push("-t", String(opts.durationSec));
    args.push(
      "-i", file, "-an", "-sn", "-map", "0:v:0",
      "-vf", `fps=${opts.fps},scale=${opts.w}:${opts.h}:flags=area,format=gray`,
      "-f", "rawvideo", "pipe:1",
    );
    const child = spawn(FFMPEG, args);
    lowPriority(child);
    const unbind = bindAbort(child, opts.signal);
    const size = opts.w * opts.h;
    let pending: Buffer[] = [];
    let pendingLen = 0;
    let idx = 0;
    let tail = "";
    child.stderr.on("data", (d) => (tail = (tail + d).slice(-2000)));
    child.stdout.on("data", (chunk: Buffer) => {
      pending.push(chunk);
      pendingLen += chunk.length;
      if (pendingLen < size) return;
      let all = Buffer.concat(pending);
      let off = 0;
      while (all.length - off >= size) {
        onFrame(all.subarray(off, off + size), idx++);
        off += size;
      }
      all = all.subarray(off);
      pending = all.length ? [all] : [];
      pendingLen = all.length;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      unbind();
      if (opts.signal?.aborted) return reject(new AbortedError());
      if (code === 0) return resolve();
      reject(new Error(`Не удалось декодировать видео: ${tail.trim().slice(-400)}`));
    });
  });
}

export async function extractAudioMp3(file: string, out: string, startSec: number, durSec: number, track: number, signal?: AbortSignal) {
  await runFfmpeg(
    ["-ss", String(startSec), "-t", String(durSec), "-i", file, "-map", `0:a:${track}`, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", "-y", out],
    { signal },
  );
}

export async function extractFrameJpeg(file: string, atSec: number, out: string, width = 480, signal?: AbortSignal) {
  await runFfmpeg(
    ["-ss", String(Math.max(0, atSec)), "-i", file, "-map", "0:v:0", "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "4", "-y", out],
    { signal },
  );
}
