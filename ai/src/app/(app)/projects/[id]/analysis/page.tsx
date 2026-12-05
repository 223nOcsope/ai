import Link from "next/link";
import { AnalysisProgress } from "@/components/AnalysisProgress";
import { requirePageUser } from "@/lib/auth";
import { getProjectOwned } from "@/lib/data";
import { notFound } from "next/navigation";

export default async function AnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const project = await getProjectOwned(user.id, id).catch(() => null);
  if (!project) notFound();
  return (
    <>
      <Link href="/" className="mb-4 inline-block text-sm text-zinc-500 hover:text-white">← Дашборд</Link>
      <AnalysisProgress projectId={id} />
    </>
  );
}
