import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { VideosList } from "@/components/VideosList";

export default function VideosPage() {
  return (
    <>
      <PageHeader title="Мои видео" subtitle="Исходные файлы хранятся отдельно от готовых клипов. Одно видео можно анализировать несколько раз с разными настройками." actions={<Link href="/new" className="btn btn-primary">＋ Добавить видео</Link>} />
      <VideosList />
    </>
  );
}
