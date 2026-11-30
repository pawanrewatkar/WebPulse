import { NextResponse } from "next/server";
import { startBaselineUpdate } from "@core/services";
import { handler, parseId, readJson, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/** "Update selected pages": queue a new baseline version with only the chosen pages re-captured. */
export const POST = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const body = await readJson(req);
  const job = await startBaselineUpdate(id, { urls: body.urls, removeUrls: body.removeUrls, note: body.note });
  return NextResponse.json({ job }, { status: 202 });
});
