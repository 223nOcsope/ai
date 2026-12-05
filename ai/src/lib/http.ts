import { NextRequest } from "next/server";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

type Ctx<P> = { params: Promise<P> };

export function handle<P = Record<string, never>>(fn: (req: NextRequest, ctx: Ctx<P>) => Promise<Response>) {
  return async (req: NextRequest, ctx: Ctx<P>): Promise<Response> => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      if (e instanceof HttpError) {
        return Response.json({ error: e.message, ...(e.extra ?? {}) }, { status: e.status });
      }
      if (e instanceof ZodError) {
        return Response.json(
          { error: "Некорректные данные: " + e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") },
          { status: 400 },
        );
      }
      console.error(`[api] ${req.method} ${req.nextUrl.pathname}`, e);
      return Response.json({ error: "Внутренняя ошибка сервера" }, { status: 500 });
    }
  };
}

export async function readJson<T = unknown>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "Ожидается JSON в теле запроса");
  }
}

export function isUuid(v: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export function assertUuid(v: string) {
  if (!isUuid(v)) throw new HttpError(404, "Не найдено");
  return v;
}
