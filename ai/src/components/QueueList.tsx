"use client";
import Link from "next/link";
import { useState } from "react";
import { api, usePoll } from "@/lib/client";
import { fmtDate } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { JobDto } from "./LiveJobs";
import { Empty, ProgressBar, StatusBadge } from "./ui";

export function QueueList() {
  const { data, loading, reload } = usePoll<{ jobs: JobDto[] }>("/api/jobs", (d) => (d?.jobs.some((j) => j.status === "running" || j.status === "queued") ? 2000 : 6000));
  const [busy, setBusy] = useState<string | null>(null);

  async function act(id: string, action: "cancel" | "retry") {
    setBusy(id);
    try {
      await api(`/api/jobs/${id}`, { method: "POST", json: { action } });
      await reload();
    } catch (e) {
      alert((e as Error).message);
    }
    setBusy(null);
  }

  if (loading && !data) return <div className="card h-40 animate-pulse" />;
  const jobs = data?.jobs ?? [];
  if (!jobs.length) return <Empty title="Очередь пуста" hint="Здесь появятся задачи анализа и рендеринга." />;
  return (
    <div className="space-y-3">
      {jobs.map((j) => {
        const active = j.status === "running" || j.status === "queued";
        return (
          <div key={j.id} className="card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="chip">{j.type === "analyze" ? "Анализ" : "Рендеринг"}</span>
                  <StatusBadge status={j.status} />
                </div>
                <Link href={j.type === "analyze" ? `/projects/${j.projectId}/analysis` : `/clips/${j.clipId}`} className="mt-2 block truncate font-medium text-white hover:underline">
                  {j.type === "analyze" ? j.projectTitle ?? "Проект" : j.clipTitle ?? "Клип"}
                </Link>
                <p className="mt-0.5 text-xs text-zinc-500">Создана {fmtDate(j.createdAt)} · попытка {Math.max(1, j.attempts)} из {j.maxAttempts}</p>
              </div>
              <div className="flex gap-2">
                {active && <button className="btn btn-sm btn-danger" disabled={busy === j.id} onClick={() => void act(j.id, "cancel")}>Отменить</button>}
                {(j.status === "failed" || j.status === "canceled") && <button className="btn btn-sm" disabled={busy === j.id} onClick={() => void act(j.id, "retry")}>Повторить</button>}
              </div>
            </div>
            {active && (
              <div className="mt-3">
                <ProgressBar value={j.progress} />
                <p className="mt-1.5 text-xs text-zinc-400">{j.stage ? t(`stage.${j.stage}`) : "Ожидание"} · {Math.round(j.progress)}%{j.error ? ` · ${j.error}` : ""}</p>
              </div>
            )}
            {j.status === "failed" && j.error && <p className="mt-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{j.error}</p>}
          </div>
        );
      })}
    </div>
  );
}
