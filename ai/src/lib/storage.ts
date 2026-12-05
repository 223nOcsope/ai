import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./env";

/**
 * Storage abstraction. Originals and rendered clips live in separate trees.
 * Only the local driver is implemented; swap the functions here for an S3 driver.
 */
export type Area = "uploads" | "originals" | "clips" | "work" | "chat";

export function storagePath(area: Area, ...parts: string[]): string {
  const root = path.join(config.storageDir(), area);
  const full = path.resolve(root, ...parts);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("Недопустимый путь хранилища");
  return full;
}

export async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function removePath(p: string | null | undefined) {
  if (!p) return;
  await fs.rm(p, { recursive: true, force: true }).catch(() => undefined);
}

export async function exists(p: string) {
  return fs.stat(p).then(() => true, () => false);
}

export function safeFileName(name: string, fallback = "file") {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

export function extOf(name: string): string {
  const e = path.extname(name).toLowerCase().replace(/[^a-z0-9.]/g, "");
  return e && e.length <= 6 ? e : ".video";
}
