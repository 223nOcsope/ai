import { notFound } from "next/navigation";
import { ClipEditor } from "@/components/ClipEditor";
import { requirePageUser } from "@/lib/auth";
import { getClipOwned } from "@/lib/data";

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const clip = await getClipOwned(user.id, id).catch(() => null);
  if (!clip) notFound();
  return <ClipEditor clipId={id} />;
}
