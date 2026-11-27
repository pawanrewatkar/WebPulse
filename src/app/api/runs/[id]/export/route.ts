import { Readable } from "node:stream";
import { exportRunZip } from "@core/export/screenshots";
import { ServiceError } from "@core/services";
import { handler, parseId, type Ctx } from "@/lib/api";
import { contentDisposition } from "@/lib/download";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** "Download all pages (ZIP)": one folder per page with screenshots + URL info, plus an index. Streamed. */
export const GET = handler(async (_req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  let out;
  try {
    out = await exportRunZip(id);
  } catch (e) {
    throw new ServiceError((e as Error).message, 404);
  }
  return new Response(Readable.toWeb(out.stream) as ReadableStream, {
    headers: { "Content-Type": "application/zip", "Content-Disposition": contentDisposition(out.fileName), "Cache-Control": "no-store" },
  });
});
