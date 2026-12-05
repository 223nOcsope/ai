import { requireApiUser } from "@/lib/auth";
import { getVideoOwned } from "@/lib/data";
import { handle } from "@/lib/http";
import { serveFile } from "@/lib/serve";

export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (req, ctx) => {
  const user = await requireApiUser();
  const { id } = await ctx.params;
  const v = await getVideoOwned(user.id, id);
  return serveFile(req, v.thumbPath, { contentType: "image/jpeg", cache: "private, max-age=3600" });
});
