"use client";
import Link from "next/link";
import { useState } from "react";
import { api, usePoll } from "@/lib/client";
import { fmtTime } from "@/lib/format";
import { CATEGORY_LABEL, tierOf, TIER_LABEL } from "@/lib/analysis/scoring";
import { Empty, ScoreBadge } from "./ui";

export interface ClipDto {
  id: string; projectId: string; projectTitle: string; title: string; description: string; reason: string; category: string; score: number;
  funny: number; emotional: number; chatActivity: number | null; startSec: number; endSec: number; status: string; error: string | null;
  currentVersionId: string | null; settings: { aspect?: string }; durationSec: number | null; versionsCount: number; renderingNew: boolean;
}

const SORTS = [
  ["best", "Лучшие"], ["funny", "Самые смешные"], ["emotional", "Самые эмоциональные"], ["chat", "По активности чата"], ["time", "По времени в видео"],
] as const;

function ratio(a?: string) {
  return a === "16:9" ? "aspect-video" : a === "1:1" ? "aspect-square" : "aspect-[9/16]";
}

export function ClipGallery({ projectId }: { projectId?: string }) {
  const [sort, setSort] = useState<string>("best");
  const { data, loading, reload } = usePoll<{ clips: ClipDto[]; tiers: { excellent: number; strong: number; good: number; potential: number } }>(
    `/api/clips?sort=${sort}${projectId ? `&projectId=${projectId}` : ""}`,
    (d) => (d?.clips.some((c) => c.status === "pending" || c.status === "rendering" || c.renderingNew) ? 2500 : 0),
  );
  const [playing, setPlaying] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const clips = data?.clips ?? [];

  async function rename(c: ClipDto) {
    const title = prompt("Название клипа", c.title)?.trim();
    if (!title || title === c.title) return;
    try { await api(`/api/clips/${c.id}`, { method: "PATCH", json: { title } }); await reload(); } catch (e) { setMsg((e as Error).message); }
  }
  async function regenerate(c: ClipDto) {
    if (!confirm("Перегенерировать клип с исходными AI-границами и настройками? Предыдущие версии сохранятся.")) return;
    try { await api(`/api/clips/${c.id}/render`, { method: "POST", json: { kind: "regenerate" } }); setMsg("Рендеринг новой версии запущен"); await reload(); } catch (e) { setMsg((e as Error).message); }
  }
  async function del(c: ClipDto) {
    if (!confirm(`Удалить клип «${c.title}»?`)) return;
    try { await api(`/api/clips/${c.id}`, { method: "DELETE" }); await reload(); } catch (e) { setMsg((e as Error).message); }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {SORTS.map(([k, n]) => (
            <button key={k} onClick={() => setSort(k)} className={`rounded-full border px-3 py-1.5 text-xs transition ${sort === k ? "border-accent/60 bg-accent/15 text-white" : "border-white/10 text-zinc-400 hover:text-zinc-100"}`}>{n}</button>
          ))}
        </div>
        {projectId && clips.some((c) => c.status === "ready") && (
          <a href={`/api/projects/${projectId}/zip`} className="btn btn-sm">⬇ Скачать все (ZIP)</a>
        )}
      </div>
      {msg && <p className="mb-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-sm text-zinc-300">{msg}</p>}

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="card h-96 animate-pulse" />)}</div>
      ) : !clips.length ? (
        <Empty title="Клипов пока нет" hint="Если анализ завершён, а клипов нет — AI не нашёл моментов выше порога. Попробуйте режим «Максимальный поиск» или снизьте минимальный AI Score." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {clips.map((c) => {
            const ready = c.status === "ready" && !!c.currentVersionId;
            const tier = data ? tierOf(c.score, data.tiers) : "good";
            return (
              <article key={c.id} className="card flex flex-col overflow-hidden">
                <div className={`relative w-full bg-black ${ratio(c.settings?.aspect)} max-h-[520px]`}>
                  {ready && playing === c.id ? (
                    <video src={`/api/clips/${c.id}/file?version=${c.currentVersionId}`} controls autoPlay playsInline className="h-full w-full bg-black object-contain" onEnded={() => setPlaying(null)} />
                  ) : ready ? (
                    <button onClick={() => setPlaying(c.id)} className="group absolute inset-0" aria-label="Воспроизвести">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/clips/${c.id}/file?thumb=1&version=${c.currentVersionId}`} alt="" className="h-full w-full object-cover" loading="lazy" />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/10 transition group-hover:bg-black/30">
                        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 pl-1 text-xl text-black shadow-xl transition group-hover:scale-110">▶</span>
                      </span>
                    </button>
                  ) : (
                    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 p-4 text-center">
                      {c.status === "failed" ? (
                        <><span className="text-red-300">Не удалось отрендерить</span><span className="line-clamp-3 text-xs text-zinc-500">{c.error}</span></>
                      ) : (
                        <><span className="h-6 w-6 animate-spin rounded-full border-2 border-white/20 border-t-accent" /><span className="text-sm text-zinc-400">Рендеринг клипа…</span></>
                      )}
                    </div>
                  )}
                  <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5"><ScoreBadge score={c.score} /></div>
                  {c.durationSec != null && ready && playing !== c.id && <span className="pointer-events-none absolute bottom-2.5 right-2.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] tabular-nums text-white">{Math.round(c.durationSec)} с</span>}
                  {c.renderingNew && ready && <span className="absolute right-2.5 top-2.5 chip bg-black/60">новая версия…</span>}
                </div>

                <div className="flex flex-1 flex-col p-4">
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="chip">{CATEGORY_LABEL[c.category] ?? c.category}</span>
                    <span className="chip">{TIER_LABEL[tier]}</span>
                    <span className="chip">{c.settings?.aspect ?? "9:16"}</span>
                  </div>
                  <h3 className="mt-2.5 font-medium leading-snug text-white">{c.title}</h3>
                  <p className="mt-1 line-clamp-3 text-sm text-zinc-400">{c.description}</p>
                  <dl className="mt-3 space-y-1 text-xs text-zinc-500">
                    <div className="flex justify-between"><dt>В исходном видео</dt><dd className="tabular-nums text-zinc-300">{fmtTime(c.startSec)} – {fmtTime(c.endSec)}</dd></div>
                    {c.chatActivity != null && (
                      <div className="flex items-center justify-between gap-3"><dt>Активность чата</dt><dd className="text-emerald-300">до {c.chatActivity.toFixed(0)} сообщ./с</dd></div>
                    )}
                    {c.versionsCount > 1 && <div className="flex justify-between"><dt>Версий</dt><dd className="text-zinc-300">{c.versionsCount}</dd></div>}
                  </dl>
                  <details className="mt-3 text-xs">
                    <summary className="cursor-pointer text-zinc-400 hover:text-zinc-200">Почему AI выбрал этот момент</summary>
                    <p className="mt-1.5 leading-relaxed text-zinc-500">{c.reason}</p>
                    {!projectId && <Link href={`/projects/${c.projectId}`} className="mt-1 inline-block text-accent hover:underline">Проект: {c.projectTitle}</Link>}
                  </details>
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
                    {ready && <a className="btn btn-sm btn-primary" href={`/api/clips/${c.id}/file?download=1&version=${c.currentVersionId}`}>⬇ Скачать</a>}
                    <Link className="btn btn-sm" href={`/clips/${c.id}`}>Редактор</Link>
                    <button className="btn btn-sm" onClick={() => void rename(c)}>Название</button>
                    <button className="btn btn-sm" onClick={() => void regenerate(c)}>↻</button>
                    <button className="btn btn-sm btn-danger" onClick={() => void del(c)}>✕</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
