"use client";
import Link from "next/link";
import { usePoll } from "@/lib/client";
import { t } from "@/lib/i18n";
import { ProgressBar, StatusBadge } from "./ui";

export interface JobDto {
  id: string; type: string; status: string; stage: string | null; progress: number; stages: Record<string, { status: string; progress: number; note?: string }>;
  error: string | null; attempts: number; maxAttempts: number; createdAt: string; startedAt: string | null; finishedAt: string | null; runAfter: string;
  projectId: string | null; projectTitle: string | null; clipId: string | null; clipTitle: string | null;
}

export function LiveJobs() {
  const { data } = usePoll<{ jobs: JobDto[] }>("/api/jobs", (d) => (d?.jobs.some((j) => j.status === "running" || j.status === "queued") ? 2500 : 8000));
  const active = (data?.jobs ?? []).filter((j) => j.status === "running" || j.status === "queued");
  if (!active.length) {
    return <p className="text-sm text-zinc-500">Сейчас нет активных задач. Воркер свободен и ждёт новые видео.</p>;
  }
  return (
    <ul className="space-y-3">
      {active.map((j) => (
        <li key={j.id}>
          <Link href={j.type === "analyze" ? `/projects/${j.projectId}/analysis` : `/clips/${j.clipId}`} className="block rounded-xl border border-white/[0.07] bg-ink-850 p-3 transition hover:border-white/20">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-medium text-zinc-100">{j.type === "analyze" ? j.projectTitle : `Рендеринг: ${j.clipTitle}`}</p>
              <StatusBadge status={j.status} />
            </div>
            <ProgressBar value={j.progress} className="mt-2.5" />
            <p className="mt-1.5 text-xs text-zinc-500">{j.stage ? t(`stage.${j.stage}`) : j.status === "queued" ? "Ожидает свободного воркера" : "Запуск…"} · {Math.round(j.progress)}%</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
