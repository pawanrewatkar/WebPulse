import { getRepo } from "@core/db";
import { getStorage, storageKeys } from "@core/storage";
import { ServiceError } from "@core/services";
import { buildExcelReport } from "@core/reports/excel";
import { buildPdfReport } from "@core/reports/pdf";
import { fmtDateTime, pageDisplayName, safeName } from "@core/export/screenshots";
import { handler, parseId, type Ctx } from "@/lib/api";
import { contentDisposition } from "@/lib/download";
import type { Device } from "@core/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Generates the report on demand (reflects the latest review status).
 * ?format=pdf|xlsx  ·  ?page=<urlKey>&device=desktop|mobile → PDF for just that page.
 */
export const GET = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const sp = new URL(req.url).searchParams;
  const shots = sp.get("format") === "shots"; // every page, baseline | current screenshots side by side
  const format = sp.get("format") === "pdf" || shots ? "pdf" : "xlsx";
  const page = sp.get("page") || undefined;
  const device = sp.get("device") === "mobile" ? "mobile" : sp.get("device") === "desktop" ? "desktop" : undefined;
  const cmp = await getRepo().getComparison(id);
  if (!cmp) throw new ServiceError("Comparison not found", 404);
  if (cmp.status !== "completed") throw new ServiceError("Comparison has not completed yet", 409);
  const website = await getRepo().getWebsite(cmp.websiteId);

  if (page && format === "pdf") {
    const summary = cmp.summary?.pages.find((p) => p.urlKey === page && (!device || p.device === device));
    if (!summary) throw new ServiceError("This page is not part of the comparison", 404);
    const buf = await buildPdfReport(id, { page, device: device as Device | undefined });
    const fileName = `${safeName(website?.name ?? "website", 40)} – ${safeName(pageDisplayName(summary.title, summary.url), 50)} – ${summary.device} – ${fmtDateTime(cmp.createdAt)}.pdf`;
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": contentDisposition(fileName), "Cache-Control": "no-store" },
    });
  }

  const origin = new URL(req.url).origin;
  const buf = format === "pdf" ? await buildPdfReport(id, { screens: shots }) : await buildExcelReport(id, origin);
  if (!shots) await getStorage().write(storageKeys.report(id, format), buf);
  const name = (website?.name ?? "website").replace(/[^a-zA-Z0-9-_]+/g, "-").slice(0, 40);
  const date = new Date(cmp.createdAt).toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}-${shots ? "screenshots" : "comparison"}-${date}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
});
