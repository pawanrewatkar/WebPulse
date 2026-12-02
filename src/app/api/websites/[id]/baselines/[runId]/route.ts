import { NextResponse } from "next/server";
import { deleteBaselineVersion } from "@core/services";
import { handler, parseId, readJson, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Permanently delete a baseline version and the comparisons made against it
 * (deleting the active version makes the newest remaining usable version active).
 * Body: { confirmVersion: "v<version>" }.
 */
export const DELETE = handler(async (req: Request, ctx: Ctx<{ id: string; runId: string }>) => {
  const p = await ctx.params;
  const body = await readJson(req);
  const result = await deleteBaselineVersion(parseId(p.id), parseId(p.runId), typeof body.confirmVersion === "string" ? body.confirmVersion : "");
  return NextResponse.json({ ok: true, ...result });
});
