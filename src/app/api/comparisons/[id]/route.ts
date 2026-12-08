import { NextResponse } from "next/server";
import { deleteComparison } from "@core/services";
import { handler, parseId, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

export const DELETE = handler(async (_req: Request, ctx: Ctx<{ id: string }>) => {
  await deleteComparison(parseId((await ctx.params).id));
  return NextResponse.json({ ok: true });
});
