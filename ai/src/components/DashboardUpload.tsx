"use client";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { api } from "@/lib/client";
import { UploadManager } from "./UploadManager";

/** Dashboard quick-start: every finished upload immediately becomes a project with the user's default settings. */
export function DashboardUpload() {
  const router = useRouter();
  const [started, setStarted] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<string | null>(null);

  const onReady = useCallback(async (videoId: string, file: File) => {
    try {
      const r = await api<{ id: string }>("/api/projects", { method: "POST", json: { videoId, title: file.name.replace(/\.[^.]+$/, ""), start: true } });
      first.current ??= r.id;
      setStarted((s) => [...s, r.id]);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [router]);

  return (
    <div>
      <UploadManager onVideoReady={onReady} />
      <p className="mt-2 text-xs text-zinc-500">После загрузки анализ запускается автоматически с вашими настройками по умолчанию (<a href="/settings" className="text-accent hover:underline">изменить</a>). Нужны другие параметры или файл чата? Используйте <a href="/new" className="text-accent hover:underline">«Новый проект»</a>.</p>
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
      {started.length > 0 && (
        <p className="mt-3 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
          Запущено проектов: {started.length}.{" "}
          <a className="underline" href={started.length === 1 ? `/projects/${started[0]}/analysis` : "/queue"}>Следить за прогрессом →</a>
        </p>
      )}
    </div>
  );
}
