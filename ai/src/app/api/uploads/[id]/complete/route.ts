import { requireApiUser } from "@/lib/auth";
import { assertUuid, handle } from "@/lib/http";
import { completeUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = handle<{ id: string }>(async (_req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const res = await completeUpload(user.id, assertUuid(id));
  return Response.json(res);
});
