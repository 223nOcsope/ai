import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sourceVideos } from "@/db/schema";
import { ClipGallery } from "@/components/ClipGallery";
import { SourcesPanel, type SourcesMap } from "@/components/SourcesPanel";
import { StatusBadge } from "@/components/ui";
import { requirePageUser } from "@/lib/auth";
import { getProjectOwned } from "@/lib/data";
import { fmtDate, fmtTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { Settings } from "@/lib/settings";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const project = await getProjectOwned(user.id, id).catch(() => null);
  if (!project) notFound();
  const [video] = await db.select().from(sourceVideos).where(eq(sourceVideos.id, project.sourceVideoId)).limit(1);
  const s = project.settings as Settings;
  const active = project.status === "processing" || project.status === "queued";

  return (
    <>
      <Link href="/" className="mb-4 inline-block text-sm text-zinc-500 hover:text-white">← Дашборд</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h1 className="truncate text-2xl font-semibold tracking-tight text-white">{project.title}</h1>
            <StatusBadge status={project.status} />
          </div>
          <p className="mt-1 text-sm text-zinc-500">
            {fmtTime(video?.durationSec)} · {video?.width}×{video?.height} · создан {fmtDate(project.createdAt)} · режим: {t(`mode.${s.mode}`)} · чувствительность: {t(`sens.${s.sensitivity}`).split(" —")[0].toLowerCase()} · найдено моментов: {project.momentsCount}
          </p>
        </div>
        <Link href={`/projects/${id}/analysis`} className="btn">{active ? "Прогресс анализа →" : "Журнал анализа"}</Link>
      </div>

      {active && (
        <div className="mb-6 rounded-xl border border-sky-500/20 bg-sky-500/[0.07] p-4 text-sm text-sky-200">
          Анализ ещё идёт. <Link className="underline" href={`/projects/${id}/analysis`}>Смотреть прогресс</Link>
        </div>
      )}
      {project.status === "failed" && (
        <div className="mb-6 rounded-xl border border-red-500/25 bg-red-500/[0.08] p-4 text-sm text-red-200">
          {project.error ?? "Обработка завершилась ошибкой"} <Link className="underline" href={`/projects/${id}/analysis`}>Подробнее и повтор</Link>
        </div>
      )}

      <ClipGallery projectId={id} />
      <div className="mt-8"><SourcesPanel sources={project.sources as SourcesMap} /></div>
    </>
  );
}
