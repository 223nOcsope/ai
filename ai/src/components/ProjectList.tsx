"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/client";
import { usePoll } from "@/lib/client";
import { fmtDate, fmtTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { Empty, ProgressBar, StatusBadge } from "./ui";

interface P {
  id: string; title: string; status: string; error: string | null; momentsCount: number; clipsCount: number; createdAt: string;
  videoId: string; durationSec: number | null; hasThumb: boolean; progress: number | null; stage: string | null;
}

export function ProjectList({ limit }: { limit?: number }) {
  const { data, loading, reload } = usePoll<{ projects: P[] }>("/api/projects", (d) =>
    d?.projects.some((p) => p.status === "processing" || p.status === "queued") ? 2500 : 0,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const list = (data?.projects ?? []).slice(0, limit);

  async function del(p: P) {
    if (!confirm(`Удалить проект «${p.title}» вместе с клипами? Исходное видео останется в «Моих видео».`)) return;
    setBusy(p.id);
    try {
      await api(`/api/projects/${p.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      alert((e as Error).message);
    }
    setBusy(null);
  }

  if (loading && !data) return <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="card h-64 animate-pulse" />)}</div>;
  if (!list.length) return <Empty title="Проектов пока нет" hint="Загрузите видео или вставьте ссылку — AI найдёт лучшие моменты и нарежет клипы." action={<Link href="/new" className="btn btn-primary">Создать проект</Link>} />;

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((p) => {
        const active = p.status === "processing" || p.status === "queued";
        const href = active || p.status === "failed" || p.status === "draft" ? `/projects/${p.id}/analysis` : `/projects/${p.id}`;
        return (
          <div key={p.id} className="card group overflow-hidden transition hover:border-white/20">
            <Link href={href} className="block">
              <div className="relative aspect-video bg-ink-800">
                {p.hasThumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/videos/${p.videoId}/thumb`} alt="" className="h-full w-full object-cover opacity-90 transition group-hover:scale-[1.02]" loading="lazy" />
                ) : (
                  <div className="flex h-full items-center justify-center text-3xl text-zinc-700">▶</div>
                )}
                <div className="absolute right-2 top-2"><StatusBadge status={p.status} /></div>
                {p.durationSec != null && <span className="absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] tabular-nums text-white">{fmtTime(p.durationSec)}</span>}
              </div>
              <div className="p-4 pb-3">
                <h3 className="truncate font-medium text-white">{p.title}</h3>
                <p className="mt-0.5 text-xs text-zinc-500">{fmtDate(p.createdAt)}</p>
                {active ? (
                  <div className="mt-3">
                    <ProgressBar value={p.progress ?? 0} />
                    <p className="mt-1.5 text-xs text-zinc-400">{p.stage ? t(`stage.${p.stage}`) : "Ожидание воркера"} · {Math.round(p.progress ?? 0)}%</p>
                  </div>
                ) : p.status === "failed" ? (
                  <p className="mt-3 line-clamp-2 text-xs text-red-300">{p.error ?? "Ошибка обработки"}</p>
                ) : (
                  <div className="mt-3 flex gap-4 text-xs text-zinc-400">
                    <span><b className="text-zinc-100">{p.momentsCount}</b> моментов</span>
                    <span><b className="text-zinc-100">{p.clipsCount}</b> клипов</span>
                  </div>
                )}
              </div>
            </Link>
            <div className="flex justify-end border-t border-white/[0.05] px-3 py-2">
              <button className="text-xs text-zinc-500 hover:text-red-300 disabled:opacity-40" disabled={busy === p.id} onClick={() => void del(p)}>Удалить</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
