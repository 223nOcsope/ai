import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { generatedClips, projects, sourceVideos } from "@/db/schema";
import { LiveJobs } from "@/components/LiveJobs";
import { ProjectList } from "@/components/ProjectList";
import { UrlForm } from "@/components/UrlForm";
import { PageHeader, Stat } from "@/components/ui";
import { DashboardUpload } from "@/components/DashboardUpload";
import { requirePageUser } from "@/lib/auth";
import { integrationStatus } from "@/lib/env";

export default async function Dashboard() {
  const user = await requirePageUser();
  const [[videos], [processed], [clips], [active]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(sourceVideos).where(eq(sourceVideos.userId, user.id)),
    db.select({ n: sql<number>`count(distinct ${projects.sourceVideoId})::int` }).from(projects).where(and(eq(projects.userId, user.id), eq(projects.status, "completed"))),
    db.select({ n: sql<number>`count(*)::int` }).from(generatedClips).where(and(eq(generatedClips.userId, user.id), eq(generatedClips.status, "ready"))),
    db.select({ n: sql<number>`count(*)::int` }).from(projects).where(and(eq(projects.userId, user.id), sql`${projects.status} in ('queued','processing')`)),
  ]);
  const integ = integrationStatus().filter((i) => ["stt", "llm"].includes(i.id));

  return (
    <>
      <PageHeader
        title={`Привет, ${user.name.split(" ")[0]}`}
        subtitle="Загрузите запись стрима или длинное видео — AI проанализирует звук, речь, изображение и чат, найдёт лучшие моменты и соберёт из них клипы 10–25 секунд."
        actions={<Link href="/new" className="btn btn-primary">＋ Новый проект</Link>}
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Видео в библиотеке" value={videos.n} />
        <Stat label="Обработано видео" value={processed.n} />
        <Stat label="Создано клипов" value={clips.n} />
        <Stat label="Задач в работе" value={active.n} />
      </div>

      <div className="mb-8 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="card p-5">
          <h2 className="mb-4 text-sm font-semibold text-white">Загрузить видео</h2>
          <DashboardUpload />
          <div className="my-5 flex items-center gap-3 text-xs text-zinc-600"><span className="h-px flex-1 bg-white/[0.07]" />или<span className="h-px flex-1 bg-white/[0.07]" /></div>
          <UrlForm />
        </section>
        <div className="space-y-4">
          <section className="card p-5">
            <h2 className="mb-3 text-sm font-semibold text-white">Текущие задачи</h2>
            <LiveJobs />
          </section>
          <section className="card p-5">
            <h2 className="mb-3 text-sm font-semibold text-white">Статус AI-анализа</h2>
            <ul className="space-y-2.5 text-sm">
              <li className="flex items-center justify-between"><span className="text-zinc-300">Звук, смех, VAD, движение</span><span className="chip border-emerald-500/20 text-emerald-300">доступно</span></li>
              {integ.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3">
                  <span className="text-zinc-300">{i.id === "stt" ? "Распознавание речи" : "LLM-оценка моментов"}</span>
                  <span className={`chip ${i.ok ? "border-emerald-500/20 text-emerald-300" : "border-amber-500/20 text-amber-300"}`}>{i.ok ? "подключено" : "нужен API-ключ"}</span>
                </li>
              ))}
              <li className="flex items-center justify-between"><span className="text-zinc-300">Анализ чата</span><span className="chip">по файлу чата</span></li>
            </ul>
            <Link href="/settings" className="mt-3 inline-block text-xs text-accent hover:underline">Настройка интеграций →</Link>
          </section>
        </div>
      </div>

      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">Последние проекты</h2>
        <Link href="/clips" className="text-sm text-zinc-400 hover:text-white">Все клипы →</Link>
      </div>
      <ProjectList limit={6} />
    </>
  );
}
