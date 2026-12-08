import { NextResponse } from "next/server";
import { startDiscover } from "@core/services";
import { handler, parseId, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/** "Find pages first": queue a discovery job (no captures). The job result lists the pages found. */
export const POST = handler(async (_req: Request, ctx: Ctx<{ id: string }>) => {
  const job = await startDiscover(parseId((await ctx.params).id));
  return NextResponse.json({ job }, { status: 202 });
});
