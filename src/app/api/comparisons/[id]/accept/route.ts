import { NextResponse } from "next/server";
import { acceptIntoBaseline } from "@core/services";
import { handler, parseId, readJson, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * "Accept into baseline": new baseline version in which the chosen pages are replaced by this
 * comparison's captures. Body: { urlKeys: string[], note? } or { mode: "confirmed", note? }.
 */
export const POST = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const body = await readJson(req);
  const result = await acceptIntoBaseline(id, { urlKeys: body.urlKeys, mode: body.mode, note: body.note });
  return NextResponse.json(result, { status: 201 });
});
