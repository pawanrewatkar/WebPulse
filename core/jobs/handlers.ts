import { getRepo } from "../db";
import { crawlIntoRun, discoverUrls } from "../crawler/crawler";
import { compareRuns } from "../compare/engine";
import { quickCompare } from "../compare/source";
import type { JobContext } from "./context";
import type { Device } from "../types";
import { buildUpdatedBaseline, describeUpdate } from "../baseline/update";

async function loadWebsite(id: number | null) {
  if (!id) throw new Error("Job has no website");
  const w = await getRepo().getWebsite(id);
  if (!w) throw new Error(`Website ${id} no longer exists`);
  return w;
}

/** "Save Website": crawl into a new baseline version. Never modifies existing baselines. */
async function baselineJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const resumeId = Number(ctx.job.payload.resumeRunId) || null;
  const urls = (ctx.job.payload.urls as string[] | undefined)?.length ? (ctx.job.payload.urls as string[]) : undefined;
  let run;
  if (resumeId) {
    // Continue an interrupted baseline: already captured pages are kept, the rest is captured now.
    run = await repo.getRun(resumeId);
    if (!run || run.websiteId !== website.id || run.kind !== "baseline") throw new Error("Baseline to resume not found");
    ctx.log.info(`Resuming baseline v${run.version} for ${website.baseUrl}`);
  } else {
    run = await repo.createRun({
      websiteId: website.id,
      kind: "baseline",
      label: (ctx.job.payload.label as string) ?? null,
      devices: website.settings.devices,
      jobId: ctx.job.id,
      settingsSnapshot: website.settings,
    });
    ctx.log.info(`Creating baseline v${run.version} for ${website.baseUrl}${urls ? ` (${urls.length} selected page(s))` : ""}`);
  }
  const stats = await crawlIntoRun(website, run, ctx, { resume: !!resumeId, exactUrls: urls });
  const finished = await repo.getRun(run.id);
  const usable = finished?.status === "completed" || finished?.status === "partial";
  if (usable && ctx.job.payload.setActive !== false) {
    await repo.setActiveBaseline(website.id, run.id);
    ctx.log.info(`Baseline v${run.version} is now the active baseline`);
  }
  if (!usable) throw new Error(finished?.error ?? "Baseline crawl failed");
  return {
    runId: run.id,
    version: run.version,
    ...stats,
    message: `Baseline v${run.version} saved: ${stats.captured} captures${stats.failed ? `, ${stats.failed} failed` : ""}${stats.httpErrors ? `, ${stats.httpErrors} HTTP errors` : ""}`,
  };
}

/** Ad-hoc capture of specific URLs (used for manual comparisons in the Baseline Explorer). */
async function captureJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const urls = (ctx.job.payload.urls as string[]) ?? [];
  const devices = ((ctx.job.payload.devices as Device[]) ?? website.settings.devices).filter((d) => d === "desktop" || d === "mobile");
  const run = await repo.createRun({ websiteId: website.id, kind: "capture", label: `Manual capture (${urls.length} URL)`, devices, jobId: ctx.job.id, settingsSnapshot: website.settings });
  const stats = await crawlIntoRun(website, run, ctx, { exactUrls: urls, devices });
  return { runId: run.id, ...stats, message: `Captured ${stats.captured} page view(s)${stats.failed ? `, ${stats.failed} failed` : ""}` };
}

/** "Compare Website": fresh crawl (visiting every baseline URL), then comparison against the baseline. */
async function compareJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const baseline = await repo.getRun(Number(ctx.job.payload.baselineRunId));
  if (!baseline || baseline.websiteId !== website.id || baseline.kind !== "baseline") throw new Error("Baseline not found");
  const baselinePages = await repo.listPages(baseline.id);
  const requiredUrls = [...new Set(baselinePages.map((p) => p.url))];
  const selected = (ctx.job.payload.urls as string[] | undefined)?.length ? (ctx.job.payload.urls as string[]) : null;
  // Compare the devices captured in the baseline (that are still configured, or all baseline devices if none overlap).
  const chosen = ctx.job.payload.devices as string[] | undefined; // "Desktop only" / "Mobile only"
  const devices = chosen?.length ? baseline.devices.filter((d) => chosen.includes(d)) : baseline.devices.filter((d) => website.settings.devices.includes(d));
  const current = await repo.createRun({
    websiteId: website.id,
    kind: "comparison",
    label: `Comparison crawl vs baseline v${baseline.version}`,
    devices: devices.length ? devices : baseline.devices,
    jobId: ctx.job.id || null,
    settingsSnapshot: website.settings,
  });
  ctx.log.info(`Comparing ${website.baseUrl} against baseline v${baseline.version} (${requiredUrls.length} baseline URL(s))`);
  const stats = await crawlIntoRun(website, current, ctx, selected ? { exactUrls: selected } : { requiredUrls });
  await ctx.progress(0.88, "Comparing against baseline");
  const comparisonId = await compareRuns({ websiteId: website.id, baseline, current: (await repo.getRun(current.id))!, ctx, onlyCaptured: !!selected, checkSpacing: ctx.job.payload.checkSpacing !== false, checkHidden: ctx.job.payload.checkHidden !== false, checkUI: ctx.job.payload.checkUI === true });
  const cmp = await repo.getComparison(comparisonId);
  return {
    comparisonId,
    runId: current.id,
    ...stats,
    totalChanges: cmp?.summary?.totalChanges ?? 0,
    message: `Comparison finished: ${cmp?.summary?.totalChanges ? `${cmp.summary.totalChanges} change(s) on ${cmp.summary.pagesChanged} of ${cmp.summary.pages?.length ?? 0} page view(s)` : `no changes on ${cmp?.summary?.pages?.length ?? 0} page view(s) checked`}${cmp?.summary?.pagesFailed ? `, ${cmp.summary.pagesFailed} crawl failure(s)` : ""}`,
  };
}

/** Re-run the comparison engine on two stored runs without crawling. */
async function recompareJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const [baseline, current] = await Promise.all([repo.getRun(Number(ctx.job.payload.baselineRunId)), repo.getRun(Number(ctx.job.payload.currentRunId))]);
  if (!baseline || !current) throw new Error("Run not found");
  const comparisonId = await compareRuns({ websiteId: website.id, baseline, current, ctx });
  const cmp = await repo.getComparison(comparisonId);
  return { comparisonId, message: `Comparison finished: ${cmp?.summary?.totalChanges ?? 0} change(s)` };
}

/** "Update selected pages": new baseline version with only the chosen pages re-captured. */
async function baselineUpdateJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const base = await repo.getRun(Number(ctx.job.payload.baseRunId));
  if (!base || base.websiteId !== website.id || base.kind !== "baseline") throw new Error("Baseline to update not found");
  const { run, info } = await buildUpdatedBaseline(
    {
      website,
      base,
      urls: (ctx.job.payload.urls as string[]) ?? [],
      removeUrls: (ctx.job.payload.removeUrls as string[]) ?? [],
      note: (ctx.job.payload.note as string) ?? null,
      jobId: ctx.job.id || null,
    },
    ctx,
  );
  return { runId: run.id, version: run.version, message: `Baseline v${run.version} saved from v${base.version}: ${describeUpdate(info)}` };
}

/** "Find pages first": list the pages a baseline would capture, without capturing them. */
async function discoverJob(ctx: JobContext) {
  const website = await loadWebsite(ctx.job.websiteId);
  const urls = await discoverUrls(website, ctx);
  return { urls, message: `Found ${urls.length} page(s)` };
}

/** "Quick check (source code)": HTTP-only comparison of page source against the baseline. */
async function quickCompareJob(ctx: JobContext) {
  const repo = getRepo();
  const website = await loadWebsite(ctx.job.websiteId);
  const baseline = await repo.getRun(Number(ctx.job.payload.baselineRunId));
  if (!baseline || baseline.websiteId !== website.id || baseline.kind !== "baseline") throw new Error("Baseline not found");
  const r = await quickCompare(website, baseline, ctx);
  const message = r.checked
    ? `Quick check vs v${r.baselineVersion}: ${r.changed} of ${r.checked} page(s) changed${r.failed ? `, ${r.failed} could not be loaded` : ""}`
    : "Quick check not possible: this baseline has no saved source code (update the baseline once)";
  return { ...r, message };
}

export async function runJob(ctx: JobContext): Promise<Record<string, unknown>> {
  switch (ctx.job.type) {
    case "quick_compare":
      return quickCompareJob(ctx);
    case "discover":
      return discoverJob(ctx);
    case "baseline":
      return baselineJob(ctx);
    case "capture":
      return captureJob(ctx);
    case "compare":
      return compareJob(ctx);
    case "baseline_update":
      return baselineUpdateJob(ctx);
    case "recompare":
      return recompareJob(ctx);
    default:
      throw new Error(`Unsupported job type "${ctx.job.type}"`);
  }
}
