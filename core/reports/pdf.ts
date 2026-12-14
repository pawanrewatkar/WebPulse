import fs from "node:fs";
import PDFDocument from "pdfkit";
import { getStorage } from "../storage";
import { loadReportModel, PAGE_STATUS_TEXT, pageName, REVIEW_TEXT, stepsToVerify } from "./model";
import type { Box, Change, Device } from "../types";
import { annotateCrop, annotateFullPage, type AnnotateMark } from "./annotate";
import { friendlyTitle, highlightColor, SEVERITY_MEANING, whatToDo } from "./plain";
import { DEVICE_PROFILES } from "../devices";
import { versionHistoryText } from "../export/screenshots";

const cssW = (device: string) => DEVICE_PROFILES[device as keyof typeof DEVICE_PROFILES]?.viewport.width;

const COLORS: Record<string, string> = { critical: "#b91c1c", high: "#c2410c", medium: "#a16207", low: "#4b5563" };
const MAX_IMAGES = 160;
/** High-resolution images: displayed small in the PDF but stay sharp when zoomed in. */
const FULL_PAGE_PX = 1100;
const CROP_PX = 1400;

/** Unicode-capable system font if available; otherwise fall back to Helvetica with text sanitised to WinAnsi. */
function findFont(): string | null {
  const candidates = [
    process.env.PDF_FONT_PATH,
    "C:\\Windows\\Fonts\\arial.ttf",
    "C:\\Windows\\Fonts\\segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
  ].filter(Boolean) as string[];
  return candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

/** One-line "what does not match" text for the mismatch summary. */
function mismatchLine(c: Change): string {
  const title = friendlyTitle(c);
  if (c.category === "page" || c.category === "visual" || c.category === "structure" || c.category === "responsive") return title;
  if (c.expected && c.actual) return `${title}: "${clip(c.expected, 70)}" -> "${clip(c.actual, 70)}"`;
  if (c.expected || c.actual) return `${title}: "${clip((c.expected ?? c.actual)!, 90)}"`;
  return title;
}

/**
 * PDF report. Without options: the full report (cover, mismatch summary with links, page-wise table,
 * one section per mismatched page). With `page` (+ `device`): the same report for just that page.
 */
export async function buildPdfReport(comparisonId: number, opts: { page?: string; device?: Device; screens?: boolean } = {}): Promise<Buffer> {
  const m = await loadReportModel(comparisonId);
  const single = !!opts.page;
  if (single) {
    const keep = (x: { urlKey: string; device: string }) => x.urlKey === opts.page && (!opts.device || x.device === opts.device);
    m.changes = m.changes.filter(keep);
    m.ignored = m.ignored.filter(keep);
    m.pages = m.pages.filter(keep);
  }
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: `Website change report – ${m.website.name}`, Author: "Website Change Monitor" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const fontPath = findFont();
  if (fontPath) {
    doc.registerFont("body", fontPath);
    doc.font("body");
  } else doc.font("Helvetica");
  const bold = () => (fontPath ? doc.font("body") : doc.font("Helvetica-Bold"));
  const normal = () => (fontPath ? doc.font("body") : doc.font("Helvetica"));
  // Arrows etc. are not in every font; keep output readable everywhere.
  const t = (s: string | null | undefined) => {
    let x = (s ?? "").replace(/→/g, "->").replace(/←/g, "<-").replace(/≤/g, "<=").replace(/≥/g, ">=");
    if (!fontPath) x = x.replace(/[^\x20-\x7e\n\u00a0-\u00ff–—…•’‘“”€]/g, "?");
    return x;
  };
  const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const L = doc.page.margins.left;
  const ensure = (h: number) => {
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
  };

  // Pages with mismatches (only these get a detailed section).
  const groups = new Map<string, Change[]>();
  for (const c of m.changes) {
    const k = `${c.urlKey}|${c.device}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(c);
  }
  const groupList = [...groups.values()];
  const dest = (i: number) => `page-section-${i + 1}`;

  // ---------------- Cover / overall summary
  const s = m.comparison.summary!;
  const baseLabel = `Baseline v${m.baseline.version} (${fmtShort(m.baseline.finishedAt ?? m.baseline.createdAt)})`;
  const curLabel = `Current capture (${fmtShort(m.current.finishedAt ?? m.current.createdAt)})`;
  /** Section heading with a coloured bar. */
  const heading = (text: string, color = "#4f46e5") => {
    ensure(40);
    const y = doc.y;
    doc.rect(L, y, 4, 18).fill(color);
    bold();
    doc.fontSize(13).fillColor("#1e1b4b").text(t(text), L + 10, y + 2, { width: W - 10 });
    normal();
    doc.x = L;
    doc.y = Math.max(doc.y, y + 20);
  };
  const coverTop = doc.y;
  doc.rect(0, 0, doc.page.width, coverTop + 62).fill("#4338ca");
  doc.rect(0, coverTop + 62, doc.page.width, 4).fill("#a5b4fc");
  bold();
  doc.fontSize(21).fillColor("#ffffff").text(opts.screens ? "Screenshot comparison report" : single ? "Page change report" : "Website change report", L, coverTop + 8, { width: W });
  normal();
  doc.fontSize(10).fillColor("#e0e7ff").text(t(`${m.website.name} · ${baseLabel} vs ${curLabel}`), L, coverTop + 36, { width: W });
  doc.x = L;
  doc.y = coverTop + 80;
  const verdictText = s.totalChanges ? `${s.totalChanges} visible change(s) found on ${s.pagesChanged} page view(s)` : "No changes found – every page matches the baseline";
  const vy = doc.y;
  doc.roundedRect(L, vy, W, 26, 5).fill(s.totalChanges ? "#fff7ed" : "#f0fdf4");
  bold();
  doc.fontSize(11.5).fillColor(s.totalChanges ? "#9a3412" : "#166534").text(t(verdictText), L + 10, vy + 7, { width: W - 20 });
  normal();
  doc.x = L;
  doc.y = vy + 36;
  doc.fontSize(11).fillColor("#374151");
  const kv: [string, string][] = [
    ["Website", `${m.website.name} (${m.website.baseUrl})`],
    ...(single && m.pages[0] ? ([["Page", `${m.pages[0].title ?? ""} – ${m.pages[0].url} (${m.pages[0].device})`]] as [string, string][]) : []),
    ["Baseline version", `v${m.baseline.version}${m.baseline.label ? ` – ${m.baseline.label}` : ""}, captured ${fmt(m.baseline.finishedAt ?? m.baseline.createdAt)}`],
    ["Baseline details", versionHistoryText(m.baseline)],
    ["Comparison date", fmt(m.current.finishedAt ?? m.current.createdAt)],
    ...(!single ? ([["Current crawl", `${m.current.status}${m.current.error ? ` – ${m.current.error}` : ""}`]] as [string, string][]) : []),
    ["Devices", single ? m.pages.map((p) => p.device).join(", ") : m.current.devices.join(", ")],
    ["Report generated", fmt(m.generatedAt)],
  ];
  for (const [k, v] of kv) {
    bold();
    doc.fillColor("#111827").text(`${k}: `, { continued: true });
    normal();
    doc.fillColor("#374151").text(t(v));
  }

  if (!single) {
    doc.moveDown();
    heading("Overall change summary");
    doc.moveDown(0.3).fontSize(10);
    table(doc, [
      ["Total changes", String(s.totalChanges), "Critical", String(s.bySeverity.critical ?? 0)],
      ["Ignored changes", String(m.ignored.length), "High", String(s.bySeverity.high ?? 0)],
      ["Page views changed", `${s.pagesChanged} / ${s.pages.length}`, "Medium", String(s.bySeverity.medium ?? 0)],
      ["New pages", String(s.pagesNew), "Low", String(s.bySeverity.low ?? 0)],
      ["Removed (404/410)", String(s.pagesRemoved), "Crawl failures", String(s.pagesFailed)],
    ], [W * 0.3, W * 0.2, W * 0.3, W * 0.2]);
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor("#374151").text(
      t(`By category: ${Object.entries(s.byCategory).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.  By type: ${Object.entries(s.byType).map(([k, v]) => `${k.replace("_", " ")} ${v}`).join(", ") || "none"}.`),
    );
    if (s.pagesFailed) {
      doc.moveDown(0.5).fillColor("#92400e").text(`${s.pagesFailed} page view(s) could not be loaded during the current crawl. They are reported as "crawl failed - not verified" and NOT as removed pages.`);
    }
    const existing = s.existingBrokenLinks ?? [];
    if (existing.length) {
      doc.moveDown(0.5).fillColor("#075985").text(t(`Existing issues (already present in the baseline, not counted as changes): ${existing.length} broken link(s):`));
      for (const l of existing.slice(0, 40)) doc.fontSize(9).text(t(`• ${l.url} -> ${l.status ? `HTTP ${l.status}` : l.error ?? "request failed"}`));
      doc.fontSize(10);
    }
  }

  // ---------------- Mismatch summary (also the table of contents: each page links to its section)
  doc.moveDown();
  ensure(60);
  heading(single ? "What does not match on this page" : "Mismatch summary – what does not match", "#e11d48");
  if (!single) doc.fontSize(8.5).fillColor("#6b7280").text("Click a page name to jump to its detailed section with screenshots.");
  doc.moveDown(0.4);
  if (!groupList.length) doc.fontSize(10).fillColor("#065f46").text("No mismatches – everything matches the baseline.");
  groupList.forEach((list, i) => {
    const first = list[0];
    const ps = m.pages.find((p) => p.urlKey === first.urlKey && p.device === first.device);
    ensure(48);
    const y0 = doc.y;
    doc.rect(L, y0, W, 1).fill("#e0e7ff");
    doc.y = y0 + 5;
    bold();
    doc.fontSize(10.5).fillColor("#3730a3").text(t(`${i + 1}. ${pageName(first)}`), L, doc.y, { goTo: dest(i), continued: true });
    normal();
    doc.fillColor("#6b7280").fontSize(9).text(t(`   ${first.device} · ${ps ? PAGE_STATUS_TEXT[ps.status] : ""} · ${list.length} mismatch(es)`));
    doc.fontSize(8.5).fillColor("#2563eb").text(first.url, { link: first.url, underline: true });
    doc.fontSize(9).fillColor("#111827");
    for (const c of list.slice(0, 25)) {
      ensure(14);
      doc.fillColor(COLORS[c.severity]).text(t(`• [${c.severity}] `), L + 10, doc.y, { continued: true, width: W - 10 });
      doc.fillColor("#111827").text(t(mismatchLine(c)));
    }
    if (list.length > 25) doc.fillColor("#6b7280").text(t(`… and ${list.length - 25} more (see the page section)`), L + 10);
    doc.x = L;
    doc.moveDown(0.5);
  });

  // ---------------- Page-wise status table (all pages)
  if (!single) {
    doc.moveDown();
    ensure(60);
    heading("Page-wise summary (all pages)", "#0891b2");
    doc.moveDown(0.3).fontSize(9);
    table(doc, [["Page", "Device", "Status", "Changes", "Crit/High"], ...m.pages.map((p) => [t(`${p.title ?? ""}\n${p.url}`), p.device, PAGE_STATUS_TEXT[p.status] ?? p.status, String(p.changeCount), `${p.bySeverity.critical ?? 0}/${p.bySeverity.high ?? 0}`])], [W * 0.5, W * 0.1, W * 0.2, W * 0.1, W * 0.1], true);
  }

  // ---------------- Detailed section per mismatched page
  const storage = getStorage();
  let images = 0;
  let n = 0;
  const colW = (W - 10) / 2;
  /** Draws two images side by side (either may be missing → placeholder text) and moves doc.y below them. */
  const drawPair = (bufs: Array<Buffer | null>, labels: [string, string], maxH: number, missing: [string, string]) => {
    ensure(Math.min(maxH, 200) + 24);
    const y = doc.y + 2;
    doc.fontSize(8).fillColor("#6b7280");
    doc.text(labels[0], L, y, { width: colW });
    doc.text(labels[1], L + colW + 10, y, { width: colW });
    const iy = y + 11;
    let h = 40;
    bufs.forEach((buf, i) => {
      const x = L + i * (colW + 10);
      if (!buf) {
        doc.rect(x, iy, colW, 40).fillAndStroke("#fffbeb", "#fcd34d");
        doc.fillColor("#92400e").fontSize(8).text(t(missing[i]), x + 6, iy + 12, { width: colW - 12 });
        return;
      }
      const opened = (doc as any).openImage(buf);
      const scale = Math.min(colW / opened.width, maxH / opened.height, 1);
      doc.image(opened, x, iy, { width: opened.width * scale, height: opened.height * scale });
      doc.rect(x, iy, opened.width * scale, opened.height * scale).lineWidth(0.5).strokeColor("#d1d5db").stroke();
      h = Math.max(h, opened.height * scale);
      images++;
    });
    doc.x = L;
    doc.y = iy + h + 8;
  };
  const read = async (k: string | null | undefined) => (k && (await storage.exists(k)) ? storage.read(k) : null);

  // Screenshot report: every page (changed or not), whole page baseline | current side by side.
  if (opts.screens) {
    const repo = (await import("../db")).getRepo();
    const [bp, cp] = await Promise.all([repo.listPages(m.baseline.id), repo.listPages(m.current.id)]);
    const find = (list: typeof bp, p: { urlKey: string; device: string }) => list.find((x) => x.urlKey === p.urlKey && x.device === p.device);
    for (const [pi, p] of m.pages.entries()) {
      const b = find(bp, p), c = find(cp, p);
      if (!b?.screenshotPath && !c?.screenshotPath) continue;
      doc.addPage();
      const top = doc.y;
      const changed = p.changeCount > 0;
      doc.rect(L, top, W, 46).fill(changed ? "#fff7ed" : "#f0fdf4");
      doc.rect(L, top, 4, 46).fill(changed ? "#ea580c" : "#16a34a");
      bold();
      doc.fontSize(12).fillColor("#1e1b4b").text(t(`${pi + 1}. ${p.title ?? p.url}`), L + 12, top + 6, { width: W - 20 });
      normal();
      doc.fontSize(8.5).fillColor("#2563eb").text(p.url, L + 12, top + 22, { width: W - 20, link: p.url, underline: true });
      doc.fontSize(8.5).fillColor(changed ? "#9a3412" : "#166534").text(t(`${p.device} · ${PAGE_STATUS_TEXT[p.status] ?? p.status}${changed ? ` · ${p.changeCount} change(s)` : " · no changes"}`), L + 12, top + 33, { width: W - 20 });
      doc.x = L;
      doc.y = top + 54;
      const marks = m.changes.filter((x) => x.urlKey === p.urlKey && x.device === p.device);
      const mk = (side: "b" | "a"): AnnotateMark[] =>
        marks.flatMap((x) => (x.category === "visual" ? (x.evidence.regions ?? []).map((r) => ({ box: [r.x, r.y, r.width, r.height] as Box, color: highlightColor(x) })) : [side === "b" ? x.evidence.beforeBox : x.evidence.afterBox].filter((bx): bx is Box => !!bx).map((box) => ({ box, color: highlightColor(x) }))));
      const [bs, cs] = await Promise.all([read(b?.screenshotPath), read(c?.screenshotPath)]);
      if (images < MAX_IMAGES)
        drawPair(
          [bs ? await annotateFullPage(bs, mk("b"), FULL_PAGE_PX, 6000, cssW(p.device)) : null, cs ? await annotateFullPage(cs, mk("a"), FULL_PAGE_PX, 6000, cssW(p.device)) : null],
          [baseLabel, curLabel],
          640,
          ["No baseline screenshot", "No current screenshot"],
        );
    }
  }

  for (const [gi, list] of (opts.screens ? [] : groupList).entries()) {
    doc.addPage();
    doc.addNamedDestination(dest(gi));
    const first = list[0];
    const ps = m.pages.find((p) => p.urlKey === first.urlKey && p.device === first.device);
    const numbers = new Map(list.map((c, i) => [c.id, n + i + 1]));

    // Header band: page name, full URL (clickable), device and status.
    const bandTop = doc.y;
    const bandH = 54;
    doc.rect(L, bandTop, W, bandH).fill("#4338ca");
    bold();
    doc.fontSize(13).fillColor("#ffffff").text(t(`${single ? "" : `${gi + 1}. `}${pageName(first)}`), L + 10, bandTop + 7, { width: W - 20 });
    normal();
    doc.fontSize(9).fillColor("#c7d2fe").text(first.url, L + 10, bandTop + 24, { width: W - 20, link: first.url, underline: true });
    doc.fontSize(8.5).fillColor("#e0e7ff").text(t(`Device: ${first.device} · Status: ${ps ? PAGE_STATUS_TEXT[ps.status] : "-"} · ${list.length} mismatch(es)`), L + 10, bandTop + 38, { width: W - 20 });
    doc.x = L;
    doc.y = bandTop + bandH + 8;

    // Whole page before | now with every change outlined and numbered.
    const [beforeShot, nowShot] = await Promise.all([read(first.evidence.baselineScreenshot), read(first.evidence.currentScreenshot)]);
    if ((beforeShot || nowShot) && images < MAX_IMAGES) {
      const bMarks: AnnotateMark[] = [];
      const aMarks: AnnotateMark[] = [];
      for (const c of list) {
        const label = `#${numbers.get(c.id)}`;
        const color = highlightColor(c);
        if (c.category === "visual") for (const r of c.evidence.regions ?? []) {
          bMarks.push({ box: [r.x, r.y, r.width, r.height], color, label });
          aMarks.push({ box: [r.x, r.y, r.width, r.height], color, label });
        } else {
          if (c.evidence.beforeBox) bMarks.push({ box: c.evidence.beforeBox, color, label });
          if (c.evidence.afterBox) aMarks.push({ box: c.evidence.afterBox, color, label });
        }
      }
      doc.fontSize(8.5).fillColor("#374151").text("Whole page – red boxes: changed or missing, green boxes: new. Numbers match the mismatches listed below. Zoom in for detail.");
      drawPair(
        [
          beforeShot ? await annotateFullPage(beforeShot, bMarks, FULL_PAGE_PX, 6000, cssW(first.device)) : null,
          nowShot ? await annotateFullPage(nowShot, aMarks, FULL_PAGE_PX, 6000, cssW(first.device)) : null,
        ],
        [baseLabel, curLabel],
        560,
        ["No baseline screenshot", "No current screenshot – the page could not be loaded during the latest check"],
      );
    }

    for (const c of list) {
      n++;
      ensure(110);
      doc.moveDown(0.3);
      bold();
      doc.fontSize(11).fillColor(COLORS[c.severity]).text(t(`#${n}  ${c.severity.toUpperCase()}  `), { continued: true });
      doc.fillColor("#111827").text(t(friendlyTitle(c)));
      normal();
      doc.fontSize(9).fillColor("#4b5563").text(t(c.description));
      doc.fontSize(7.5).fillColor("#6b7280").text(t(SEVERITY_MEANING[c.severity]));
      doc.fontSize(8.5).fillColor("#374151");
      const line = (label: string, value: string | null | undefined, color = "#374151") => {
        if (!value) return;
        ensure(24);
        bold();
        doc.fillColor("#111827").text(`${label}: `, { continued: true });
        normal();
        doc.fillColor(color).text(t(clip(value, 700)));
      };

      // Close-up before / now with the changed area outlined.
      if (images < MAX_IMAGES) {
        const ev = c.evidence;
        const color = highlightColor(c);
        let pair: Array<Buffer | null> | null = null;
        if (c.category === "visual" && ev.regions?.length && (beforeShot || nowShot)) {
          const boxes = ev.regions.map((r) => [r.x, r.y, r.width, r.height] as Box);
          const marks = boxes.map((box) => ({ box, color }));
          pair = [beforeShot ? await annotateCrop(beforeShot, boxes[0], marks, CROP_PX, cssW(c.device)) : null, nowShot ? await annotateCrop(nowShot, boxes[0], marks, CROP_PX, cssW(c.device)) : null];
        } else if ((ev.beforeBox || ev.afterBox) && (beforeShot || nowShot)) {
          const bFocus = ev.beforeBox ?? ev.afterBox ?? null;
          const aFocus = ev.afterBox ?? ev.beforeBox ?? null;
          pair = [
            // New items have no position on the old page → "Not on the page before" placeholder instead of unrelated content.
            beforeShot && ev.beforeBox ? await annotateCrop(beforeShot, bFocus, ev.beforeBox ? [{ box: ev.beforeBox, color, label: c.changeType === "removed" ? "missing now" : undefined }] : [], CROP_PX, cssW(c.device)) : null,
            nowShot ? await annotateCrop(nowShot, aFocus, ev.afterBox ? [{ box: ev.afterBox, color, label: c.changeType === "added" ? "new" : undefined }] : [], CROP_PX, cssW(c.device)) : null,
          ];
        } else if (ev.baselineCrop || ev.currentCrop) {
          pair = await Promise.all([read(ev.baselineCrop), read(ev.currentCrop)]);
        }
        if (pair && (pair[0] || pair[1])) drawPair(pair, [baseLabel, curLabel], 200, ["Not on the page before", "Not on the page now"]);
      }

      line("Was (baseline)", c.expected);
      line("Now (current)", c.actual);
      line("What to do", whatToDo(c), "#075985");
      line("Steps to verify", "\n" + stepsToVerify(c));
      line("Review status", REVIEW_TEXT[c.reviewStatus] + (c.reviewNote ? ` – ${c.reviewNote}` : ""));
      const refs = [c.evidence.baselineScreenshot && `baseline: ${c.evidence.baselineScreenshot}`, c.evidence.currentScreenshot && `current: ${c.evidence.currentScreenshot}`, c.evidence.diffImage && `diff: ${c.evidence.diffImage}`].filter(Boolean).join("  |  ");
      if (refs) {
        doc.fontSize(7).fillColor("#9ca3af").text(t(`Technical reference – evidence files: ${refs}`));
      }
      doc.moveDown(0.5);
      doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(0.3).strokeColor("#e5e7eb").stroke();
      doc.moveDown(0.3);
    }
  }

  // Footer with page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.fontSize(7.5).fillColor("#9ca3af");
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.text(t(`${m.website.name} · compared ${fmt(m.current.finishedAt ?? m.current.createdAt)} vs baseline v${m.baseline.version} · page ${i + 1} of ${range.count}`), L, doc.page.height - 25, { width: W, align: "center" });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}

function fmtShort(iso: string) {
  return new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
function fmt(iso: string) {
  return new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** Simple wrapped-text table. */
function table(doc: PDFKit.PDFDocument, rows: string[][], widths: number[], headerRow = false) {
  const x0 = doc.page.margins.left;
  rows.forEach((row, ri) => {
    const heights = row.map((cell, i) => doc.heightOfString(cell, { width: widths[i] - 8 }));
    const h = Math.max(...heights) + 6;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
    const y = doc.y;
    const total = widths.reduce((a, b) => a + b, 0);
    if (headerRow && ri === 0) doc.rect(x0, y, total, h).fill("#e0e7ff");
    else if (ri % 2 === 1) doc.rect(x0, y, total, h).fill("#f8fafc");
    let x = x0;
    row.forEach((cell, i) => {
      const color = headerRow && ri === 0 ? "#3730a3" : /^Changed|^Removed|^HTTP error/.test(cell) ? "#c2410c" : /^Unchanged/.test(cell) ? "#15803d" : "#111827";
      doc.fillColor(color).text(cell, x + 4, y + 3, { width: widths[i] - 8 });
      x += widths[i];
    });
    doc.moveTo(x0, y + h).lineTo(x, y + h).lineWidth(0.3).strokeColor("#e5e7eb").stroke();
    doc.y = y + h;
    doc.x = x0;
  });
}
