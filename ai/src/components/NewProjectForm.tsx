"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { api, ApiError } from "@/lib/client";
import type { Settings } from "@/lib/settings";
import { SettingsFields } from "./SettingsFields";
import { UploadManager } from "./UploadManager";
import { UrlForm } from "./UrlForm";

interface Ready { id: string; name: string }

export function NewProjectForm({ initial, preselected }: { initial: Settings; preselected?: Ready | null }) {
  const router = useRouter();
  const [tab, setTab] = useState<"upload" | "url">("upload");
  const [settings, setSettings] = useState<Settings>(initial);
  const [ready, setReady] = useState<Ready[]>(preselected ? [preselected] : []);
  const [chat, setChat] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onReady = useCallback((id: string, f: File) => setReady((r) => (r.some((x) => x.id === id) ? r : [...r, { id, name: f.name.replace(/\.[^.]+$/, "") }])), []);
  const onRemoved = useCallback((id: string) => setReady((r) => r.filter((x) => x.id !== id)), []);

  async function finish(projectId: string) {
    if (chat) {
      await api(`/api/projects/${projectId}/chat?name=${encodeURIComponent(chat.name)}`, { method: "POST", body: await chat.text(), headers: { "Content-Type": "text/plain" } });
    }
    await api(`/api/projects/${projectId}`, { method: "POST" });
  }

  async function startUploads() {
    setBusy(true);
    setError(null);
    try {
      const ids: string[] = [];
      for (const v of ready) {
        const r = await api<{ id: string }>("/api/projects", { method: "POST", json: { videoId: v.id, title: v.name, settings, start: false } });
        await finish(r.id);
        ids.push(r.id);
      }
      router.push(ids.length === 1 ? `/projects/${ids[0]}/analysis` : "/queue");
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="card p-5">
        <div className="mb-4 inline-flex rounded-xl border border-white/10 bg-ink-850 p-1">
          {([["upload", "Загрузить файл"], ["url", "Ссылка на видео"]] as const).map(([k, n]) => (
            <button key={k} onClick={() => setTab(k)} className={`rounded-lg px-4 py-1.5 text-sm transition ${tab === k ? "bg-white/10 text-white" : "text-zinc-400 hover:text-zinc-200"}`}>{n}</button>
          ))}
        </div>
        {tab === "upload" ? (
          <>
            <UploadManager onVideoReady={onReady} onRemoved={onRemoved} />
            {ready.length > 0 && (
              <div className="mt-4 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-3">
                <p className="text-sm text-emerald-200">Готово к анализу: {ready.map((r) => r.name).join(", ")}</p>
              </div>
            )}
          </>
        ) : (
          <p className="mb-3 text-sm text-zinc-400">Ссылка проверяется на безопасность (защита от SSRF), затем сервер сам скачивает файл. Параметры ниже применяются автоматически.</p>
        )}
      </section>

      <section className="card p-5">
        <h2 className="mb-4 text-sm font-semibold text-white">Параметры AI-анализа</h2>
        <SettingsFields value={settings} onChange={setSettings} />
      </section>

      <section className="card p-5">
        <h2 className="mb-1 text-sm font-semibold text-white">Чат стрима <span className="font-normal text-zinc-500">(необязательно)</span></h2>
        <p className="mb-3 text-xs text-zinc-500">Платформы не отдают повтор чата через официальные API, поэтому приложите файл экспорта: JSON (TwitchDownloader, chat-downloader), CSV «время,автор,текст» или строки «[1:23:45] ник: сообщение». Без чата анализ идёт по звуку, речи и изображению.</p>
        <input type="file" accept=".json,.csv,.txt,.log" onChange={(e) => setChat(e.target.files?.[0] ?? null)} className="block w-full text-sm text-zinc-400 file:mr-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-2 file:text-sm file:text-zinc-100 hover:file:bg-white/15" />
        {chat && <p className="mt-2 text-xs text-zinc-400">Выбран файл: {chat.name}{tab === "upload" && ready.length > 1 ? " (будет применён ко всем выбранным видео)" : ""}</p>}
      </section>

      {tab === "upload" ? (
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary px-6 py-3" disabled={busy || ready.length === 0} onClick={() => void startUploads()}>
            {busy ? "Запуск…" : `Запустить AI-анализ${ready.length > 1 ? ` (${ready.length})` : ""}`}
          </button>
          {ready.length === 0 && <span className="text-sm text-zinc-500">Сначала загрузите хотя бы одно видео</span>}
        </div>
      ) : (
        <section className="card p-5">
          <UrlForm settingsPatch={settings} onCreated={async (id) => { await finish(id); router.push(`/projects/${id}/analysis`); }} />
        </section>
      )}
      {error && <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
    </div>
  );
}
