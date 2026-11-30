import archiver from "archiver";
import ExcelJS from "exceljs";
import sharp from "sharp";
import { PassThrough, type Readable } from "node:stream";
import { getRepo } from "../db";
import { getStorage } from "../storage";
import { DEVICE_PROFILES, pixelScale } from "../devices";
import type { CrawlRun, Device, PageCapture, Website } from "../types";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** File/folder-name safe text for Windows, macOS and Linux. */
export function safeName(s: string, max = 70): string {
  const cleaned = s
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return (cleaned.slice(0, max).trim() || "page").replace(/[. ]+$/, "");
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
}

/** "Updated from v2: 3 updated, 1 added – note" for partial versions, "Full capture" otherwise. */
export function versionHistoryText(run: CrawlRun): string {
  if (!run.updateInfo) return `Full capture of the website${run.label && !/^Baseline v\d+$/.test(run.label) ? ` – ${run.label}` : ""}`;
  const i = run.updateInfo;
  const parts = [
    i.updated.length && `${i.updated.length} updated`,
    i.added.length && `${i.added.length} added`,
    i.removed.length && `${i.removed.length} removed`,
    i.kept.length && `${i.kept.length} could not be captured (previous kept)`,
  ].filter(Boolean);
  return `Updated from v${i.basedOnVersion}: ${parts.join(", ") || "no page changes"}${run.note ? ` – “${run.note}”` : ""}`;
}

export function runLabel(run: CrawlRun): string {
  if (run.kind === "baseline") return `Baseline v${run.version}`;
  return run.kind === "comparison" ? "Comparison check" : "Manual capture";
}

/** Readable page name: "Home – Site name" for the home page, otherwise the first part of the page title (or the URL path). */
export function pageDisplayName(title: string | null, url: string): string {
  let path = "/";
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep */
  }
  const firstPart = (title ?? "").split(/\s[|–—-]\s/)[0].trim();
  if (path === "/" || path === "") return firstPart ? `Home – ${firstPart}` : "Home";
  if (firstPart) return firstPart;
  const seg = path.split("/").filter(Boolean).pop() ?? path;
  return decodeURIComponent(seg).replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Adds a proof band above a screenshot: URL, device, capture time and project/version, so the image
 * keeps its provenance when copied on its own. The stored original is not modified.
 */
export async function bandedScreenshot(
  png: Buffer,
  info: { url: string; device: Device; capturedAt: string; project: string; version: string },
): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const W = meta.width!;
  const H = meta.height!;
  const k = pixelScale(W, info.device);
  const bandH = Math.round(64 * k);
  const pad = Math.round(16 * k);
  const profile = DEVICE_PROFILES[info.device];
  const maxChars = Math.floor((W - pad * 2) / (9 * k));
  const url = info.url.length > maxChars ? info.url.slice(0, maxChars - 1) + "…" : info.url;
  const line2 = `${profile.label}${k > 1 ? ` · ${k}× resolution` : ""} · captured ${new Date(info.capturedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} · ${info.project} – ${info.version}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${bandH}">
  <rect width="100%" height="100%" fill="#1e1b4b"/>
  <text x="${pad}" y="${Math.round(27 * k)}" font-family="Arial, Helvetica, sans-serif" font-size="${Math.round(17 * k)}" font-weight="bold" fill="#ffffff">${esc(url)}</text>
  <text x="${pad}" y="${Math.round(50 * k)}" font-family="Arial, Helvetica, sans-serif" font-size="${Math.round(13 * k)}" fill="#c7d2fe">${esc(line2.slice(0, Math.floor((W - pad * 2) / (7 * k))))}</text>
</svg>`;
  return sharp({ create: { width: W, height: H + bandH, channels: 3, background: "#ffffff" } })
    .composite([
      { input: Buffer.from(svg), top: 0, left: 0 },
      { input: png, top: bandH, left: 0 },
    ])
    .png({ compressionLevel: 6 })
    .toBuffer();
}

interface ExportPage {
  folder: string;
  name: string;
  url: string;
  captures: PageCapture[];
}

/** Groups the run's captures per URL and assigns numbered, unique folder names (home page first). */
export function planFolders(pages: PageCapture[]): ExportPage[] {
  const byUrl = new Map<string, PageCapture[]>();
  for (const p of pages) {
    if (!byUrl.has(p.urlKey)) byUrl.set(p.urlKey, []);
    byUrl.get(p.urlKey)!.push(p);
  }
  const pathOf = (u: string) => {
    try {
      return new URL(u).pathname + new URL(u).search;
    } catch {
      return u;
    }
  };
  const entries = [...byUrl.entries()].sort(([a], [b]) => {
    const pa = pathOf(a);
    const pb = pathOf(b);
    if (pa === "/") return -1;
    if (pb === "/") return 1;
    return pa.localeCompare(pb);
  });
  const width = String(entries.length).length < 2 ? 2 : String(entries.length).length;
  const used = new Set<string>();
  return entries.map(([urlKey, caps], i) => {
    const title = caps.find((c) => c.title)?.title ?? null;
    const name = pageDisplayName(title, urlKey);
    let folder = `${String(i + 1).padStart(width, "0")} ${safeName(name, 60)}`;
    let n = 2;
    while (used.has(folder.toLowerCase())) folder = `${String(i + 1).padStart(width, "0")} ${safeName(name, 55)} (${n++})`;
    used.add(folder.toLowerCase());
    caps.sort((a, b) => a.device.localeCompare(b.device));
    return { folder, name, url: caps[0].url, captures: caps };
  });
}

function pageInfoText(p: ExportPage, website: Website, run: CrawlRun): string {
  const lines = [
    `Page name:    ${p.name}`,
    `URL:          ${p.url}`,
    `Website:      ${website.name} (${website.baseUrl})`,
    `Version:      ${runLabel(run)}`,
    "",
  ];
  for (const c of p.captures) {
    const k = pixelScale(c.screenshotWidth, c.device);
    lines.push(`[${DEVICE_PROFILES[c.device].label}]`);
    lines.push(`  Captured:    ${new Date(c.capturedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" })}`);
    lines.push(`  HTTP status: ${c.httpStatus ?? "-"}`);
    if (c.finalUrl && c.finalUrl !== c.url) lines.push(`  Final URL:   ${c.finalUrl}`);
    lines.push(`  Page title:  ${c.title ?? "-"}`);
    lines.push(
      c.screenshotPath
        ? `  Screenshot:  ${c.device}.png (${c.screenshotWidth}×${c.screenshotHeight} px${k > 1 ? `, ${k}× resolution` : ""}; with a header band showing the URL and capture time)`
        : `  Screenshot:  not available – ${c.error ?? "the page could not be captured"}`,
    );
    lines.push("");
  }
  return lines.join("\r\n");
}

async function indexWorkbook(plan: ExportPage[], website: Website, run: CrawlRun): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Pages");
  ws.columns = [
    { header: "#", key: "n", width: 6 },
    { header: "Page name", key: "name", width: 40 },
    { header: "URL", key: "url", width: 60 },
    { header: "Device", key: "device", width: 12 },
    { header: "HTTP status", key: "status", width: 12 },
    { header: "Captured", key: "captured", width: 22 },
    { header: "File", key: "file", width: 50 },
  ];
  ws.getRow(1).font = { bold: true };
  plan.forEach((p, i) => {
    for (const c of p.captures) {
      const row = ws.addRow({
        n: i + 1,
        name: p.name,
        url: p.url,
        device: c.device,
        status: c.httpStatus ?? (c.status === "failed" ? "failed" : "-"),
        captured: new Date(c.capturedAt).toLocaleString("en-GB"),
        file: c.screenshotPath ? `${p.folder}/${c.device}.png` : `not captured – ${c.error ?? ""}`,
      });
      row.getCell("url").value = { text: p.url, hyperlink: p.url };
      if (c.screenshotPath) row.getCell("file").value = { text: `${p.folder}/${c.device}.png`, hyperlink: `${p.folder}/${c.device}.png` };
    }
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const info = wb.addWorksheet("About");
  info.addRows([["Website", website.name], ["Base URL", website.baseUrl], ["Version", runLabel(run)], ["Version details", versionHistoryText(run)], ["Captured", run.finishedAt ?? run.createdAt], ["Pages", plan.length]]);
  if (run.updateInfo) {
    for (const u of run.updateInfo.updated) info.addRow(["Updated page", u]);
    for (const u of run.updateInfo.added) info.addRow(["Added page", u]);
    for (const u of run.updateInfo.removed) info.addRow(["Removed page", u]);
  }
  info.getColumn(1).width = 14;
  info.getColumn(2).width = 60;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function indexHtml(plan: ExportPage[], website: Website, run: CrawlRun): string {
  const rows = plan
    .map((p, i) =>
      p.captures
        .map(
          (c) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td><a href="${esc(p.url)}">${esc(p.url)}</a></td><td>${c.device}</td><td>${c.httpStatus ?? (c.status === "failed" ? "failed" : "-")}</td><td>${esc(new Date(c.capturedAt).toLocaleString("en-GB"))}</td><td>${c.screenshotPath ? `<a href="${encodeURI(`${p.folder}/${c.device}.png`)}">${esc(`${p.folder}/${c.device}.png`)}</a>` : "not captured"}</td></tr>`,
        )
        .join(""),
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(website.name)} – ${esc(runLabel(run))}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;margin:24px;color:#111}h1{font-size:20px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eef2ff}a{color:#4338ca}</style></head>
<body><h1>${esc(website.name)} – ${esc(runLabel(run))}</h1><p>${esc(website.baseUrl)} · captured ${esc(new Date(run.finishedAt ?? run.createdAt).toLocaleString("en-GB"))} · ${plan.length} page(s)</p><p><strong>Version details:</strong> ${esc(versionHistoryText(run))}</p>
<table><thead><tr><th>#</th><th>Page name</th><th>URL</th><th>Device</th><th>HTTP</th><th>Captured</th><th>Screenshot</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`;
}

/** Streams a ZIP with one folder per page (screenshots with proof band + page-info.txt) and an index. */
export async function exportRunZip(runId: number): Promise<{ fileName: string; stream: Readable }> {
  const repo = getRepo();
  const run = await repo.getRun(runId);
  if (!run) throw new Error("Capture not found");
  const website = await repo.getWebsite(run.websiteId);
  if (!website) throw new Error("Website not found");
  const pages = await repo.listPages(runId);
  const plan = planFolders(pages);
  const root = safeName(`${website.name} – ${runLabel(run)} – ${fmtDateTime(run.finishedAt ?? run.createdAt)}`, 120);
  const storage = getStorage();

  const out = new PassThrough();
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("warning", () => {});
  archive.on("error", (e) => out.destroy(e));
  archive.pipe(out);

  // Build entries in the background; await each entry so only one large image is in memory at a time.
  void (async () => {
    try {
      const add = (data: Buffer | string, name: string, store = false) =>
        new Promise<void>((resolve) => {
          archive.once("entry", () => resolve());
          archive.append(data, { name: `${root}/${name}`, store });
        });
      await add(await indexWorkbook(plan, website, run), "00 Index – all pages and URLs.xlsx");
      await add(indexHtml(plan, website, run), "00 Index – all pages and URLs.html");
      for (const p of plan) {
        await add(pageInfoText(p, website, run), `${p.folder}/page-info.txt`);
        for (const c of p.captures) {
          if (!c.screenshotPath || !(await storage.exists(c.screenshotPath))) continue;
          const png = await bandedScreenshot(await storage.read(c.screenshotPath), {
            url: c.url,
            device: c.device,
            capturedAt: c.capturedAt,
            project: website.name,
            version: runLabel(run),
          });
          await add(png, `${p.folder}/${c.device}.png`, true); // PNG is already compressed
        }
      }
      await archive.finalize();
    } catch (e) {
      out.destroy(e as Error);
    }
  })();

  return { fileName: `${root}.zip`, stream: out };
}

/** One page/device screenshot with the proof band, for "Download this page". */
export async function exportPageScreenshot(pageId: number): Promise<{ fileName: string; png: Buffer }> {
  const repo = getRepo();
  const page = await repo.getPage(pageId);
  if (!page?.screenshotPath) throw new Error("This capture has no screenshot");
  const run = (await repo.getRun(page.runId))!;
  const website = (await repo.getWebsite(run.websiteId))!;
  const png = await bandedScreenshot(await getStorage().read(page.screenshotPath), {
    url: page.url,
    device: page.device,
    capturedAt: page.capturedAt,
    project: website.name,
    version: runLabel(run),
  });
  const fileName = `${safeName(pageDisplayName(page.title, page.url), 60)} – ${page.device} – ${fmtDateTime(page.capturedAt)}.png`;
  return { fileName, png };
}
