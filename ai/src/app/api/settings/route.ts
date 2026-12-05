import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userSettings } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { getUserSettings } from "@/lib/data";
import { integrationStatus } from "@/lib/env";
import { handle, readJson } from "@/lib/http";
import { mergeSettings, settingsPatchSchema } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const user = await requireApiUser();
  return Response.json({ settings: await getUserSettings(user.id), integrations: integrationStatus() });
});

export const PUT = handle(async (req) => {
  const user = await requireApiUser();
  const patch = settingsPatchSchema.parse(await readJson(req));
  const current = await getUserSettings(user.id);
  const next = mergeSettings(current, patch);
  if (!(next.tiers.excellent >= next.tiers.strong && next.tiers.strong >= next.tiers.good && next.tiers.good >= next.tiers.potential)) {
    return Response.json({ error: "Пороги оценок должны убывать: исключительный ≥ очень сильный ≥ хороший ≥ потенциальный" }, { status: 400 });
  }
  await db
    .insert(userSettings)
    .values({ userId: user.id, data: next })
    .onConflictDoUpdate({ target: userSettings.userId, set: { data: next, updatedAt: new Date() } });
  return Response.json({ settings: next });
});
