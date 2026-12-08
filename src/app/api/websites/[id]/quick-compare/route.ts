import { NextResponse } from "next/server";
import { startQuickCompare } from "@core/services";
import { handler, parseId, readJson, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/** "Quick check (source code)". Body: { baselineRunId? }. The job result lists changed pages. */
export const POST = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const body = await readJson(req).catch(() => ({}));
  const job = await startQuickCompare(id, body.baselineRunId ? Number(body.baselineRunId) : undefined);
  return NextResponse.json({ job }, { status: 202 });
});
