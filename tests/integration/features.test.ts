import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useTempDataDir } from "../helpers";
import { startFixtureServer, type FixtureServer } from "../fixtures/site-server";
import { getRepo } from "../../core/db";
import { createWebsite, startCompare, startDiscover, startQuickCompare, startResumeBaseline, updateWebsite } from "../../core/services";
import { executeJob } from "../../core/jobs/runner";
import type { Job } from "../../core/types";

const PORT = 4415;
let env: ReturnType<typeof useTempDataDir>;
let site: FixtureServer;
let websiteId: number;

async function run(job: Job) {
  const claimed = await getRepo().claimNextJob();
  expect(claimed?.id).toBe(job.id);
  const res = await executeJob(claimed!);
  if (!res.ok) throw new Error(res.error);
  return res.result!;
}

beforeAll(async () => {
  env = useTempDataDir();
  site = await startFixtureServer(PORT, 1);
  const w = await createWebsite({
    name: "Features",
    baseUrl: site.url,
    settings: { pageTimeoutMs: 5000, retries: 0, crawlDelayMs: 0, waitAfterLoadMs: 50, maxPages: 20, devices: ["desktop"], checkLinks: false },
  });
  websiteId = w.id;
}, 60_000);

afterAll(async () => {
  await site.close();
  env.cleanup();
});

describe("page selection features", () => {
  it("finds pages without capturing them; menu-links mode finds no more than all-pages mode", async () => {
    const all = (await run(await startDiscover(websiteId))).urls as string[];
    expect(all.length).toBeGreaterThan(3);
    expect(await getRepo().listRuns(websiteId)).toEqual([]); // nothing captured
    const w = (await getRepo().getWebsite(websiteId))!;
    await updateWebsite(websiteId, { settings: { ...w.settings, discoveryMode: "navigation" } });
    const nav = (await run(await startDiscover(websiteId))).urls as string[];
    expect(nav.length).toBeGreaterThan(0);
    expect(nav.length).toBeLessThanOrEqual(all.length);
    await updateWebsite(websiteId, { settings: { ...w.settings, discoveryMode: "all" } });
  }, 120_000);

  it("creates a baseline from selected pages, resumes an interrupted one, and compares selected pages only", async () => {
    const repo = getRepo();
    const urls = ((await run(await startDiscover(websiteId))).urls as string[]).slice(0, 3);
    const b = await run(await repo.enqueueJob("baseline", websiteId, { setActive: true, urls }));
    expect((await repo.listPages(b.runId as number)).map((p) => p.url).sort()).toEqual([...urls].sort());

    // Simulate a shutdown: a full baseline that stopped after a few pages (run left "running").
    const full = await run(await repo.enqueueJob("baseline", websiteId, { setActive: true }));
    const runId = full.runId as number;
    const pages = await repo.listPages(runId);
    expect(pages.length).toBeGreaterThan(3);
    const keep = pages.slice(0, 2);
    const db = (repo as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db;
    for (const p of pages.slice(2)) db.prepare("DELETE FROM pages WHERE id = ?").run(p.id);
    await repo.updateRun(runId, { status: "running" });

    await run(await startResumeBaseline(websiteId, runId));
    const after = await repo.listPages(runId);
    expect(after.length).toBe(pages.length); // all pages again
    for (const k of keep) expect(after.find((p) => p.urlKey === k.urlKey)!.id).toBe(k.id); // kept, not captured again
    expect((await repo.getRun(runId))!.status).toBe("completed");

    const selected = [pages[0].url, pages[1].url];
    const c = await run(await startCompare(websiteId, runId, selected));
    const summary = (await repo.getComparison(c.comparisonId as number))!.summary!;
    expect(summary.pages.map((p) => p.url).sort()).toEqual([...selected].sort());

    // Quick check (source code): no changes on the same site version, changes once the site changes.
    const q1 = await run(await startQuickCompare(websiteId, runId));
    expect(q1.checked).toBe(pages.length);
    expect(q1.noSource).toBe(0);
    expect(q1.changed).toBe(0);
    site.setVersion(2);
    const q2 = await run(await startQuickCompare(websiteId, runId));
    expect(q2.changed).toBeGreaterThan(0);
    const home = (q2.pages as Array<{ url: string; status: string; changes?: Array<{ kind: string }> }>).find((p) => new URL(p.url).pathname === "/")!;
    expect(home.status).toBe("changed");
    expect(home.changes!.length).toBeGreaterThan(0);
    site.setVersion(1);
  }, 240_000);
});
