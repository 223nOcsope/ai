import { PageHeader } from "@/components/ui";
import { SettingsForm } from "@/components/SettingsForm";
import { requirePageUser } from "@/lib/auth";
import { getUserSettings } from "@/lib/data";
import { integrationStatus } from "@/lib/env";

export default async function SettingsPage() {
  const user = await requirePageUser();
  return (
    <>
      <PageHeader title="Настройки" subtitle="Параметры поиска моментов, формат клипов, субтитры и состояние интеграций." />
      <SettingsForm initial={await getUserSettings(user.id)} integrations={integrationStatus()} />
    </>
  );
}
