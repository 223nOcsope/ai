"use client";
import Link from "next/link";
import { useState } from "react";
import { api, usePoll } from "@/lib/client";
import { fmtBytes, fmtDate, fmtTime } from "@/lib/format";
import { Empty } from "./ui";

interface V {
  id: string; title: string; origin: string; originUrl: string | null; platform: string | null; sizeBytes: number | null; durationSec: number | null;
  width: number | null; height: number | null; status: string; createdAt: string; hasThumb: boolean; projectsCount: number;
}

export function VideosList() {
  const { data, loading, reload } = usePoll<{ videos: V[] }>("/api/videos", 0);
  const [error, setError] = useState<string | null>(null);

  async function del(v: V) {
    if (!confirm(`Удалить «${v.title}»? Будут удалены файл, проекты и клипы этого видео.`)) return;
    try {
      await api(`/api/videos/${v.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (loading && !data) return <div className="card h-40 animate-pulse" />;
  const list = data?.videos ?? [];
  if (!list.length) return <Empty title="Видео ещё нет" hint="Загруженные файлы и видео по ссылкам появятся здесь." action={<Link href="/new" className="btn btn-primary">Добавить видео</Link>} />;
  return (
    <>
      {error && <p className="mb-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>}
      <div className="card divide-y divide-white/[0.06] overflow-hidden">
        {list.map((v) => (
          <div key={v.id} className="flex flex-wrap items-center gap-4 p-3 sm:flex-nowrap">
            <div className="h-16 w-28 shrink-0 overflow-hidden rounded-lg bg-ink-800">
              {v.hasThumb && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/videos/${v.id}/thumb`} alt="" className="h-full w-full object-cover" loading="lazy" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-zinc-100">{v.title}</p>
              <p className="mt-0.5 text-xs text-zinc-500">
                {v.status === "pending_fetch" ? "ожидает загрузки по ссылке" : `${fmtTime(v.durationSec)} · ${v.width}×${v.height} · ${fmtBytes(v.sizeBytes)}`} · {fmtDate(v.createdAt)}
              </p>
              <p className="mt-0.5 truncate text-xs text-zinc-600">{v.origin === "url" ? `Ссылка: ${v.originUrl}` : "Загрузка с устройства"} · проектов: {v.projectsCount}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Link className="btn btn-sm btn-primary" href={`/new?video=${v.id}`}>Анализировать</Link>
              <button className="btn btn-sm btn-danger" onClick={() => void del(v)}>Удалить</button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
