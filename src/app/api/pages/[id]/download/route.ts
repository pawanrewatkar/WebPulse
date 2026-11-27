import { exportPageScreenshot } from "@core/export/screenshots";
import { ServiceError } from "@core/services";
import { handler, parseId, type Ctx } from "@/lib/api";
import { contentDisposition } from "@/lib/download";

export const dynamic = "force-dynamic";

/** "Download this page": the screenshot with a proof band (URL, device, capture time). */
export const GET = handler(async (_req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  let out;
  try {
    out = await exportPageScreenshot(id);
  } catch (e) {
    throw new ServiceError((e as Error).message, 404);
  }
  return new Response(new Uint8Array(out.png), {
    headers: { "Content-Type": "image/png", "Content-Disposition": contentDisposition(out.fileName), "Cache-Control": "no-store" },
  });
});
