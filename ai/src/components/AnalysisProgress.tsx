"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, usePoll } from "@/lib/client";
import { fmtTime } from "@/lib/format";
import { STAGES, t } from "@/lib/i18n";
import { ProgressBar, StatusBadge } from "./ui";
import { SourcesPanel, type SourcesMap } from "./SourcesPanel";

interface Resp {
  project: { id: string; title: string; status: string; error: string | null; sources: SourcesMap; chatMessagesCount: number; momentsCount: number; clipsCount: number };
  video: { title: string; durationSec: number | null; width: number | null; height: number | null } | null;
  job: { id: string; status: string; stage: string | null; progress: number; stages: Record<string, { status: string; progress: number; note?: string }>; error: string | null; attempts: number; maxAttempts: number } | null;
}

const ICON: Record<string, string> = { done: "✓", running: "●", failed: "✕", skipped: "–", pending: "" };

export function AnalysisProgress({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { data, error, reload } = usePoll<Resp>(`/api/projects/${projectId}`, (d) => (d && ["processing", "queued"].includes(d.project.status) ? 1500 : 0));
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const seenActive = useRef(false);

  const status = data?.project.status;
  useEffect(() => {
    if (status === "processing" || status === "queued") seenActive.current = true;
    if (status === "completed" && seenActive.current) {
      const id = setTimeout(() => router.replace(`/projects/${projectId}`), 1500);
      return () => clearTimeout(id);
    }
  }, [status, projectId, router]);

  async function start() {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/projects/${projectId}`, { method: "POST" });
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
    setBusy(false);
  }
  async function cancel() {
    if (!data?.job) return;
    setBusy(true);
    try {
      await api(`/api/jobs/${data.job.id}`, { method: "POST", json: { action: "cancel" } });
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
    setBusy(false);
  }

  if (error && !data) return <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>;
  if (!data) return <div className="card h-64 animate-pulse" />;
  const { project, job, video } = data;
  const active = project.status === "processing" || project.status === "queued";
  const progress = job?.progress ?? 0;

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="truncate text-xl font-semibold text-white">{project.title}</h1>
              <StatusBadge status={project.status} />
            </div>
            <p className="mt-1 text-sm text-zinc-500">
              {video?.durationSec ? `${fmtTime(video.durationSec)} · ${video.width}×${video.height}` : "Видео ещё не получено"}
              {project.chatMessagesCount > 0 && ` · чат: ${project.chatMessagesCount} сообщений`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {project.status === "draft" && <button className="btn btn-primary" disabled={busy} onClick={() => void start()}>Запустить анализ</button>}
            {active && <button className="btn btn-danger" disabled={busy} onClick={() => void cancel()}>Отменить обработку</button>}
            {(project.status === "failed" || project.status === "canceled") && <button className="btn btn-primary" disabled={busy} onClick={() => void start()}>Повторить анализ</button>}
            {project.status === "completed" && <Link href={`/projects/${projectId}`} className="btn btn-primary">Открыть клипы ({project.clipsCount}) →</Link>}
          </div>
        </div>
        {(active || project.status === "completed") && (
          <div className="mt-5">
            <div className="mb-1.5 flex justify-between text-xs text-zinc-400">
              <span>{active ? (job?.stage ? t(`stage.${job.stage}`) : job?.status === "queued" ? "Ожидание свободного воркера" : "Запуск") : "Завершено"}</span>
              <span className="tabular-nums">{Math.round(project.status === "completed" ? 100 : progress)}%</span>
            </div>
            <ProgressBar value={project.status === "completed" ? 100 : progress} />
            {active && <p className="mt-3 text-xs text-zinc-500">Обработка идёт на сервере. Можно закрыть страницу и вернуться позже — прогресс и результаты сохранятся.{job && job.attempts > 1 ? ` Попытка ${job.attempts} из ${job.maxAttempts}.` : ""}</p>}
            {job?.error && active && <p className="mt-2 text-xs text-amber-300">{job.error}</p>}
          </div>
        )}
        {project.status === "failed" && (
          <div className="mt-4 rounded-xl border border-red-500/25 bg-red-500/[0.08] p-4">
            <p className="text-sm font-medium text-red-200">Обработка завершилась ошибкой</p>
            <p className="mt-1 text-sm leading-relaxed text-red-200/80">{project.error ?? job?.error ?? "Неизвестная ошибка"}</p>
            <p className="mt-2 text-xs text-zinc-500">Если проблема временная (сеть, лимиты AI-провайдера) — нажмите «Повторить анализ». Уже распознанные фрагменты речи не обрабатываются повторно. Если источник недоступен, загрузите видео файлом.</p>
          </div>
        )}
        {project.status === "canceled" && <p className="mt-4 text-sm text-zinc-400">Обработка отменена, временные файлы удалены. Вы можете запустить анализ заново.</p>}
        {actionError && <p className="mt-3 text-sm text-red-300">{actionError}</p>}
      </div>

      <div className="card divide-y divide-white/[0.05]">
        {STAGES.map((k, i) => {
          const s = job?.stages?.[k] ?? { status: "pending", progress: 0 };
          return (
            <div key={k} className="flex items-start gap-4 px-5 py-3.5">
              <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                s.status === "done" ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                : s.status === "running" ? "border-accent/40 bg-accent/15 text-accent"
                : s.status === "failed" ? "border-red-500/30 bg-red-500/15 text-red-300"
                : s.status === "skipped" ? "border-white/10 bg-white/5 text-zinc-500"
                : "border-white/10 text-zinc-600"}`}>
                {s.status === "running" ? <span className="h-2 w-2 animate-pulse rounded-full bg-current" /> : ICON[s.status] || i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <p className={`text-sm ${s.status === "pending" ? "text-zinc-500" : "text-zinc-100"}`}>{t(`stage.${k}`)}</p>
                  <span className="text-xs tabular-nums text-zinc-500">{s.status === "running" ? `${Math.round(s.progress)}%` : s.status === "skipped" ? "пропущено" : s.status === "done" ? "готово" : ""}</span>
                </div>
                {s.status === "running" && <ProgressBar value={s.progress} className="mt-2" />}
                {s.note && s.status !== "pending" && <p className={`mt-1 text-xs leading-relaxed ${s.status === "failed" ? "text-red-300" : s.status === "skipped" ? "text-amber-300/80" : "text-zinc-500"}`}>{s.note}</p>}
              </div>
            </div>
          );
        })}
      </div>

      <SourcesPanel sources={project.sources} />
    </div>
  );
}
