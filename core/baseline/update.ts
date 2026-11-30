import { getRepo } from "../db";
import { getStorage } from "../storage";
import { canonicalPageKey } from "../security/url";
import type { JobContext } from "../jobs/context";
import type { BaselineUpdateInfo, CrawlRun, RunStats, Website } from "../types";

export interface BaselineUpdateRequest {
  website: Website;
  /** Baseline version the new version is built from (normally the active one). */
  base: CrawlRun;
  /** Pages to (re)capture or add. */
  urls: string[];
  /** Pages to drop from the new version. */
  removeUrls?: string[];
  note?: string | null;
  /** Take the new captures from this run (e.g. a comparison check) instead of crawling. */
  fromRunId?: number | null;
  setActive?: boolean;
  jobId?: number | null;
}

/**
 * Creates a NEW baseline version: every page of `base` is carried over unchanged (same stored files),
 * except the selected pages, which are freshly captured (or taken from a comparison check) – or removed.
 * The previous version is never modified. If a selected page cannot be captured, its previous capture is kept.
 */
export async function buildUpdatedBaseline(req: BaselineUpdateRequest, ctx: JobContext): Promise<{ run: CrawlRun; info: BaselineUpdateInfo }> {
  const repo = getRepo();
  const { website, base } = req;
  const key = (u: string) => canonicalPageKey(u, website.baseUrl);
  const selected = new Set(req.urls.map(key));
  const removed = new Set((req.removeUrls ?? []).map(key));
  for (const r of removed) selected.delete(r);

  const basePages = await repo.listPages(base.id);
  const baseKeys = new Set(basePages.map((p) => p.urlKey));
  const run = await repo.createRun({
    websiteId: website.id,
    kind: "baseline",
    label: `Updated ${selected.size + removed.size} page(s) from v${base.version}`,
    devices: base.devices,
    jobId: req.jobId ?? null,
    settingsSnapshot: website.settings,
    parentRunId: base.id,
    note: req.note?.trim() ? req.note.trim().slice(0, 1000) : null,
  });
  ctx.log.info(`Creating baseline v${run.version} from v${base.version}: ${selected.size} page(s) to capture, ${removed.size} to remove`);

  try {
    // Link-check results of the previous version stay valid for carried-over pages.
    await repo.copyLinkChecks(base.id, run.id);

    // 1. New captures for the selected pages.
    if (selected.size) {
      if (req.fromRunId) {
        const fromPages = await repo.listPages(req.fromRunId);
        const take = fromPages.filter((p) => selected.has(p.urlKey) && base.devices.includes(p.device) && p.status !== "failed");
        await repo.copyPagesToRun(run.id, take.map((p) => p.id));
        await repo.copyLinkChecks(req.fromRunId, run.id);
      } else {
        // Loaded lazily so the web app (which only accepts pages from comparisons) never loads Playwright.
        const { crawlIntoRun } = await import("../crawler/crawler");
        await crawlIntoRun(website, run, ctx, { exactUrls: [...selected], devices: base.devices });
      }
    }

    // 2. Carry everything else over; keep the old capture where a selected page could not be captured.
    const fresh = await repo.listPages(run.id);
    const ok = new Set(fresh.filter((p) => p.status !== "failed").map((p) => `${p.urlKey}|${p.device}`));
    const keep: number[] = [];
    const keptKeys = new Set<string>();
    for (const p of basePages) {
      if (removed.has(p.urlKey)) continue;
      const k = `${p.urlKey}|${p.device}`;
      if (selected.has(p.urlKey)) {
        if (ok.has(k)) continue; // replaced by the new capture
        keptKeys.add(p.urlKey);
      }
      keep.push(p.id);
    }
    await repo.copyPagesToRun(run.id, keep);
    // A new page that could not be captured is not added (no failed placeholder in the baseline).
    for (const p of await repo.listPages(run.id)) {
      if (p.status === "failed" && !baseKeys.has(p.urlKey)) await repo.deletePage(p.id);
    }

    // 3. Discovery record: everything the previous version knew plus the newly added pages.
    const storage = getStorage();
    let discovered: string[] = [];
    try {
      discovered = JSON.parse(await storage.readText(`runs/${base.id}/discovered.json`));
    } catch {
      discovered = basePages.map((p) => p.urlKey);
    }
    await storage.write(`runs/${run.id}/discovered.json`, JSON.stringify([...new Set([...discovered, ...selected])]));

    // 4. Summary, history note and status.
    const finalPages = await repo.listPages(run.id);
    const finalKeys = new Set(finalPages.map((p) => p.urlKey));
    const info: BaselineUpdateInfo = {
      mode: "partial",
      source: req.fromRunId ? "comparison" : "crawl",
      basedOnVersion: base.version,
      updated: [...selected].filter((u) => baseKeys.has(u) && !keptKeys.has(u)),
      added: [...selected].filter((u) => !baseKeys.has(u) && finalKeys.has(u)),
      removed: [...removed].filter((u) => baseKeys.has(u)),
      kept: [...selected].filter((u) => keptKeys.has(u) || (!baseKeys.has(u) && !finalKeys.has(u))),
    };
    const stats: RunStats = {
      ...(await repo.getRun(run.id))!.stats,
      captured: finalPages.filter((p) => p.status === "captured").length,
      httpErrors: finalPages.filter((p) => p.status === "http_error").length,
      failed: finalPages.filter((p) => p.status === "failed").length,
    };
    const status = stats.failed ? "partial" : "completed";
    await repo.updateRun(run.id, {
      status,
      stats,
      updateInfo: info,
      error: info.kept.length ? `${info.kept.length} selected page(s) could not be captured – previous version kept` : null,
      finishedAt: new Date().toISOString(),
    });
    if (req.setActive !== false) await repo.setActiveBaseline(website.id, run.id);
    ctx.log.info(
      `Baseline v${run.version}: ${info.updated.length} updated, ${info.added.length} added, ${info.removed.length} removed${info.kept.length ? `, ${info.kept.length} kept (could not be captured)` : ""}`,
    );
    return { run: (await repo.getRun(run.id))!, info };
  } catch (e) {
    await repo.updateRun(run.id, { status: "failed", error: (e as Error).message, finishedAt: new Date().toISOString() });
    throw e;
  }
}

/** One-line summary for messages and history, e.g. "3 updated, 1 added". */
export function describeUpdate(info: BaselineUpdateInfo): string {
  const parts = [
    info.updated.length && `${info.updated.length} updated`,
    info.added.length && `${info.added.length} added`,
    info.removed.length && `${info.removed.length} removed`,
    info.kept.length && `${info.kept.length} could not be captured (kept)`,
  ].filter(Boolean);
  return parts.join(", ") || "no changes";
}
