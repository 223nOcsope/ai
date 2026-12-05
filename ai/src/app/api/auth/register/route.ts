import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, hashPassword, rateLimit } from "@/lib/auth";
import { HttpError, handle, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8, "минимум 8 символов").max(200),
});

export const POST = handle(async (req) => {
  rateLimit("reg:" + (req.headers.get("x-forwarded-for") ?? "local"), 10);
  const body = schema.parse(await readJson(req));
  const [exists] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email)).limit(1);
  if (exists) throw new HttpError(409, "Пользователь с таким email уже существует");
  const [user] = await db.insert(users).values({ name: body.name, email: body.email, passwordHash: await hashPassword(body.password) }).returning();
  await createSession(user.id, req);
  return Response.json({ ok: true });
});
