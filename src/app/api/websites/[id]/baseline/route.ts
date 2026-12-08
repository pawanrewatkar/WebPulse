import { NextResponse } from "next/server";
import { startBaseline, startResumeBaseline } from "@core/services";
import { handler, parseId, readJson, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";

/** "Save Website": queue creation of a new baseline version. */
export const POST = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const body = await readJson(req).catch(() => ({}));
  if (body.resumeRunId) return NextResponse.json({ job: await startResumeBaseline(id, parseId(String(body.resumeRunId))) }, { status: 202 });
  const job = await startBaseline(id, {
    urls: Array.isArray(body.urls) ? body.urls : undefined,
    label: typeof body.label === "string" ? body.label : undefined,
    setActive: body.setActive !== false,
    confirmNewVersion: body.confirmNewVersion === true,
  });
  return NextResponse.json({ job }, { status: 202 });
});
