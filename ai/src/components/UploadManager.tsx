"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { fmtBytes } from "@/lib/format";
import { ProgressBar } from "./ui";

type Status = "queued" | "uploading" | "paused" | "finishing" | "done" | "error";
interface Item {
  key: string;
  file: File;
  uploadId?: string;
  status: Status;
  sent: number;
  speed: number;
  error?: string;
  videoId?: string;
  note?: string;
}

interface Runtime {
  xhr?: XMLHttpRequest;
  paused?: boolean;
  removed?: boolean;
}

const fingerprint = (f: File) => `clipper-upload:${f.name}:${f.size}:${f.lastModified}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ACCEPT = ".mp4,.mov,.mkv,.webm,.avi,.m4v,.flv,.ts,.mts,.wmv,.mpg,.mpeg,.3gp,video/*";

class Fatal extends Error {}

function sendChunk(url: string, blob: Blob, offset: number, onProgress: (loaded: number) => void, rt: Runtime) {
  return new Promise<{ received: number }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    rt.xhr = xhr;
    xhr.open("PATCH", url);
    xhr.setRequestHeader("Upload-Offset", String(offset));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let j: { received?: number; error?: string } = {};
      try { j = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve({ received: j.received ?? offset + blob.size });
      if (xhr.status === 409 && typeof j.received === "number") return resolve({ received: j.received });
      if (xhr.status === 401) return reject(new Fatal("Сессия истекла — войдите снова"));
      if (xhr.status >= 400 && xhr.status < 500) return reject(new Fatal(j.error ?? `Ошибка ${xhr.status}`));
      reject(new Error(j.error ?? `Ошибка сервера ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Нет соединения"));
    xhr.ontimeout = () => reject(new Error("Таймаут"));
    xhr.onabort = () => reject(new Error("aborted"));
    xhr.send(blob);
  });
}

export function UploadManager({ onVideoReady, onRemoved, multiple = true }: { onVideoReady?: (videoId: string, file: File) => void; onRemoved?: (videoId: string) => void; multiple?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const runtimes = useRef(new Map<string, Runtime>());
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  const inputRef = useRef<HTMLInputElement>(null);
  const [online, setOnline] = useState(true);

  const patch = useCallback((key: string, p: Partial<Item>) => setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...p } : i))), []);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  const run = useCallback(async (key: string) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item) return;
    const rt = runtimes.current.get(key) ?? {};
    runtimes.current.set(key, rt);
    rt.paused = false;
    patch(key, { status: "uploading", error: undefined, note: undefined });
    const { file } = item;
    let uploadId = item.uploadId;
    try {
      // resume a previous session for the same file (survives page reloads)
      if (!uploadId) {
        const saved = localStorage.getItem(fingerprint(file));
        if (saved) {
          try {
            const s = await api<{ received: number; size: number; status: string; videoId?: string }>(`/api/uploads/${saved}`);
            if (s.status === "uploading" && s.size === file.size) uploadId = saved;
            else if (s.status === "complete" && s.videoId) {
              patch(key, { status: "done", sent: file.size, videoId: s.videoId, uploadId: saved });
              onVideoReady?.(s.videoId, file);
              return;
            }
          } catch { /* stale id */ }
          if (!uploadId) localStorage.removeItem(fingerprint(file));
        }
      }
      let chunkSize = 8 * 1024 * 1024;
      if (!uploadId) {
        const c = await api<{ id: string; chunkSize: number }>("/api/uploads", { method: "POST", json: { filename: file.name, size: file.size, mime: file.type } });
        uploadId = c.id;
        chunkSize = c.chunkSize;
        localStorage.setItem(fingerprint(file), uploadId);
      }
      patch(key, { uploadId });
      const url = `/api/uploads/${uploadId}`;
      let offset = (await api<{ received: number; chunkSize: number }>(url)).received;
      let retries = 0;
      let lastT = Date.now();
      let lastBytes = offset;
      patch(key, { sent: offset });
      while (offset < file.size) {
        if (rt.paused || rt.removed) throw new Error("aborted");
        if (!navigator.onLine) {
          patch(key, { note: "Нет соединения — загрузка продолжится автоматически" });
          await new Promise<void>((res) => window.addEventListener("online", () => res(), { once: true }));
          offset = (await api<{ received: number }>(url).catch(() => ({ received: offset }))).received;
        }
        const end = Math.min(file.size, offset + chunkSize);
        try {
          const r = await sendChunk(url, file.slice(offset, end), offset, (loaded) => {
            const sent = offset + loaded;
            const now = Date.now();
            if (now - lastT > 700) {
              patch(key, { sent, speed: ((sent - lastBytes) / (now - lastT)) * 1000, note: undefined });
              lastT = now;
              lastBytes = sent;
            }
          }, rt);
          offset = r.received;
          retries = 0;
          patch(key, { sent: offset });
        } catch (e) {
          if (rt.paused || rt.removed) throw new Error("aborted");
          if (e instanceof Fatal) throw e;
          retries++;
          const wait = Math.min(15000, 1000 * 2 ** Math.min(retries, 4));
          patch(key, { note: `Связь прервана, повтор через ${Math.round(wait / 1000)} с (попытка ${retries})…`, speed: 0 });
          await sleep(wait);
          try {
            offset = (await api<{ received: number }>(url)).received; // re-sync with the server
          } catch (e2) {
            if (e2 instanceof ApiError && e2.status === 404) throw new Fatal("Загрузка не найдена на сервере");
          }
        }
      }
      patch(key, { status: "finishing", note: "Проверка формата файла…", speed: 0 });
      const done = await api<{ videoId: string }>(`${url}/complete`, { method: "POST" });
      localStorage.removeItem(fingerprint(file));
      patch(key, { status: "done", videoId: done.videoId, sent: file.size, note: undefined });
      onVideoReady?.(done.videoId, file);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === "aborted") {
        if (!rt.removed) patch(key, { status: "paused", speed: 0, note: "Пауза — можно продолжить" });
        return;
      }
      if (e instanceof Fatal || e instanceof ApiError) localStorage.removeItem(fingerprint(file));
      patch(key, { status: "error", error: msg, speed: 0 });
    }
  }, [onVideoReady, patch]);

  // simple scheduler: at most 2 parallel uploads
  useEffect(() => {
    const active = items.filter((i) => i.status === "uploading" || i.status === "finishing").length;
    if (active >= 2) return;
    const next = items.find((i) => i.status === "queued");
    if (next) void run(next.key);
  }, [items, run]);

  function add(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => f.size > 0);
    const fresh: Item[] = list.map((file) => ({ key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, status: "queued", sent: 0, speed: 0 }));
    setItems((cur) => [...cur, ...(multiple ? fresh : fresh.slice(0, 1))]);
  }

  function pause(key: string) {
    const rt = runtimes.current.get(key);
    if (rt) { rt.paused = true; rt.xhr?.abort(); }
  }
  async function remove(item: Item) {
    const rt = runtimes.current.get(item.key);
    if (rt) { rt.removed = true; rt.paused = true; rt.xhr?.abort(); }
    localStorage.removeItem(fingerprint(item.file));
    try {
      if (item.status === "done" && item.videoId) {
        if (!confirm("Удалить видео с сервера вместе с проектами и клипами?")) { if (rt) rt.removed = false; return; }
        await api(`/api/videos/${item.videoId}`, { method: "DELETE" });
        onRemoved?.(item.videoId);
      } else if (item.uploadId) await api(`/api/uploads/${item.uploadId}`, { method: "DELETE" });
    } catch (e) {
      alert((e as Error).message);
      return;
    }
    setItems((cur) => cur.filter((i) => i.key !== item.key));
  }

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) add(e.dataTransfer.files); }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
        className={`group flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-10 text-center transition ${drag ? "border-accent bg-accent/10" : "border-white/15 bg-white/[0.02] hover:border-white/30 hover:bg-white/[0.04]"}`}
      >
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.04] text-xl text-accent transition group-hover:scale-105">↑</div>
        <p className="font-medium text-white">Перетащите видео сюда или нажмите для выбора</p>
        <p className="mt-1 text-sm text-zinc-500">MP4, MOV, MKV, WEBM, AVI и другие · любой размер · докачка после обрыва связи</p>
        <input ref={inputRef} type="file" multiple={multiple} accept={ACCEPT} className="hidden" onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
      </div>
      {!online && <p className="mt-2 text-xs text-amber-300">Нет соединения с интернетом. Загрузка продолжится автоматически после восстановления.</p>}

      {items.length > 0 && (
        <ul className="mt-4 space-y-2">
          {items.map((it) => {
            const pct = it.file.size ? (it.sent / it.file.size) * 100 : 0;
            const eta = it.speed > 0 ? Math.ceil((it.file.size - it.sent) / it.speed) : 0;
            return (
              <li key={it.key} className="rounded-xl border border-white/[0.07] bg-ink-850 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-zinc-100">{it.file.name}</p>
                    <p className="text-xs text-zinc-500">
                      {fmtBytes(it.sent)} / {fmtBytes(it.file.size)}
                      {it.status === "uploading" && it.speed > 0 && ` · ${fmtBytes(it.speed)}/с · осталось ${eta > 3600 ? `${Math.floor(eta / 3600)} ч ${Math.floor((eta % 3600) / 60)} мин` : eta > 60 ? `${Math.floor(eta / 60)} мин` : `${eta} с`}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {it.status === "uploading" && <button className="btn btn-sm" onClick={() => pause(it.key)}>Пауза</button>}
                    {(it.status === "paused" || it.status === "error") && <button className="btn btn-sm" onClick={() => void run(it.key)}>{it.status === "error" ? "Повторить" : "Продолжить"}</button>}
                    <button className="btn btn-sm btn-danger" onClick={() => void remove(it)}>Удалить</button>
                  </div>
                </div>
                {it.status !== "done" && <ProgressBar value={pct} className="mt-2.5" />}
                <p className={`mt-1.5 text-xs ${it.status === "error" ? "text-red-300" : it.status === "done" ? "text-emerald-300" : "text-zinc-500"}`}>
                  {it.status === "queued" && "В очереди на загрузку"}
                  {it.status === "uploading" && (it.note ?? `Загрузка ${pct.toFixed(0)}%`)}
                  {it.status === "paused" && (it.note ?? "Пауза")}
                  {it.status === "finishing" && it.note}
                  {it.status === "done" && "Загружено и проверено"}
                  {it.status === "error" && it.error}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
