import ExcelJS from "exceljs";
import { getStorage } from "../storage";
import { loadReportModel, PAGE_STATUS_TEXT, pageName, REVIEW_TEXT, type ReportModel } from "./model";
import { friendlyTitle, whatToDo } from "./plain";
import type { Change } from "../types";
import { versionHistoryText } from "../export/screenshots";

const SEVERITY_FILL: Record<string, string> = { critical: "FFFEE2E2", high: "FFFFEDD5", medium: "FFFEF9C3", low: "FFF1F5F9" };
const SEVERITY_FONT: Record<string, string> = { critical: "FFB91C1C", high: "FFC2410C", medium: "FFA16207", low: "FF475569" };
const STATUS_FILL: Record<string, string> = { unchanged: "FFDCFCE7", changed: "FFFEF3C7", new_page: "FFE0F2FE", removed: "FFFEE2E2", http_error: "FFFFEDD5", crawl_failed: "FFF1F5F9", not_checked: "FFF1F5F9" };
const line = (argb: string) => ({ style: "thin" as const, color: { argb } });
const BORDER: Partial<ExcelJS.Borders> = { top: line("FFCBD5E1"), bottom: line("FFCBD5E1"), left: line("FFCBD5E1"), right: line("FFCBD5E1") };
const fill = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

/** Table look: borders on every cell of every filled row, zebra rows, and row heights that show all text. */
function fitRows(ws: ExcelJS.Worksheet, from = 2, zebra = true) {
  const widths = (ws.columns ?? []).map((c) => c.width ?? 12);
  const cols = ws.columnCount;
  for (let r = from; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    if (!row.hasValues) continue; // blank spacer rows stay without lines
    for (let c = 1; c <= cols; c++) {
      const cell = row.getCell(c);
      cell.border = BORDER;
      if (zebra && r % 2 === 1 && (!cell.fill || (cell.fill as ExcelJS.FillPattern).pattern !== "solid")) cell.fill = fill("FFF8FAFC");
    }
    let lines = 1;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      cell.alignment = { vertical: "top", wrapText: true, ...(cell.alignment ?? {}) };
      const text = typeof cell.value === "object" && cell.value && "text" in cell.value ? String(cell.value.text) : String(cell.value ?? "");
      const per = Math.max(1, Math.floor((widths[col - 1] ?? 12) * 1.1));
      lines = Math.max(lines, text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / per)), 0));
    });
    if (!row.height || row.height < lines * 15) row.height = Math.min(409, Math.max(18, lines * 15));
  }
}
const MAX_EMBEDDED_IMAGES = 200;

/**
 * Builds the Excel report. `appOrigin` (e.g. http://localhost:3000) turns evidence references into
 * clickable links; storage keys are always included so evidence can be located on disk.
 */
export async function buildExcelReport(comparisonId: number, appOrigin?: string): Promise<Buffer> {
  const m = await loadReportModel(comparisonId);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Website Change Monitor";
  wb.created = new Date();

  summarySheet(wb, m);
  pagesSheet(wb, m);
  if (m.changes.length) await changesSheet(wb, "Changes", m.changes, m, appOrigin, true); // no changes → no Changes tab
  if (m.ignored.length) await changesSheet(wb, "Ignored changes", m.ignored, m, appOrigin, false);
  const existing = m.comparison.summary?.existingBrokenLinks ?? [];
  if (existing.length) {
    const ws = wb.addWorksheet("Existing issues");
    ws.columns = [
      { header: "Broken link (already broken in baseline)", key: "url", width: 80 },
      { header: "Result", key: "status", width: 20 },
    ];
    for (const l of existing) ws.addRow({ url: l.url, status: l.status ? `HTTP ${l.status}` : l.error ?? "request failed" });
    header(ws);
    fitRows(ws);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

function header(ws: ExcelJS.Worksheet) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FF3730A3" } };
  row.height = 30;
  row.eachCell((c) => {
    c.fill = fill("FFE0E7FF");
    c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    c.border = { top: line("FF818CF8"), left: line("FF818CF8"), right: line("FF818CF8"), bottom: { style: "medium", color: { argb: "FF6366F1" } } };
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
}

function summarySheet(wb: ExcelJS.Workbook, m: ReportModel) {
  const ws = wb.addWorksheet("Summary");
  ws.columns = [{ width: 34 }, { width: 70 }];
  const s = m.comparison.summary!;
  const rows: [string, string | number][] = [
    ["Website", m.website.name],
    ["Base URL", m.website.baseUrl],
    ["Baseline version", `v${m.baseline.version}${m.baseline.label ? ` – ${m.baseline.label}` : ""}`],
    ["Baseline details", versionHistoryText(m.baseline)],
    ["Baseline captured", m.baseline.finishedAt ?? m.baseline.createdAt],
    ["Comparison date (current crawl)", m.current.finishedAt ?? m.current.createdAt],
    ...(m.current.status !== "completed" ? [["Current crawl status", `${m.current.status}${m.current.error ? ` – ${m.current.error}` : ""}`] as [string, string]] : []),
    ["Devices", m.current.devices.join(", ")],
    ["Report generated", m.generatedAt],
    ["", ""],
    ["Total changes (not ignored)", s.totalChanges],
    ...(m.ignored.length ? [["Ignored changes", m.ignored.length] as [string, number]] : []),
    ["Critical", s.bySeverity.critical ?? 0],
    ["High", s.bySeverity.high ?? 0],
    ["Medium", s.bySeverity.medium ?? 0],
    ["Low", s.bySeverity.low ?? 0],
    ["", ""],
    ["Page views compared", s.pagesCompared],
    ["Page views changed", s.pagesChanged],
    ["Page views unchanged", s.pagesUnchanged],
    ["New pages", s.pagesNew],
    ["Removed pages (HTTP 404/410)", s.pagesRemoved],
    ["Crawl failures (NOT verified, not reported as removed)", s.pagesFailed],
    ...(s.pagesNotChecked ? [["Not checked", s.pagesNotChecked] as [string, number]] : []),
  ];
  const title = ws.addRow(["Website change report", ""]);
  ws.mergeCells(title.number, 1, title.number, 2);
  title.font = { bold: true, size: 16, color: { argb: "FF3730A3" } };
  title.height = 30;
  title.getCell(1).fill = fill("FFEEF2FF");
  title.getCell(1).alignment = { vertical: "middle", indent: 1 };
  const verdict = ws.addRow([s.totalChanges ? `${s.totalChanges} visible change(s) found on ${s.pagesChanged} page view(s)` : "No changes found – every page matches the baseline", ""]);
  ws.mergeCells(verdict.number, 1, verdict.number, 2);
  verdict.font = { bold: true, size: 12, color: { argb: s.totalChanges ? "FF9A3412" : "FF166534" } };
  verdict.getCell(1).fill = fill(s.totalChanges ? "FFFFF7ED" : "FFF0FDF4");
  verdict.height = 24;
  verdict.getCell(1).alignment = { vertical: "middle", indent: 1 };
  ws.addRow([]);
  const sevRow: Record<string, string> = { Critical: "critical", High: "high", Medium: "medium", Low: "low" };
  for (const r of rows) {
    const row = ws.addRow(r);
    if (!r[0]) continue;
    row.getCell(1).font = { bold: true, color: { argb: "FF334155" } };
    row.getCell(1).fill = fill("FFF8FAFC");
    const sev = sevRow[r[0]];
    if (sev && Number(r[1]) > 0) {
      row.getCell(2).fill = fill(SEVERITY_FILL[sev]);
      row.getCell(2).font = { bold: true, color: { argb: SEVERITY_FONT[sev] } };
    }
    row.getCell(2).alignment = { horizontal: "left", vertical: "top", wrapText: true };
  }
  ws.addRow([]);
  const note = ws.addRow(["Note", "Pages that failed to load are reported as 'Crawl failed – not verified'. They were not confirmed as removed. All results come from an actual crawl; no result is inferred."]);
  note.getCell(1).font = { bold: true, color: { argb: "FF075985" } };
  note.getCell(2).fill = fill("FFF0F9FF");
  fitRows(ws, 1, false);
}

function pagesSheet(wb: ExcelJS.Workbook, m: ReportModel) {
  const ws = wb.addWorksheet("Pages");
  ws.columns = [
    { header: "Page name", key: "title", width: 34 },
    { header: "URL", key: "url", width: 50 },
    { header: "Device", key: "device", width: 10 },
    { header: "Result", key: "status", width: 26 },
    { header: "Changes", key: "count", width: 10 },
    { header: "Severity", key: "severity", width: 24 },
    ...(m.pages.some((p) => p.note) ? [{ header: "Note", key: "note", width: 50 }] : []), // only when a page has one
  ];
  for (const p of m.pages) {
    ws.addRow({
      title: p.title ?? new URL(p.url).pathname,
      url: p.url,
      device: p.device,
      status: PAGE_STATUS_TEXT[p.status] ?? p.status,
      count: p.changeCount,
      severity: (["critical", "high", "medium", "low"] as const).filter((k) => p.bySeverity[k]).map((k) => `${p.bySeverity[k]} ${k}`).join(", "),
      note: p.note ?? "",
    });
    const row = ws.lastRow!;
    row.getCell("status").fill = fill(STATUS_FILL[p.status] ?? "FFF1F5F9");
    row.getCell("status").font = { bold: true };
    row.getCell("url").value = { text: p.url, hyperlink: p.url };
    row.getCell("url").font = { color: { argb: "FF2563EB" }, underline: true };
    for (const k of ["device", "count"]) row.getCell(k).alignment = { horizontal: "center", vertical: "top" };
  }
  header(ws);
  fitRows(ws);
}

async function changesSheet(wb: ExcelJS.Workbook, name: string, changes: Change[], m: ReportModel, origin: string | undefined, embed: boolean) {
  const ws = wb.addWorksheet(name);
  ws.columns = [
    { header: "#", key: "n", width: 6 },
    { header: "Page name", key: "page", width: 26 },
    { header: "URL", key: "url", width: 40 },
    { header: "Device", key: "device", width: 9 },
    { header: "Change", key: "title", width: 34 },
    { header: "Severity", key: "severity", width: 10 },
    { header: "Details", key: "description", width: 50 },
    { header: "Baseline (was)", key: "expected", width: 36 },
    { header: "Latest check (now)", key: "actual", width: 36 },
    { header: "Baseline picture", key: "before", width: 36 },
    { header: "Latest picture", key: "after", width: 36 },
    { header: "What to do", key: "todo", width: 40 },
    { header: "Review status", key: "review", width: 16 },
  ];
  header(ws);
  const storage = getStorage();
  const link = (key: string | null | undefined) => (key ? (origin ? `${origin}/api/files/${key}` : key) : "");
  let embedded = 0;
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const row = ws.addRow({
      n: i + 1,
      page: pageName(c),
      url: c.url,
      device: c.device,
      title: friendlyTitle(c),
      severity: c.severity,
      // Pixel-region lists of visual changes are not useful to read; other details (e.g. form fields) are.
      description: c.description + (c.category !== "visual" && c.evidence.details?.length ? `\n${c.evidence.details.slice(0, 15).join("\n")}` : ""),
      expected: c.expected ?? "",
      actual: c.actual ?? "",
      before: !embed && c.evidence.baselineCrop ? link(c.evidence.baselineCrop) : "",
      after: !embed && c.evidence.currentCrop ? link(c.evidence.currentCrop) : "",
      todo: whatToDo(c),
      review: REVIEW_TEXT[c.reviewStatus] + (c.autoIgnored ? " (ignore rule)" : "") + (c.reviewNote ? `\n${c.reviewNote}` : ""),
    });
    row.alignment = { vertical: "top", wrapText: true };
    row.getCell("severity").fill = fill(SEVERITY_FILL[c.severity]);
    row.getCell("severity").font = { bold: true, color: { argb: SEVERITY_FONT[c.severity] } };
    row.getCell("url").value = { text: c.url, hyperlink: c.url };
    row.getCell("url").font = { color: { argb: "FF2563EB" }, underline: true };
    row.getCell("expected").fill = fill("FFFEF2F2");
    row.getCell("actual").fill = fill("FFF0FDF4");

    // Embed evidence crops directly in the sheet (bounded to keep the file size reasonable).
    if (embed && embedded < MAX_EMBEDDED_IMAGES && (c.evidence.baselineCrop || c.evidence.currentCrop)) {
      let placed = false;
      for (const [key, col] of [[c.evidence.baselineCrop, 9], [c.evidence.currentCrop, 10]] as const) {
        if (!key || !(await storage.exists(key))) continue;
        const buf = await storage.read(key);
        const id = wb.addImage({ buffer: buf as unknown as ExcelJS.Buffer, extension: "jpeg" });
        ws.addImage(id, { tl: { col, row: row.number - 1 + 0.1 }, ext: { width: 240, height: 120 }, editAs: "oneCell" });
        embedded++;
        placed = true;
      }
      if (placed) row.height = 100;
    }
  }
  fitRows(ws);
}
