import { ClipGallery } from "@/components/ClipGallery";
import { PageHeader } from "@/components/ui";

export default function ClipsPage() {
  return (
    <>
      <PageHeader title="Мои клипы" subtitle="Все готовые клипы из всех проектов. Сортируйте по качеству, юмору, эмоциям и активности чата." />
      <ClipGallery />
    </>
  );
}
