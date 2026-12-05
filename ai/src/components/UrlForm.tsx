"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/client";

export function UrlForm({ settingsPatch, onCreated }: { settingsPatch?: unknown; onCreated?: (projectId: string) => Promise<void> | void }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; suggestion?: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>("/api/projects", { method: "POST", json: { url, settings: settingsPatch, start: !onCreated } });
      if (onCreated) await onCreated(r.id);
      else router.push(`/projects/${r.id}/analysis`);
    } catch (err) {
      const e2 = err as ApiError;
      setError({ message: e2.message, suggestion: (e2.body?.suggestion as string | undefined) });
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label className="label" htmlFor="url">Вставьте ссылку на видео или стрим</label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id="url" className="input" placeholder="https://example.com/stream-record.mp4" value={url} onChange={(e) => setUrl(e.target.value)} required inputMode="url" />
        <button className="btn btn-primary shrink-0 sm:px-5" disabled={busy || !url.trim()}>{busy ? "Проверка…" : "Анализировать"}</button>
      </div>
      <p className="mt-2 text-xs text-zinc-500">Прямые http(s)-ссылки на файлы скачиваются на сервер. YouTube и Twitch не отдают видеофайлы через официальные API — для них потребуется загрузка файла.</p>
      {error && (
        <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] p-3 text-sm">
          <p className="text-amber-200">{error.message}</p>
          {error.suggestion && <p className="mt-1.5 text-xs text-zinc-400">{error.suggestion}</p>}
        </div>
      )}
    </form>
  );
}
