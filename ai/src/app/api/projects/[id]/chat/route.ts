import { eq } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, projects } from "@/db/schema";
import { requireApiUser } from "@/lib/auth";
import { parseChat } from "@/lib/analysis/chat";
import { getProjectOwned } from "@/lib/data";
import { HttpError, handle } from "@/lib/http";

export const dynamic = "force-dynamic";
const MAX_CHAT_BYTES = 200 * 1024 * 1024;

// Body = raw chat file (JSON / CSV / TXT). Filename in ?name=
export const POST = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const project = await getProjectOwned(user.id, id);
  if (project.status === "processing") throw new HttpError(409, "Нельзя менять чат во время обработки");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_CHAT_BYTES) throw new HttpError(413, "Файл чата слишком большой (максимум 200 МБ)");
  const name = req.nextUrl.searchParams.get("name") ?? "chat.json";
  const text = await req.text();
  let msgs;
  try {
    msgs = parseChat(text, name);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (!msgs.length) throw new HttpError(400, "В файле не найдено сообщений чата. Поддерживаются JSON (Twitch/chat-downloader), CSV (время,автор,текст) и строки вида «[1:23:45] ник: сообщение».");
  await db.delete(chatMessages).where(eq(chatMessages.projectId, id));
  for (let i = 0; i < msgs.length; i += 2000) {
    await db.insert(chatMessages).values(msgs.slice(i, i + 2000).map((m) => ({ projectId: id, tSec: m.t, userName: m.user, text: m.text })));
  }
  await db.update(projects).set({ chatSource: name, chatMessagesCount: msgs.length, updatedAt: new Date() }).where(eq(projects.id, id));
  return Response.json({ messages: msgs.length });
});

export const DELETE = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  await getProjectOwned(user.id, id);
  await db.delete(chatMessages).where(eq(chatMessages.projectId, id));
  await db.update(projects).set({ chatSource: null, chatMessagesCount: 0 }).where(eq(projects.id, id));
  return Response.json({ ok: true });
});
