import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, rateLimit, verifyPassword } from "@/lib/auth";
import { HttpError, handle, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) });

export const POST = handle(async (req) => {
  const body = schema.parse(await readJson(req));
  rateLimit(`login:${body.email}:${req.headers.get("x-forwarded-for") ?? "local"}`, 8);
  const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
  if (!user || !(await verifyPassword(body.password, user.passwordHash))) throw new HttpError(401, "Неверный email или пароль");
  await createSession(user.id, req);
  return Response.json({ ok: true });
});
