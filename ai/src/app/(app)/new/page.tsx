import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { sourceVideos } from "@/db/schema";
import { NewProjectForm } from "@/components/NewProjectForm";
import { PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/auth";
import { getUserSettings } from "@/lib/data";
import { isUuid } from "@/lib/http";

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ video?: string }> }) {
  const user = await requirePageUser();
  const { video } = await searchParams;
  const settings = await getUserSettings(user.id);
  let pre: { id: string; name: string } | null = null;
  if (video && isUuid(video)) {
    const [v] = await db.select().from(sourceVideos).where(and(eq(sourceVideos.id, video), eq(sourceVideos.userId, user.id))).limit(1);
    if (v) pre = { id: v.id, name: v.title };
  }
  return (
    <>
      <PageHeader title="Новый проект" subtitle="Добавьте видео, выберите режим поиска и запустите анализ. Обработка идёт на сервере — страницу можно закрыть." />
      <NewProjectForm initial={settings} preselected={pre} />
    </>
  );
}
