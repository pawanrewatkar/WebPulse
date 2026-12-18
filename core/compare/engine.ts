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

/**
 * UI check per visible section. The page is cut into the sections a visitor sees: the header, then one band per
 * main heading (h1/h2) down to the next main heading. Each band is paired with the same heading in the baseline and
 * compared on its own, so a shift above does not flag everything below. Only clearly visible problems are reported:
 * a section stretched/squeezed, or a section that looks clearly different.
 */
type Item = { k: string; text: string; box: Box };
/** Visible things inside a band (headings, text, buttons, links, images); boxes are relative to the band top. */
function items(d: PageData, band: { top: number; bottom: number }): Item[] {
  const t = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);
  const raw = (x: string) => x.replace(/\s+/g, " ").trim().slice(0, 100);
  const all: Array<{ k: string; text: string; box?: Box }> = [
    ...d.headings.map((h) => ({ k: "h:" + t(h.text), text: raw(h.text), box: h.box })),
    ...d.textBlocks.map((h) => ({ k: "t:" + t(h.text), text: raw(h.text), box: h.box })),
    ...d.buttons.map((h) => ({ k: "b:" + t(h.text), text: raw(h.text), box: h.box })),
    ...d.links.filter((l) => l.vis !== false && l.text.trim()).map((h) => ({ k: "l:" + t(h.text), text: raw(h.text), box: h.box })),
    ...d.images.map((h) => ({ k: "i:", text: (h.src ?? "").split("?")[0].split("/").pop()!.replace(/-\d+x\d+(?=\.)/, ""), box: h.box })),
  ];
  return all
    .filter((i): i is Item => !!i.box && i.box[2] > 4 && i.box[3] > 4 && (i.k === "i:" || i.k.length > 2) && !/\b\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/.test(i.k))
    .filter((i) => { const c = i.box[1] + i.box[3] / 2; return c >= band.top && c < band.bottom; })
    .map((i) => ({ ...i, box: [i.box[0], i.box[1] - band.top, i.box[2], i.box[3]] as Box }));
}
type UiDiff = { kind: "text" | "image" | "alignment" | "spacing"; before: Box; after: Box; was?: string; now?: string };
const overlaps = (x: Box, y: Box) => Math.min(x[0] + x[2], y[0] + y[2]) - Math.max(x[0], y[0]) > 0 && Math.min(x[1] + x[3], y[1] + y[3]) - Math.max(x[1], y[1]) > 0;
/**
 * Most important visible difference between two bands: text replaced in the same spot (e.g. a phone number) first,
 * then an item whose alignment/size is clearly different, then (spacing check on only) an item that shifted up/down.
 * Items present on one side only are not counted (often hidden elements). Images are checked by the caller.
 */
function layoutDiff(b: Item[], a: Item[], checkSpacing: boolean): UiDiff | null {
  const bt = b.filter((i) => i.k !== "i:"), at = a.filter((i) => i.k !== "i:");
  const q = new Map<string, Item[]>();
  for (const i of bt) q.set(i.k, [...(q.get(i.k) ?? []), i]);
  const extra: Item[] = [];
  const moved: Array<[Item, Item]> = [];
  for (const i of at) {
    const m = q.get(i.k)?.shift();
    if (!m) extra.push(i);
    else moved.push([m, i]);
  }
  // 1. Text replaced: smallest changed item first, so the box marks e.g. the phone number, not the whole menu.
  const repl: Array<[Item, Item]> = [];
  for (const rest of q.values()) for (const m of rest) {
    const e = extra.find((x) => x.k[0] === m.k[0] && overlaps(x.box, m.box));
    if (e) repl.push([m, e]);
  }
  repl.sort((x, y) => x[1].box[2] * x[1].box[3] - y[1].box[2] * y[1].box[3]);
  if (repl.length) return { kind: "text", before: repl[0][0].box, after: repl[0][1].box, was: repl[0][0].text, now: repl[0][1].text };
  // 2. Alignment clearly different: moved sideways or resized a lot.
  const align = moved.find(([m, i]) => Math.abs(i.box[0] - m.box[0]) > 40 || Math.abs(i.box[2] - m.box[2]) > Math.max(40, m.box[2] * 0.3) || Math.abs(i.box[3] - m.box[3]) > Math.max(40, m.box[3] * 0.5));
  if (align) return { kind: "alignment", before: align[0].box, after: align[1].box };
  // 3. Small shifts are spacing: only with the spacing check on.
  if (checkSpacing) {
    const sp = moved.find(([m, i]) => i.box.some((v, n) => Math.abs(v - m.box[n]) > 20));
    if (sp) return { kind: "spacing", before: sp[0].box, after: sp[1].box };
  }
  return null;
}

async function sectionUiCheck(b: PageData, a: PageData, bPng: Buffer, aPng: Buffer, checkSpacing: boolean): Promise<Detected[]> {
  const [bm, am] = await Promise.all([sharp(bPng).metadata(), sharp(aPng).metadata()]);
  const key = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  type Band = { name: string; top: number; bottom: number };
  const bands = (d: PageData, H: number): Map<string, Band> => {
    const out = new Map<string, Band>();
    const header = d.sections.find((s) => s.tag === "header" && s.box && s.box[1] < 50 && s.box[3] < 400);
    const hBottom = header?.box ? header.box[1] + header.box[3] : 0;
    if (header?.box) out.set("\u0000header", { name: "Header", top: Math.max(0, header.box[1]), bottom: hBottom });
    const seen = new Map<string, number>();
    for (const h of d.headings) if (h.level <= 2 && h.box && h.text.trim() && h.box[1] >= hBottom) seen.set(key(h.text), (seen.get(key(h.text)) ?? 0) + 1);
    const hs = d.headings
      .filter((h) => h.level <= 2 && h.box && h.text.trim() && h.box[1] >= hBottom && seen.get(key(h.text)) === 1)
      .sort((x, y) => x.box![1] - y.box![1]);
    hs.forEach((h, i) => {
      const top = i === 0 ? Math.max(hBottom, h.box![1] - 120) : h.box![1] - 40;
      const bottom = i + 1 < hs.length ? hs[i + 1].box![1] - 40 : Math.min(H, h.box![1] + 1500);
      if (bottom - top > 30) out.set(key(h.text), { name: `"${h.text.trim().slice(0, 60)}"`, top, bottom });
    });
    return out;
  };
  const bb = bands(b, bm.height!), ab = bands(a, am.height!);
  // Images in the same spot whose picture clearly differs (compared on the screenshots, so file renames don't count).
  const imageDiff = async (bi: Item[], ai: Item[], y: Band, x: Band): Promise<UiDiff | null> => {
    for (const i of ai.filter((t) => t.k === "i:" && t.box[2] >= 40 && t.box[3] >= 40)) {
      const m = bi.find((t) => t.k === "i:" && Math.abs(t.box[0] - i.box[0]) < 20 && Math.abs(t.box[1] - i.box[1]) < 20 && Math.abs(t.box[2] - i.box[2]) < 20 && Math.abs(t.box[3] - i.box[3]) < 20);
      if (!m || m.text === i.text) continue; // same image file: not an image change
      const cut = (png: Buffer, meta: { width?: number; height?: number }, bx: Box, top: number) => {
        const left = Math.max(0, Math.round(bx[0])), tp = Math.max(0, Math.round(bx[1] + top));
        const w = Math.min(meta.width! - left, Math.round(bx[2])), h = Math.min(meta.height! - tp, Math.round(bx[3]));
        return w > 10 && h > 10 ? sharp(png).extract({ left, top: tp, width: w, height: h }).png().toBuffer() : null;
      };
      try {
        const [cb, ca] = await Promise.all([cut(bPng, bm, m.box, y.top), cut(aPng, am, i.box, x.top)]);
        if (!cb || !ca) continue;
        // Compare small grey thumbnails, so a picture that is only a few pixels smaller/shifted does not count.
        const thumb = (buf: Buffer) => sharp(buf).resize(24, 24, { fit: "fill" }).greyscale().raw().toBuffer();
        const [tb, ta] = await Promise.all([thumb(cb), thumb(ca)]);
        let sum = 0;
        for (let n = 0; n < tb.length; n++) sum += Math.abs(tb[n] - ta[n]);
        if (sum / tb.length > 25) return { kind: "image", before: m.box, after: i.box };
      } catch {
        /* best effort */
      }
    }
    return null;
  };

  const out: Detected[] = [];
  for (const [k, x] of ab) {
    const y = bb.get(k);
    if (!y) continue; // missing/extra sections are reported by the section detector
    const bh = y.bottom - y.top, ah = x.bottom - x.top;
    const box = (band: Band, w: number): Box => [0, band.top, w, band.bottom - band.top];
    const label = x.name === "Header" ? "Header" : `Section ${x.name}`;
    const grow = ah - bh;
    if (Math.abs(grow) > (checkSpacing ? Math.max(30, bh * 0.15) : Math.max(60, bh * 0.25))) {
      out.push({ category: "section", changeType: "modified", severity: "medium", description: `UI section ${x.name === "Header" ? "header" : x.name} ${grow > 0 ? "stretched vertically" : "squeezed vertically"}: ${Math.round(bh)}px → ${Math.round(ah)}px tall`, expected: `${Math.round(bh)}px tall`, actual: `${Math.round(ah)}px tall`, selector: null, beforeBox: box(y, bm.width!), afterBox: box(x, am.width!), details: [`${label} is ${grow > 0 ? "taller" : "shorter"} than in the baseline.`] });
      continue;
    }
    // "Looks different": compare what the section contains. Background photos/animations are ignored.
    const bi = items(b, y), ai = items(a, x);
    let diff = layoutDiff(bi, ai, checkSpacing);
    if (!diff) diff = await imageDiff(bi, ai, y, x);
    if (diff) {
      const name = x.name === "Header" ? "header" : x.name;
      const what = { text: "text changed", image: "image changed", alignment: "alignment looks different", spacing: "spacing differs" }[diff.kind];
      out.push({
        category: "section", changeType: "modified", severity: diff.kind === "spacing" ? "low" : "medium",
        description: `UI section ${name} ${what}`,
        expected: diff.kind === "text" ? diff.was! : "Same as baseline",
        actual: diff.kind === "text" ? diff.now! : what[0].toUpperCase() + what.slice(1),
        selector: null,
        beforeBox: [diff.before[0], diff.before[1] + y.top, diff.before[2], diff.before[3]],
        afterBox: [diff.after[0], diff.after[1] + x.top, diff.after[2], diff.after[3]],
        details: [diff.kind === "text" ? `${label}: "${diff.was}" → "${diff.now}"` : `${label}: ${what} compared with baseline.`],
      });
    }
  }
  return out;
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
  opts: { maxCrops?: number; checkSpacing?: boolean; checkHidden?: boolean; checkUI?: boolean } = {},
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
  let bCss: Buffer, aCss: Buffer;
  if (before.screenshotPath && after.screenshotPath) {
    [beforePng, afterPng] = await Promise.all([storage.read(before.screenshotPath), storage.read(after.screenshotPath)]);
    // Compare at normal (CSS-pixel) size so a 2× capture matches a 1× capture and regions use page coordinates.
    [bCss, aCss] = await Promise.all([toCssSize(beforePng, bScale), toCssSize(afterPng, aScale)]);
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
    if (opts.checkUI && bd && ad) detected.push(...(await sectionUiCheck(bd, ad, bCss, aCss, opts.checkSpacing !== false)));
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
export async function compareRuns(params: { websiteId: number; baseline: CrawlRun; current: CrawlRun; ctx: JobContext; onlyCaptured?: boolean; checkSpacing?: boolean; checkHidden?: boolean; checkUI?: boolean }): Promise<number> {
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
            const pair = await comparePagePair(b, c, settings, { before: bChecks, after: cChecks }, outPrefix, { checkSpacing: params.checkSpacing, checkHidden: params.checkHidden, checkUI: params.checkUI });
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
