import { unzipSync } from "fflate";
import sharp from "sharp";
import { getRepo } from "../db";
import { getStorage, storageKeys } from "../storage";
import { canonicalPageKey } from "../security/url";
import { pixelScale } from "../devices";
import { buildUpdatedBaseline } from "./update";
import type { JobContext } from "../jobs/context";
import type { CrawlRun, Device, Website } from "../types";

/** path → file bytes ("/" separators), from a ZIP or from the files of an extracted folder. */
export type FileMap = Record<string, Uint8Array>;

export function filesFromZip(zip: Uint8Array): FileMap {
  return unzipSync(zip);
}

interface ImportedPage {
  url: string;
  title: string | null;
  device: Device;
  capturedAt: string;
  png: Buffer;
}

/**
 * Pages in a screenshots ZIP made by this tool ("Download screenshots" / version ZIP): every page folder
 * has page-info.txt (with "URL:") and desktop.png / mobile.png.
 */
export function collectPages(files: FileMap): ImportedPage[] {
  const out: ImportedPage[] = [];
  const byLower = new Map(Object.keys(files).map((k) => [k.replace(/\\/g, "/").toLowerCase(), k]));
  for (const [lower, original] of byLower) {
    if (!lower.endsWith("page-info.txt")) continue;
    const dir = lower.slice(0, -"page-info.txt".length);
    const info = new TextDecoder().decode(files[original]);
    const url = info.match(/^URL:\s*(\S+)/m)?.[1];
    if (!url) continue;
    const title = info.match(/^Page name:\s*(.+)$/m)?.[1]?.trim() ?? null;
    for (const device of ["desktop", "mobile"] as const) {
      const key = byLower.get(`${dir}${device}.png`);
      if (!key) continue;
      // "Captured:" lines follow the device label; take the one in this device's block.
      const block = info.split(/^\[/m).find((b) => b.toLowerCase().startsWith(device));
      const when = block?.match(/Captured:\s*(.+)$/m)?.[1];
      const t = when ? Date.parse(when) : NaN;
      out.push({ url, title, device, capturedAt: Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString(), png: Buffer.from(files[key]) });
    }
  }
  return out;
}

/** Removes the dark information band that downloads add on top of each screenshot. */
async function stripBand(png: Buffer, device: Device): Promise<{ png: Buffer; width: number; height: number }> {
  const meta = await sharp(png).metadata();
  const width = meta.width!, height = meta.height!;
  const band = Math.round(64 * pixelScale(width, device));
  const px = await sharp(png).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  const isBand = Math.abs(px[0] - 0x1e) < 14 && Math.abs(px[1] - 0x1b) < 14 && Math.abs(px[2] - 0x4b) < 14;
  if (!isBand || height <= band + 10) return { png, width, height };
  return { png: await sharp(png).extract({ left: 0, top: band, width, height: height - band }).png().toBuffer(), width, height: height - band };
}

async function savePages(run: CrawlRun, website: Website, pages: ImportedPage[]): Promise<number> {
  const repo = getRepo();
  const storage = getStorage();
  let saved = 0;
  for (const p of pages) {
    let urlKey: string;
    try {
      urlKey = canonicalPageKey(p.url, website.baseUrl);
    } catch {
      continue; // another website's page
    }
    const shot = await stripBand(p.png, p.device);
    const prefix = storageKeys.page(run.id, urlKey, p.device);
    const screenshotPath = `${prefix}/screenshot.png`;
    const thumbPath = `${prefix}/thumb.jpg`;
    await storage.write(screenshotPath, shot.png);
    await storage.write(thumbPath, await sharp(shot.png).resize({ width: 320, height: 400, fit: "cover", position: "top" }).jpeg({ quality: 70 }).toBuffer());
    await repo.savePage({
      runId: run.id, url: p.url, urlKey, device: p.device, status: "captured", httpStatus: null, finalUrl: p.url, error: null, title: p.title,
      screenshotPath, thumbPath, domPath: null, dataPath: null, screenshotWidth: shot.width, screenshotHeight: shot.height,
      contentHash: null, loadMs: null, attempts: 0, capturedAt: p.capturedAt,
    });
    saved++;
  }
  return saved;
}

/**
 * Creates a baseline version from uploaded screenshots.
 * mode "new": a new version with exactly the uploaded pages. mode "update": a new version = active baseline
 * with only the uploaded pages replaced/added (everything else carried over unchanged).
 * Imported pages have screenshots only, so comparisons against them are visual (picture) comparisons.
 */
export async function importBaseline(
  website: Website,
  files: FileMap,
  opts: { mode: "new" | "update"; label?: string | null; setActive?: boolean },
  ctx: JobContext,
): Promise<{ run: CrawlRun; pages: number }> {
  const repo = getRepo();
  const pages = collectPages(files);
  if (!pages.length) throw new Error("No pages found. Upload a screenshots ZIP downloaded from this tool, or the folder extracted from it (each page folder has page-info.txt and desktop.png / mobile.png).");
  const devices = [...new Set(pages.map((p) => p.device))];
  const label = opts.label?.trim().slice(0, 200) || null;

  if (opts.mode === "update") {
    if (!website.activeBaselineId) throw new Error("There is no active baseline to update. Import as a new baseline version instead.");
    const base = (await repo.getRun(website.activeBaselineId))!;
    const tmp = await repo.createRun({ websiteId: website.id, kind: "capture", label: "Imported screenshots", devices, settingsSnapshot: website.settings, note: label });
    const n = await savePages(tmp, website, pages);
    await repo.updateRun(tmp.id, { status: "completed", stats: { captured: n }, finishedAt: new Date().toISOString() });
    if (!n) throw new Error("None of the uploaded pages belong to this website.");
    const { run } = await buildUpdatedBaseline({ website, base, urls: [...new Set(pages.map((p) => p.url))], fromRunId: tmp.id, note: label ?? "Pages imported from ZIP/folder", setActive: true }, ctx);
    return { run, pages: n };
  }

  const run = await repo.createRun({ websiteId: website.id, kind: "baseline", label: label ?? "Imported from ZIP/folder", devices, settingsSnapshot: website.settings, note: "Imported from a screenshots ZIP/folder" });
  try {
    const n = await savePages(run, website, pages);
    if (!n) throw new Error("None of the uploaded pages belong to this website.");
    const keys = [...new Set((await repo.listPages(run.id)).map((p) => p.urlKey))];
    await getStorage().write(`runs/${run.id}/discovered.json`, JSON.stringify(keys));
    await repo.updateRun(run.id, { status: "completed", stats: { captured: n }, startedAt: run.createdAt, finishedAt: new Date().toISOString() });
    if (opts.setActive !== false) await repo.setActiveBaseline(website.id, run.id);
    return { run: (await repo.getRun(run.id))!, pages: n };
  } catch (e) {
    await repo.updateRun(run.id, { status: "failed", error: (e as Error).message, finishedAt: new Date().toISOString() });
    throw e;
  }
}
