import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { requirePageUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  return <AppShell user={{ name: user.name, email: user.email }}>{children}</AppShell>;
}
