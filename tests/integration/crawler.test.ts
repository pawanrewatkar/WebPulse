import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useTempDataDir } from "../helpers";
import { startFixtureServer, type FixtureServer } from "../fixtures/site-server";
import { getRepo } from "../../core/db";
import { createWebsite } from "../../core/services";
import { executeJob } from "../../core/jobs/runner";
import { getStorage } from "../../core/storage";
import type { Job, PageData } from "../../core/types";

const PORT = 4411;
let env: ReturnType<typeof useTempDataDir>;
let site: FixtureServer;

const fastSettings = { pageTimeoutMs: 5000, retries: 0, crawlDelayMs: 0, waitAfterLoadMs: 100, maxPages: 20 };

async function runQueuedJob(job: Job) {
  const repo = getRepo();
  const claimed = await repo.claimNextJob();
  expect(claimed?.id).toBe(job.id);
  // Same path as the real worker: the job is marked completed/failed afterwards.
  const res = await executeJob(claimed!);
  if (!res.ok) throw new Error(res.error);
  return res.result!;
}

beforeAll(async () => {
  env = useTempDataDir();
  site = await startFixtureServer(PORT, 1);
});
afterAll(async () => {
  await site.close();
  env.cleanup();
});

describe("crawler: public website baseline", () => {
  it("discovers pages via sitemap + links, captures desktop & mobile, extracts content, stays on-domain", async () => {
    const repo = getRepo();
    const w = await createWebsite({ name: "Fixture", baseUrl: site.url, settings: fastSettings });
    const job = await repo.enqueueJob("baseline", w.id, { label: "first", setActive: true });
    const result = await runQueuedJob(job);
    expect(result.version).toBe(1);

    const run = (await repo.getRun(result.runId as number))!;
    expect(run.status).toBe("completed");
    expect((await repo.getWebsite(w.id))!.activeBaselineId).toBe(run.id);

    const pages = await repo.listPages(run.id);
    const paths = [...new Set(pages.map((p) => new URL(p.url).pathname))].sort();
    // /blog/first-post and /slow are only reachable via sitemap or deep links; /privacy via footer link.
    expect(paths).toEqual(expect.arrayContaining(["/", "/about", "/products", "/contact", "/blog/first-post", "/slow", "/privacy"]));
    expect(pages.some((p) => p.url.includes("example.org"))).toBe(false); // external domain never crawled

    // Duplicates: every page is linked several times (CTA + nav + footer, /index.html, /home → /,
    // tracking params, fragments). Each page must be saved exactly once per device.
    const keys = pages.map((p) => `${p.urlKey}|${p.device}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(paths).not.toContain("/home");
    expect(paths).not.toContain("/index.html");
    expect(pages.filter((p) => new URL(p.url).pathname === "/products")).toHaveLength(2); // desktop + mobile
    expect(run.stats.duplicatesSkipped).toBe(1); // /home redirected to the already-saved home page

    // Builder templates are never crawled; extra listing pages are skipped by default.
    expect(paths).not.toContain("/elementor-hf/header");
    expect(paths).not.toContain("/blog/page/2");
    expect(paths).toContain("/gallery");

    for (const device of ["desktop", "mobile"] as const) {
      const home = pages.find((p) => p.device === device && new URL(p.url).pathname === "/")!;
      expect(home.status).toBe("captured");
      expect(home.httpStatus).toBe(200);
      const png = await getStorage().read(home.screenshotPath!);
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(home.screenshotWidth).toBe(device === "desktop" ? 2880 : 780); // high-resolution (2×) by default
      const data = JSON.parse(await getStorage().readText(home.dataPath!)) as PageData;
      expect(data.title).toBe("Acme Widgets – Home");
      expect(data.headings.map((h) => h.text)).toContain("Welcome to Acme Widgets");
      expect(data.buttons.map((b) => b.text)).toEqual(expect.arrayContaining(["Get Started", "Contact Sales"]));
      expect(data.images.find((i) => i.src.endsWith("/img/hero.svg"))?.loaded).toBe(true);
      expect(data.meta.description).toContain("quality widgets");
      expect(data.sections.some((s) => s.id === "hero")).toBe(true);
      expect(data.outline.length).toBeGreaterThan(5);
      expect(data.textBlocks.some((t) => t.text.includes("reliable widgets"))).toBe(true);
      expect(fs.existsSync(getStorage().resolve(home.domPath!))).toBe(true);
    }

    // The account page redirects to /login when not authenticated: captured as the login page, not an error.
    const checks = await repo.listLinkChecks(run.id);
    expect(checks.find((c) => c.url.endsWith("/partner"))).toBeUndefined(); // external links not checked by default
    expect(checks.every((c) => c.ok)).toBe(true);
  }, 180_000);

  it("creates a new version on re-save without touching the previous baseline", async () => {
    const repo = getRepo();
    const w = (await repo.listWebsites()).find((x) => x.name === "Fixture")!;
    const v1 = (await repo.listRuns(w.id, "baseline"))[0];
    const v1Pages = await repo.listPages(v1.id);
    await repo.updateWebsite(w.id, { settings: { ...w.settings, devices: ["desktop"], maxPages: 2, useSitemap: false, checkLinks: false } });
    const job = await repo.enqueueJob("baseline", w.id, { setActive: false });
    const result = await runQueuedJob(job);
    expect(result.version).toBe(2);
    expect((await repo.getWebsite(w.id))!.activeBaselineId).toBe(v1.id); // setActive false keeps v1 active
    expect(await repo.listPages(v1.id)).toEqual(v1Pages); // v1 untouched
  }, 120_000);
});

describe("baseline: update selected pages", () => {
  it("creates a new version re-capturing only the chosen pages, adding and removing pages, keeping the rest", async () => {
    const repo = getRepo();
    const { startBaselineUpdate } = await import("../../core/services");
    const w = (await repo.listWebsites()).find((x) => x.name === "Fixture")!;
    const base = (await repo.getRun(w.activeBaselineId!))!;
    const basePages = await repo.listPages(base.id);
    const job = await startBaselineUpdate(w.id, { urls: ["/contact", "/promo"], removeUrls: ["/privacy"], note: "Contact form approved" });
    const res = await runQueuedJob(job);
    await repo.updateJob(job.id, { status: "completed" });

    const run = (await repo.getRun(res.runId as number))!;
    expect(run.parentRunId).toBe(base.id);
    expect(run.note).toBe("Contact form approved");
    expect((await repo.getWebsite(w.id))!.activeBaselineId).toBe(run.id);
    const path = (u: string) => new URL(u).pathname;
    expect(run.updateInfo?.updated.map(path)).toEqual(["/contact"]);
    expect(run.updateInfo?.added.map(path)).toEqual(["/promo"]);
    expect(run.updateInfo?.removed.map(path)).toEqual(["/privacy"]);

    const pages = await repo.listPages(run.id);
    const paths = new Set(pages.map((p) => path(p.url)));
    expect(paths.has("/privacy")).toBe(false);
    expect(paths.has("/promo")).toBe(true);
    for (const device of base.devices) {
      const contact = pages.find((p) => path(p.url) === "/contact" && p.device === device)!;
      const oldContact = basePages.find((p) => path(p.url) === "/contact" && p.device === device)!;
      expect(contact.sourceRunId).toBeNull(); // freshly captured in this version
      expect(contact.screenshotPath).not.toBe(oldContact.screenshotPath);
      const about = pages.find((p) => path(p.url) === "/about" && p.device === device)!;
      const oldAbout = basePages.find((p) => path(p.url) === "/about" && p.device === device)!;
      expect(about.sourceRunId).toBe(base.id); // carried over unchanged
      expect(about.screenshotPath).toBe(oldAbout.screenshotPath); // same stored file, no copy
      expect(about.capturedAt).toBe(oldAbout.capturedAt);
    }
    expect(await repo.listPages(base.id)).toEqual(basePages); // previous version untouched
  }, 120_000);
});

describe("crawler: sliders", () => {
  async function captureOnce(websiteId: number, url: string) {
    const repo = getRepo();
    const job = await repo.enqueueJob("capture", websiteId, { urls: [url], devices: ["desktop"] });
    const res = await runQueuedJob(job);
    await repo.updateJob(job.id, { status: "completed" });
    const page = (await repo.listPages(res.runId as number))[0];
    return { page, data: JSON.parse(await getStorage().readText(page.dataPath!)) as PageData };
  }

  it("freezes auto-rotating sliders on their first slide, so repeated visits look identical", async () => {
    const { comparePagePair } = await import("../../core/compare/engine");
    const w = await createWebsite({ name: "Slider test", baseUrl: site.url, settings: { ...fastSettings, devices: ["desktop"], checkLinks: false } });
    const a = await captureOnce(w.id, `${site.url}/gallery`);
    const b = await captureOnce(w.id, `${site.url}/gallery`);
    expect(a.data.textBlocks.some((t) => t.text === "Slide A")).toBe(true); // first slide shown
    const r = await comparePagePair(a.page, b.page, w.settings, { before: [], after: [] }, "test/slider");
    expect(r.detected).toEqual([]);
  }, 120_000);

  it("'Ignore image sliders & carousels' hides sliders that cannot be frozen", async () => {
    const repo = getRepo();
    const w = await createWebsite({ name: "Promo test", baseUrl: site.url, settings: { ...fastSettings, devices: ["desktop"], checkLinks: false } });
    const shown = await captureOnce(w.id, `${site.url}/promo`);
    expect(shown.data.textBlocks.some((t) => t.text.startsWith("Deal of the moment"))).toBe(true);
    await repo.updateWebsite(w.id, { settings: { ...w.settings, ignoreSliders: true } });
    const hidden = await captureOnce(w.id, `${site.url}/promo`);
    expect(hidden.data.textBlocks.some((t) => t.text.startsWith("Deal of the moment"))).toBe(false);
    expect(hidden.data.textBlocks.some((t) => t.text === "Static promo text.")).toBe(true); // rest of the page still checked
  }, 120_000);
});

describe("high-resolution screenshots & export", () => {
  it("a 2× capture compares cleanly against a 1× capture of the same page", async () => {
    const repo = getRepo();
    const { comparePagePair } = await import("../../core/compare/engine");
    const w = await createWebsite({ name: "Scale test", baseUrl: site.url, settings: { ...fastSettings, devices: ["desktop"], checkLinks: false, highResScreenshots: false } });
    const capture = async () => {
      const job = await repo.enqueueJob("capture", w.id, { urls: [`${site.url}/contact`], devices: ["desktop"] });
      const res = await runQueuedJob(job);
      await repo.updateJob(job.id, { status: "completed" });
      return (await repo.listPages(res.runId as number))[0];
    };
    const lowRes = await capture();
    await repo.updateWebsite(w.id, { settings: { ...w.settings, highResScreenshots: true } });
    const highRes = await capture();
    expect(lowRes.screenshotWidth).toBe(1440);
    expect(highRes.screenshotWidth).toBe(2880);
    const r = await comparePagePair(lowRes, highRes, w.settings, { before: [], after: [] }, "test/scale");
    expect(r.detected).toEqual([]);
  }, 120_000);

  it("exports a ZIP with one folder per page, banded screenshots, page info and an index", async () => {
    const repo = getRepo();
    const unzipper = (await import("unzipper")).default;
    const sharp = (await import("sharp")).default;
    const { exportRunZip } = await import("../../core/export/screenshots");
    const w = (await repo.listWebsites()).find((x) => x.name === "Fixture")!;
    const run = (await repo.listRuns(w.id, "baseline")).find((r) => r.version === 1)!;
    const { fileName, stream } = await exportRunZip(run.id);
    expect(fileName).toMatch(/^Fixture – Baseline v1 – \d{4}-\d{2}-\d{2} \d{2}-\d{2}\.zip$/);
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    const dir = await unzipper.Open.buffer(Buffer.concat(chunks));
    const names = dir.files.map((f) => f.path);
    const root = fileName.replace(/\.zip$/, "");
    expect(names).toContain(`${root}/00 Index – all pages and URLs.xlsx`);
    expect(names).toContain(`${root}/00 Index – all pages and URLs.html`);
    expect(names.some((n) => /\/01 Home – Acme Widgets\/desktop\.png$/.test(n))).toBe(true);
    expect(names.some((n) => /\/01 Home – Acme Widgets\/mobile\.png$/.test(n))).toBe(true);
    const info = await dir.files.find((f) => f.path.endsWith("01 Home – Acme Widgets/page-info.txt"))!.buffer();
    expect(info.toString()).toContain(`URL:          ${site.url}/`);
    // Banded screenshot = original height + proof band
    const pages = await repo.listPages(run.id);
    const homeDesktop = pages.find((p) => p.device === "desktop" && new URL(p.url).pathname === "/")!;
    const png = await dir.files.find((f) => f.path.endsWith("01 Home – Acme Widgets/desktop.png"))!.buffer();
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(homeDesktop.screenshotWidth);
    expect(meta.height).toBe(homeDesktop.screenshotHeight! + 128); // 64px band × 2
  }, 120_000);
});

describe("crawler: login-protected website", () => {
  it("logs in with stored credentials and captures protected pages", async () => {
    const repo = getRepo();
    const w = await createWebsite({
      name: "Fixture (auth)",
      baseUrl: site.url,
      settings: { ...fastSettings, devices: ["desktop"], useSitemap: false, followLinks: false, includeUrls: ["/account", "/account/orders"], checkLinks: false },
      auth: { loginUrl: `${site.url}/login`, usernameSelector: "#username", passwordSelector: "#password", submitSelector: "button[type=submit]", failureUrlPattern: "*/login*" },
      credentials: { username: "qa", password: "secret123" },
    });
    const job = await repo.enqueueJob("baseline", w.id, { setActive: true });
    const result = await runQueuedJob(job);
    const pages = await repo.listPages(result.runId as number);
    const account = pages.find((p) => p.url.endsWith("/account"))!;
    expect(account.status).toBe("captured");
    const data = JSON.parse(await getStorage().readText(account.dataPath!)) as PageData;
    expect(data.headings[0].text).toBe("Welcome back, QA");
    expect(pages.find((p) => p.url.endsWith("/account/orders"))?.status).toBe("captured");

    // Logs must not contain the password
    const logs = await repo.listJobLogs(job.id);
    expect(JSON.stringify(logs)).not.toContain("secret123");
  }, 120_000);

  it("fails clearly with wrong credentials (no pages reported)", async () => {
    const repo = getRepo();
    const w = await createWebsite({
      name: "Fixture (bad auth)",
      baseUrl: site.url,
      settings: { ...fastSettings, devices: ["desktop"], useSitemap: false, followLinks: false, includeUrls: ["/account"] },
      auth: { loginUrl: `${site.url}/login`, usernameSelector: "#username", passwordSelector: "#password", submitSelector: "button[type=submit]" },
      credentials: { username: "qa", password: "wrong" },
    });
    const job = await repo.enqueueJob("baseline", w.id, {});
    await expect(runQueuedJob(job)).rejects.toThrow(/Login/);
    const run = (await repo.listRuns(w.id, "baseline"))[0];
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/Login/);
    expect((await repo.getWebsite(w.id))!.activeBaselineId).toBeNull();
  }, 60_000);
});
