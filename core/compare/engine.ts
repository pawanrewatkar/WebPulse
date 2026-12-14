import crypto from "node:crypto";
import { getRepo } from "../db";
import { getStorage, storageKeys, pageSlug } from "../storage";
import { parseSettings, type WebsiteSettings } from "../settings";
import { errorMessage } from "../logger";
import type { JobContext } from "../jobs/context";
import type {
  Box,
  ChangeEvidence,
  ComparisonSummary,
  CrawlRun,
  LinkCheck,
  NewChange,
  PageCapture,
  PageData,
  PageSummary,
  ReviewStatus,
  Severity,
} from "../types";
import { detectChanges, type Detected } from "./detectors";
import { buildTextFilters } from "./text";
import { cropImage, visualDiff } from "./visual";
import sharp from "sharp";
import { pixelScale } from "../devices";

export function fingerprintOf(c: { urlKey: string; device: string; category: string; changeType: string; expected: string | null; actual: string | null }) {
  return crypto
    .createHash("sha1")
    .update([c.urlKey, c.device, c.category, c.changeType, c.expected ?? "", c.actual ?? ""].join("\u0001"))
    .digest("hex")
    .slice(0, 20);
}

async function loadData(p: PageCapture): Promise<PageData | null> {
  if (!p.dataPath) return null;
  try {
    return JSON.parse(await getStorage().readText(p.dataPath)) as PageData;
  } catch {
    return null;
  }
}

/** Positions are recorded in CSS pixels; screenshots may be 2× – convert a box to screenshot pixels. */
function scaleBox(b: Box, scale: number): Box {
  return [b[0] * scale, b[1] * scale, b[2] * scale, b[3] * scale];
}

async function toCssSize(png: Buffer, scale: number): Promise<Buffer> {
  if (scale <= 1) return png;
  const meta = await sharp(png).metadata();
  return sharp(png).resize({ width: Math.round(meta.width! / scale) }).png().toBuffer();
}

function visualSeverity(pct: number): Severity {
  return pct >= 15 ? "high" : pct >= 3 ? "medium" : "low";
}

/** True when the same headings/text/images sit at different positions (spacing or layout moved). */
function layoutMoved(a: PageData, b: PageData): boolean {
  const pos = (items: Array<{ box?: [number, number, number, number] }>, key: (i: never) => string) => {
    const m = new Map<string, number>();
    for (const i of items) if (i.box) m.set(key(i as never), i.box[1]);
    return m;
  };
  const lists: Array<[Array<{ box?: [number, number, number, number] }>, Array<{ box?: [number, number, number, number] }>, (i: never) => string]> = [
    [a.headings, b.headings, (i: { text: string }) => i.text],
    [a.textBlocks, b.textBlocks, (i: { text: string }) => i.text],
    [a.images, b.images, (i: { src: string }) => i.src],
  ];
  for (const [x, y, key] of lists) {
    const px = pos(x, key);
    for (const [k, top] of pos(y, key)) {
      const t = px.get(k);
      if (t !== undefined && Math.abs(t - top) > 2) return true;
    }
  }
  return false;
}

export interface PairResult {
  detected: Detected[];
  visual: null | { diffPercent: number; diffKey: string | null; regions: { x: number; y: number; width: number; height: number }[]; beforeHeight: number; afterHeight: number };
  evidenceByIndex: Map<number, ChangeEvidence>;
}

/**
 * Compares two captures of the same page and device: structured detectors + pixel diff + evidence crops.
 * `outPrefix` is the storage folder where diff images and crops are written.
 */
export async function comparePagePair(
  before: PageCapture,
  after: PageCapture,
  settings: WebsiteSettings,
  checks: { before: LinkCheck[]; after: LinkCheck[] },
  outPrefix: string,
  opts: { maxCrops?: number; checkSpacing?: boolean; checkHidden?: boolean } = {},
): Promise<PairResult> {
  const storage = getStorage();
  const [bd, ad] = await Promise.all([loadData(before), loadData(after)]);
  const html = (p: PageCapture) => (p.domPath ? getStorage().readText(p.domPath).catch(() => null) : Promise.resolve(null));
  const [htmlBefore, htmlAfter] = await Promise.all([html(before), html(after)]);
  const detected: Detected[] = [];
  if (bd && ad) {
    detected.push(
      ...detectChanges(bd, ad, {
        textFilters: buildTextFilters(settings),
        linkChecksBefore: new Map(checks.before.map((c) => [c.url, c])),
        linkChecksAfter: new Map(checks.after.map((c) => [c.url, c])),
        device: after.device,
        ignoreSpacing: opts.checkSpacing === false,
        includeHidden: opts.checkHidden !== false,
        htmlBefore,
        htmlAfter,
      }),
    );
  }

  let visual: PairResult["visual"] = null;
  const bScale = pixelScale(before.screenshotWidth, before.device);
  const aScale = pixelScale(after.screenshotWidth, after.device);
  let beforePng: Buffer | null = null;
  let afterPng: Buffer | null = null;
  if (before.screenshotPath && after.screenshotPath) {
    [beforePng, afterPng] = await Promise.all([storage.read(before.screenshotPath), storage.read(after.screenshotPath)]);
    // Compare at normal (CSS-pixel) size so a 2× capture matches a 1× capture and regions use page coordinates.
    let [bCss, aCss] = await Promise.all([toCssSize(beforePng, bScale), toCssSize(afterPng, aScale)]);
    if (bScale !== aScale) {
      // Text edges render slightly differently at 1× and 2× sharpness. Soften both a little so those
      // anti-aliasing differences are not reported, while real content/layout changes still are.
      [bCss, aCss] = await Promise.all([bCss, aCss].map((b) => sharp(b).blur(1.2).png().toBuffer()));
    }
    const v = await visualDiff(bCss, aCss, { threshold: settings.visualThreshold, maxHeight: settings.maxScreenshotHeight });
    let diffKey: string | null = null;
    // Spacing check off: if the page text/images/sections/colours all match and the pixels differ only
    // because things moved (page height or element positions changed), it is a spacing change – skip it.
    const spacingOnly =
      opts.checkSpacing === false && !!bd && !!ad && detected.length === 0 &&
      (Math.abs(v.beforeHeight - v.afterHeight) > 2 || layoutMoved(bd, ad));
    if (v.diffPercent >= settings.visualMinDiffPercent && !spacingOnly) {
      diffKey = `${outPrefix}/diff.png`;
      await storage.write(diffKey, v.diffPng);
      const heightNote =
        Math.abs(v.beforeHeight - v.afterHeight) > 2 ? ` Page height changed from ${v.beforeHeight}px to ${v.afterHeight}px, so content below a change may appear shifted.` : "";
      detected.unshift({
        category: "visual",
        changeType: "modified",
        severity: visualSeverity(v.diffPercent),
        description: `Visual difference: ${v.diffPercent.toFixed(2)}% of pixels changed in ${v.regions.length} region(s).${heightNote}`,
        expected: `Matches baseline screenshot (${v.width}×${v.beforeHeight}px)`,
        actual: `${v.diffPercent.toFixed(2)}% pixels differ (${v.width}×${v.afterHeight}px)`,
        selector: null,
        beforeBox: v.regions[0] ? [v.regions[0].x, v.regions[0].y, v.regions[0].width, v.regions[0].height] : null,
        afterBox: v.regions[0] ? [v.regions[0].x, v.regions[0].y, v.regions[0].width, v.regions[0].height] : null,
        details: v.regions.map((r) => `Region at x=${r.x}, y=${r.y} (${r.width}×${r.height}px)`),
      });
    }
    visual = { diffPercent: v.diffPercent, diffKey, regions: v.regions, beforeHeight: v.beforeHeight, afterHeight: v.afterHeight };
  }

  // Evidence: page screenshots for every change + element crops where we know the element box.
  const evidenceByIndex = new Map<number, ChangeEvidence>();
  let crops = 0;
  const maxCrops = opts.maxCrops ?? 40;
  for (let i = 0; i < detected.length; i++) {
    const d = detected[i];
    const ev: ChangeEvidence = {
      baselineScreenshot: before.screenshotPath,
      currentScreenshot: after.screenshotPath,
      baselinePageId: before.id,
      currentPageId: after.id,
      details: d.details,
      beforeBox: d.beforeBox ?? null,
      afterBox: d.afterBox ?? null,
    };
    if (d.category === "visual" && visual) {
      ev.diffImage = visual.diffKey;
      ev.diffPercent = visual.diffPercent;
      ev.regions = visual.regions;
    }
    if (crops < maxCrops) {
      try {
        if (d.beforeBox && beforePng) {
          const c = await cropImage(beforePng, scaleBox(d.beforeBox, bScale), { pad: 24 * bScale, maxWidth: 1200, maxHeight: 900 * bScale });
          if (c) await storage.write((ev.baselineCrop = `${outPrefix}/crop-${i}-before.jpg`), c);
        }
        if (d.afterBox && afterPng) {
          const c = await cropImage(afterPng, scaleBox(d.afterBox, aScale), { pad: 24 * aScale, maxWidth: 1200, maxHeight: 900 * aScale });
          if (c) await storage.write((ev.currentCrop = `${outPrefix}/crop-${i}-after.jpg`), c);
        }
        if (ev.baselineCrop || ev.currentCrop) crops++;
      } catch {
        /* crops are best-effort evidence */
      }
    }
    evidenceByIndex.set(i, ev);
  }
  return { detected, visual, evidenceByIndex };
}

/** Compares a current run against a baseline run and stores the comparison, changes and summary. */
/** onlyCaptured: compare only the pages present in the current run ("Compare selected pages"). */
export async function compareRuns(params: { websiteId: number; baseline: CrawlRun; current: CrawlRun; ctx: JobContext; onlyCaptured?: boolean; checkSpacing?: boolean; checkHidden?: boolean }): Promise<number> {
  const { websiteId, baseline, current, ctx } = params;
  const repo = getRepo();
  const website = await repo.getWebsite(websiteId);
  if (!website) throw new Error("Website not found");
  // Use current website settings for noise filtering/thresholds (users tune them between comparisons).
  const settings = parseSettings(website.settings);
  const comparison = await repo.createComparison({ websiteId, baselineRunId: baseline.id, currentRunId: current.id, jobId: ctx.job.id || null });
  try {
    const [bPages, cPages, bChecks, cChecks, rules] = await Promise.all([
      repo.listPages(baseline.id),
      repo.listPages(current.id),
      repo.listLinkChecks(baseline.id),
      repo.listLinkChecks(current.id),
      repo.listIgnoreRules(websiteId),
    ]);
    const ignored = new Set(rules.map((r) => r.fingerprint));
    // URLs the baseline crawl discovered (captured or not), to avoid calling pages "new" that were only beyond the page limit.
    let baselineDiscovered: Set<string> | null = null;
    try {
      baselineDiscovered = new Set(JSON.parse(await getStorage().readText(`runs/${baseline.id}/discovered.json`)) as string[]);
    } catch {
      baselineDiscovered = null; // older baselines did not record this
    }
    // A newly broken link that appears on many pages (e.g. in the menu) is reported once, listing the other locations.
    const brokenLinkFirst = new Map<string, { evidence: ChangeEvidence; others: string[] }>();
    const k = (p: PageCapture) => `${p.urlKey}|${p.device}`;
    const bMap = new Map(bPages.map((p) => [k(p), p]));
    const cMap = new Map(cPages.map((p) => [k(p), p]));
    // Devices not part of this check (e.g. "Desktop only") are left out entirely.
    const keys = (params.onlyCaptured ? [...cMap.keys()] : [...new Set([...bMap.keys(), ...cMap.keys()])]).filter((key) => current.devices.includes(key.split("|").pop() as never)).sort();
    const summaries: PageSummary[] = [];
    const allChanges: Array<NewChange & { reviewStatus?: ReviewStatus; autoIgnored?: boolean }> = [];
    let autoIgnored = 0;

    let idx = 0;
    for (const key of keys) {
      await ctx.checkCancelled();
      idx++;
      const b = bMap.get(key) ?? null;
      const c = cMap.get(key) ?? null;
      const ref = (c ?? b)!;
      await ctx.progress(0.88 + 0.1 * (idx / keys.length), `Comparing ${idx}/${keys.length}: ${ref.url} (${ref.device})`);
      const pageChanges: Array<Detected & { evidence: ChangeEvidence }> = [];
      const summary: PageSummary = {
        url: ref.url,
        urlKey: ref.urlKey,
        device: ref.device,
        title: c?.title ?? b?.title ?? null,
        status: "unchanged",
        baselinePageId: b?.id ?? null,
        currentPageId: c?.id ?? null,
        changeCount: 0,
        bySeverity: {},
        visualDiffPercent: null,
      };
      const baseEvidence = (): ChangeEvidence => ({
        baselineScreenshot: b?.screenshotPath ?? null,
        currentScreenshot: c?.screenshotPath ?? null,
        baselinePageId: b?.id ?? null,
        currentPageId: c?.id ?? null,
      });
      const pageLevel = (d: Omit<Detected, "category" | "selector"> & { selector?: null }) => pageChanges.push({ ...d, category: "page", selector: null, evidence: baseEvidence() });

      if (b && !c) {
        summary.status = "not_checked";
        summary.note = current.devices.includes(b.device)
          ? "Not captured in the current crawl (URL excluded, page limit reached, or crawl stopped). Not verified – not reported as removed."
          : `Device "${b.device}" was not part of the current crawl.`;
      } else if (!b && c) {
        if (c.status === "captured" && baselineDiscovered?.has(c.urlKey)) {
          summary.status = "not_checked";
          summary.note = "This page already existed when the baseline was saved but was not captured (page limit). Increase the page limit or save a new baseline to compare it.";
        } else if (c.status === "captured") {
          summary.status = "new_page";
          pageLevel({ changeType: "added", severity: "medium", description: "New page found that is not in the baseline", expected: null, actual: `${c.url} – "${c.title ?? ""}"` });
        } else if (c.status === "http_error") {
          summary.status = "http_error";
          pageLevel({ changeType: "potentially_broken", severity: "high", description: `New URL linked from the site returns HTTP ${c.httpStatus}`, expected: null, actual: `${c.url} → HTTP ${c.httpStatus}` });
        } else {
          summary.status = "crawl_failed";
          summary.note = c.error ?? "Capture failed";
        }
      } else if (b && c) {
        if (b.status === "failed") {
          summary.status = "not_checked";
          summary.note = `Baseline capture of this page had failed (${b.error ?? "unknown error"}); no reference to compare against.`;
        } else if (c.status === "failed") {
          summary.status = "crawl_failed";
          summary.note = c.error ?? "Capture failed";
          pageLevel({
            changeType: "potentially_broken",
            severity: "high",
            description: "Page could not be loaded during the current crawl. This is a crawl failure, NOT a confirmed removal – verify manually.",
            expected: b.status === "captured" ? `Page loads (HTTP ${b.httpStatus ?? 200})` : `HTTP ${b.httpStatus}`,
            actual: c.error ?? "Capture failed",
          });
        } else if (b.status === "captured" && c.status === "http_error") {
          const gone = c.httpStatus === 404 || c.httpStatus === 410;
          summary.status = gone ? "removed" : "http_error";
          pageLevel({
            changeType: gone ? "removed" : "potentially_broken",
            severity: "critical",
            description: gone ? `Page removed: now returns HTTP ${c.httpStatus}` : `Page now returns an error: HTTP ${c.httpStatus}`,
            expected: `HTTP ${b.httpStatus ?? 200} – "${b.title ?? ""}"`,
            actual: `HTTP ${c.httpStatus}`,
          });
        } else if (b.status === "http_error" && c.status === "captured") {
          summary.status = "changed";
          pageLevel({ changeType: "modified", severity: "medium", description: `Page now loads successfully (was HTTP ${b.httpStatus} in baseline)`, expected: `HTTP ${b.httpStatus}`, actual: `HTTP ${c.httpStatus ?? 200} – "${c.title ?? ""}"` });
        } else if (b.status === "http_error" && c.status === "http_error") {
          summary.status = "http_error";
          if (b.httpStatus !== c.httpStatus) pageLevel({ changeType: "modified", severity: "low", description: "HTTP error status changed", expected: `HTTP ${b.httpStatus}`, actual: `HTTP ${c.httpStatus}` });
        } else {
          // Both captured: full comparison.
          try {
            const outPrefix = `${storageKeys.comparison(comparison.id)}/${pageSlug(c.urlKey)}/${c.device}`;
            const pair = await comparePagePair(b, c, settings, { before: bChecks, after: cChecks }, outPrefix, { checkSpacing: params.checkSpacing, checkHidden: params.checkHidden });
            pair.detected.forEach((d, i) => pageChanges.push({ ...d, evidence: pair.evidenceByIndex.get(i)! }));
            summary.visualDiffPercent = pair.visual?.diffPercent ?? null;
          } catch (e) {
            summary.status = "not_checked";
            summary.note = `Comparison error: ${errorMessage(e)}`;
            ctx.log.warn(`Comparison of ${c.url} (${c.device}) failed: ${errorMessage(e)}`);
          }
        }
      }

      for (const d of pageChanges) {
        if (d.category === "link" && d.changeType === "potentially_broken" && d.actual) {
          const target = d.actual.split(" → ")[0];
          const first = brokenLinkFirst.get(target);
          if (first) {
            first.others.push(`${ref.url} (${ref.device})`);
            continue;
          }
          brokenLinkFirst.set(target, { evidence: d.evidence, others: [] });
        }
        const change = {
          url: ref.url,
          urlKey: ref.urlKey,
          device: ref.device,
          pageTitle: summary.title,
          category: d.category,
          changeType: d.changeType,
          severity: d.severity,
          description: d.description,
          expected: d.expected,
          actual: d.actual,
          selector: d.selector,
          evidence: d.evidence,
          fingerprint: "",
        };
        change.fingerprint = fingerprintOf(change);
        const isIgnored = ignored.has(change.fingerprint);
        if (isIgnored) autoIgnored++;
        allChanges.push({ ...change, reviewStatus: isIgnored ? "ignored" : "pending", autoIgnored: isIgnored });
        if (!isIgnored) {
          summary.changeCount++;
          summary.bySeverity[d.severity] = (summary.bySeverity[d.severity] ?? 0) + 1;
        }
      }
      if (summary.status === "unchanged" && summary.changeCount > 0) summary.status = "changed";
      summaries.push(summary);
    }

    for (const { evidence, others } of brokenLinkFirst.values()) {
      if (others.length) evidence.details = [`The same broken link also appears on ${others.length} other page view(s):`, ...others.slice(0, 50)];
    }
    // Problems that already existed in the baseline are not changes; they are listed once for information.
    const brokenBefore = new Map(bChecks.filter((c) => !c.ok).map((c) => [c.url, c]));
    const existingBrokenLinks = cChecks.filter((c) => !c.ok && brokenBefore.has(c.url)).map((c) => ({ url: c.url, status: c.status, error: c.error }));

    await repo.insertChanges(comparison.id, allChanges);
    const counted = allChanges.filter((c) => !c.autoIgnored);
    const tally = <K extends string>(f: (c: (typeof counted)[number]) => K) =>
      counted.reduce((acc, c) => ((acc[f(c)] = (acc[f(c)] ?? 0) + 1), acc), {} as Partial<Record<K, number>>);
    const summary: ComparisonSummary = {
      totalChanges: counted.length,
      autoIgnored,
      byCategory: tally((c) => c.category),
      bySeverity: tally((c) => c.severity),
      byType: tally((c) => c.changeType),
      pages: summaries,
      pagesCompared: summaries.filter((s) => s.status === "changed" || s.status === "unchanged").length,
      pagesChanged: summaries.filter((s) => s.status === "changed").length,
      pagesUnchanged: summaries.filter((s) => s.status === "unchanged").length,
      pagesNew: summaries.filter((s) => s.status === "new_page").length,
      pagesRemoved: summaries.filter((s) => s.status === "removed").length,
      pagesFailed: summaries.filter((s) => s.status === "crawl_failed").length,
      pagesNotChecked: summaries.filter((s) => s.status === "not_checked").length,
      existingBrokenLinks,
    };
    await repo.updateComparison(comparison.id, { status: "completed", summary, finishedAt: new Date().toISOString() });
    ctx.log.info(
      `Comparison finished: ${summary.totalChanges} change(s) on ${summary.pagesChanged} page view(s); ${summary.pagesFailed} crawl failure(s); ${autoIgnored} auto-ignored`,
    );
    return comparison.id;
  } catch (e) {
    await repo.updateComparison(comparison.id, { status: "failed", error: errorMessage(e), finishedAt: new Date().toISOString() });
    throw e;
  }
}
