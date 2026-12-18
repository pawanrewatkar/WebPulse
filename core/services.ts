import { z } from "zod";
import { getRepo } from "./db";
import { getStorage, storageKeys } from "./storage";
import { authSettingsSchema, parseSettings, websiteSettingsSchema } from "./settings";
import { assertSafeUrl, canonicalPageKey, isInternalUrl, normalizeUrl, UrlValidationError } from "./security/url";
import { buildUpdatedBaseline, describeUpdate } from "./baseline/update";
import { createCliContext } from "./jobs/context";
import type { Device, Job, Website } from "./types";

export class ServiceError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const websiteInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  baseUrl: z.string().trim().min(1, "Base URL is required"),
  settings: websiteSettingsSchema.partial().optional(),
  auth: authSettingsSchema.partial({ usernameSelector: true, passwordSelector: true, submitSelector: true }).nullable().optional(),
  /** Write-only. undefined = keep existing, null = remove, object = replace. */
  credentials: z
    .object({ username: z.string().min(1), password: z.string().min(1) })
    .nullable()
    .optional(),
});
export type WebsiteInput = z.infer<typeof websiteInputSchema>;

function zodMessage(err: z.ZodError) {
  return err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
}

async function validateBaseUrl(raw: string) {
  try {
    const u = await assertSafeUrl(raw);
    return normalizeUrl(u.toString());
  } catch (e) {
    if (e instanceof UrlValidationError) throw new ServiceError(e.message);
    throw e;
  }
}

export async function createWebsite(raw: unknown): Promise<Website> {
  const parsed = websiteInputSchema.safeParse(raw);
  if (!parsed.success) throw new ServiceError(zodMessage(parsed.error));
  const input = parsed.data;
  const baseUrl = await validateBaseUrl(input.baseUrl);
  const settings = buildSettings(input.settings ?? {}, input.auth);
  if (settings.auth) await validateBaseUrl(settings.auth.loginUrl);
  return getRepo().createWebsite({ name: input.name, baseUrl, settings, credentials: input.credentials ?? null });
}

export async function updateWebsite(id: number, raw: unknown): Promise<Website> {
  const repo = getRepo();
  const existing = await repo.getWebsite(id);
  if (!existing) throw new ServiceError("Website not found", 404);
  const parsed = websiteInputSchema.partial().safeParse(raw);
  if (!parsed.success) throw new ServiceError(zodMessage(parsed.error));
  const input = parsed.data;
  const baseUrl = input.baseUrl !== undefined ? await validateBaseUrl(input.baseUrl) : undefined;
  let settings = undefined;
  if (input.settings !== undefined || input.auth !== undefined) {
    const merged = { ...existing.settings, ...(input.settings ?? {}) };
    settings = buildSettings(merged, input.auth === undefined ? existing.settings.auth : input.auth);
    if (settings.auth) await validateBaseUrl(settings.auth.loginUrl);
  }
  return repo.updateWebsite(id, { name: input.name, baseUrl, settings, credentials: input.credentials });
}

function buildSettings(partial: Record<string, unknown>, auth: unknown) {
  const clean = (arr: unknown) =>
    Array.isArray(arr) ? arr.map((s) => String(s).trim()).filter(Boolean) : undefined;
  const s: Record<string, unknown> = { ...partial };
  for (const k of ["includeUrls", "excludePatterns", "allowedDomains", "ignoreSelectors", "ignoreTextPatterns"]) {
    if (s[k] !== undefined) s[k] = clean(s[k]);
  }
  const authObj = auth && typeof auth === "object" && (auth as any).loginUrl ? auth : null;
  try {
    return parseSettings({ ...s, auth: authObj });
  } catch (e) {
    if (e instanceof z.ZodError) throw new ServiceError(zodMessage(e));
    throw e;
  }
}

async function ensureNoActiveJob(websiteId: number) {
  const active = await getRepo().hasActiveJob(websiteId);
  if (active) throw new ServiceError(`A ${active.type} job is already ${active.status} for this website. Wait for it to finish or cancel it.`, 409);
}

async function requireWebsite(id: number) {
  const w = await getRepo().getWebsite(id);
  if (!w) throw new ServiceError("Website not found", 404);
  return w;
}

/** "Save Website": queues a crawl that creates a new, versioned baseline. Existing baselines are never modified. */
export async function startBaseline(websiteId: number, opts: { label?: string; setActive?: boolean; confirmNewVersion?: boolean; urls?: unknown } = {}): Promise<Job> {
  const w = await requireWebsite(websiteId);
  const repo = getRepo();
  const baselines = await repo.listRuns(websiteId, "baseline");
  if (w.activeBaselineId && opts.setActive !== false && !opts.confirmNewVersion) {
    throw new ServiceError(
      "An active baseline already exists. Confirm to create a new baseline version (existing versions are kept and can be restored).",
      409,
    );
  }
  // Optional: only the pages the user picked after "Find pages first".
  const urls = opts.urls === undefined ? [] : cleanPageUrls(w, opts.urls);
  if (opts.urls !== undefined && !urls.length) throw new ServiceError("Select at least one page.");
  await ensureNoActiveJob(websiteId);
  return repo.enqueueJob("baseline", websiteId, {
    label: opts.label?.slice(0, 120) || `Baseline v${(baselines[0]?.version ?? 0) + 1}`,
    setActive: opts.setActive !== false,
    ...(urls.length ? { urls } : {}),
  });
}

/** "Compare Website": queues a fresh crawl and a comparison against the selected (or active) baseline. */
/** urls: compare only these pages ("Compare selected pages"); otherwise the whole website. */
/** checkSpacing false: changes that are only spacing (an extra/missing space) are not reported. */
export async function startCompare(websiteId: number, baselineRunId?: number, urls?: unknown, checkSpacing?: boolean, devices?: unknown[], checkHidden?: boolean, checkUI?: boolean): Promise<Job> {
  const w = await requireWebsite(websiteId);
  const repo = getRepo();
  const baselineId = baselineRunId ?? w.activeBaselineId;
  if (!baselineId) throw new ServiceError("No baseline selected and no active baseline. Use “Capture baseline” first.");
  const run = await repo.getRun(baselineId);
  if (!run || run.websiteId !== websiteId || run.kind !== "baseline") throw new ServiceError("Invalid baseline");
  if (run.status !== "completed" && run.status !== "partial") throw new ServiceError("Selected baseline did not finish successfully");
  const selected = urls === undefined ? [] : cleanPageUrls(w, urls);
  if (urls !== undefined && !selected.length) throw new ServiceError("Select at least one page to compare.");
  const onlyDevices = devices?.filter((d): d is string => typeof d === "string" && run.devices.includes(d as never));
  if (devices && !onlyDevices?.length) throw new ServiceError("Choose desktop, mobile or both (captured in this baseline).");
  await ensureNoActiveJob(websiteId);
  return repo.enqueueJob("compare", websiteId, { baselineRunId: baselineId, ...(onlyDevices?.length ? { devices: onlyDevices } : {}), ...(selected.length ? { urls: selected } : {}), ...(checkSpacing === false ? { checkSpacing: false } : {}), ...(checkHidden === false ? { checkHidden: false } : {}), ...(checkUI ? { checkUI: true } : {}) });
}

/** "Quick check (source code)": compares page source over HTTP against a baseline (no browser). */
export async function startQuickCompare(websiteId: number, baselineRunId?: number): Promise<Job> {
  const w = await requireWebsite(websiteId);
  if (w.settings.auth) throw new ServiceError("Quick check is not available for login-protected websites. Use the full comparison.");
  const baselineId = baselineRunId ?? w.activeBaselineId;
  const run = baselineId ? await getRepo().getRun(baselineId) : null;
  if (!run || run.websiteId !== websiteId || run.kind !== "baseline") throw new ServiceError("No baseline selected. Use “Capture baseline” first.");
  await ensureNoActiveJob(websiteId);
  return getRepo().enqueueJob("quick_compare", websiteId, { baselineRunId: run.id });
}

/** Continue an interrupted baseline (stopped, failed or worker shut down): captured pages are not captured again. */
export async function startResumeBaseline(websiteId: number, runId: number): Promise<Job> {
  await requireWebsite(websiteId);
  const run = await getRepo().getRun(runId);
  if (!run || run.websiteId !== websiteId || run.kind !== "baseline") throw new ServiceError("Baseline version not found", 404);
  if (run.status === "completed") throw new ServiceError("This baseline is already complete.");
  await ensureNoActiveJob(websiteId);
  return getRepo().enqueueJob("baseline", websiteId, { resumeRunId: runId, setActive: true });
}

/** "Find pages first": queue a discovery job; its result lists the pages found. */
export async function startDiscover(websiteId: number): Promise<Job> {
  await requireWebsite(websiteId);
  await ensureNoActiveJob(websiteId);
  return getRepo().enqueueJob("discover", websiteId, {});
}

/** Re-runs the comparison engine on two existing runs (no crawl). */
export async function startRecompare(websiteId: number, baselineRunId: number, currentRunId: number): Promise<Job> {
  await requireWebsite(websiteId);
  const repo = getRepo();
  const [a, b] = await Promise.all([repo.getRun(baselineRunId), repo.getRun(currentRunId)]);
  if (!a || !b || a.websiteId !== websiteId || b.websiteId !== websiteId) throw new ServiceError("Invalid runs");
  return repo.enqueueJob("recompare", websiteId, { baselineRunId, currentRunId });
}

/** Ad-hoc capture of specific URLs (used by the Baseline Explorer for manual "current" comparisons). */
export async function startCapture(websiteId: number, urls: string[], devices?: Device[]): Promise<Job> {
  const w = await requireWebsite(websiteId);
  if (!urls.length) throw new ServiceError("No URLs given");
  if (urls.length > 50) throw new ServiceError("At most 50 URLs per capture");
  const clean: string[] = [];
  for (const u of urls) {
    try {
      clean.push(normalizeUrl(u, w.baseUrl));
    } catch {
      throw new ServiceError(`Invalid URL: ${u}`);
    }
  }
  await ensureNoActiveJob(websiteId);
  return getRepo().enqueueJob("capture", websiteId, { urls: clean, devices: devices ?? w.settings.devices });
}

function cleanPageUrls(w: Website, urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const raw of urls) {
    let u: string;
    try {
      u = canonicalPageKey(String(raw).trim(), w.baseUrl);
    } catch {
      throw new ServiceError(`Invalid URL: ${raw}`);
    }
    if (!isInternalUrl(u, w.baseUrl, w.settings.allowedDomains)) throw new ServiceError(`Not a page of this website: ${raw}`);
    out.push(u);
  }
  return [...new Set(out)];
}

/**
 * "Update selected pages": queues a job that creates a new baseline version from the active one,
 * re-capturing only the chosen pages (and adding/removing pages). Older versions are kept.
 */
export async function startBaselineUpdate(websiteId: number, input: { urls?: unknown; removeUrls?: unknown; note?: unknown }): Promise<Job> {
  const w = await requireWebsite(websiteId);
  if (!w.activeBaselineId) throw new ServiceError("This website has no active baseline yet. Use “Capture baseline” first.");
  const urls = cleanPageUrls(w, input.urls);
  const removeUrls = cleanPageUrls(w, input.removeUrls);
  if (!urls.length && !removeUrls.length) throw new ServiceError("Select at least one page to update, add or remove.");
  if (urls.length > 500) throw new ServiceError("At most 500 pages per update.");
  await ensureNoActiveJob(websiteId);
  return getRepo().enqueueJob("baseline_update", websiteId, {
    baseRunId: w.activeBaselineId,
    urls,
    removeUrls,
    note: typeof input.note === "string" ? input.note.slice(0, 1000) : null,
  });
}

/**
 * "Accept into baseline" from comparison results: creates a new baseline version from the active baseline
 * in which the chosen pages are replaced by the captures of that comparison check (no new crawl).
 * mode "confirmed" = every page whose detected changes are all marked Confirmed.
 */
export async function acceptIntoBaseline(comparisonId: number, input: { urlKeys?: unknown; mode?: unknown; note?: unknown }) {
  const repo = getRepo();
  const cmp = await repo.getComparison(comparisonId);
  if (!cmp || cmp.status !== "completed" || !cmp.summary) throw new ServiceError("Comparison not found or not finished", 404);
  const w = await requireWebsite(cmp.websiteId);
  if (!w.activeBaselineId) throw new ServiceError("This website has no active baseline.");
  const base = (await repo.getRun(w.activeBaselineId))!;

  let keys: string[];
  if (input.mode === "confirmed") {
    const changes = await repo.listChanges(comparisonId);
    const byPage = new Map<string, boolean>();
    for (const c of changes) byPage.set(c.urlKey, (byPage.get(c.urlKey) ?? true) && c.reviewStatus === "confirmed");
    keys = [...byPage.entries()].filter(([, allConfirmed]) => allConfirmed).map(([k]) => k);
    if (!keys.length) throw new ServiceError("No page has all of its changes marked Confirmed yet.");
  } else {
    keys = Array.isArray(input.urlKeys) ? input.urlKeys.map(String) : [];
    if (!keys.length) throw new ServiceError("No pages selected");
  }

  // Per page: changed/new → take the comparison capture; removed (404/410) → drop from the baseline; failed → cannot accept.
  const statusOf = new Map<string, string[]>();
  for (const p of cmp.summary.pages) statusOf.set(p.urlKey, [...(statusOf.get(p.urlKey) ?? []), p.status]);
  const take: string[] = [];
  const remove: string[] = [];
  const skipped: string[] = [];
  for (const k of new Set(keys)) {
    const st = statusOf.get(k) ?? [];
    if (st.includes("removed")) remove.push(k);
    else if (st.some((s) => s === "changed" || s === "new_page" || s === "unchanged" || s === "http_error")) take.push(k);
    else skipped.push(k);
  }
  if (!take.length && !remove.length) throw new ServiceError("These pages could not be captured in this comparison, so there is nothing to accept. Use “Retry this page” first.");
  await ensureNoActiveJob(w.id);

  const ctx = createCliContext({ id: 0, type: "baseline_update", websiteId: w.id, payload: {}, status: "running", progress: 0, message: null, error: null, result: null, cancelRequested: false, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, heartbeatAt: null });
  const { run, info } = await buildUpdatedBaseline(
    { website: w, base, urls: take, removeUrls: remove, note: typeof input.note === "string" ? input.note : null, fromRunId: cmp.currentRunId },
    ctx,
  );
  return { runId: run.id, version: run.version, summary: describeUpdate(info), skipped, info };
}

export async function restoreBaseline(websiteId: number, runId: number) {
  await requireWebsite(websiteId);
  try {
    await getRepo().setActiveBaseline(websiteId, runId);
  } catch (e) {
    throw new ServiceError((e as Error).message);
  }
}

/**
 * Permanently deletes a website with all its baselines, comparisons, captures and reports.
 * Requires the exact website name as confirmation and no running/queued job for the site.
 */
export async function deleteWebsite(websiteId: number, confirmName: string): Promise<{ deletedRuns: number; deletedComparisons: number }> {
  const w = await requireWebsite(websiteId);
  if ((confirmName ?? "").trim() !== w.name.trim()) throw new ServiceError("Confirmation does not match the website name. Nothing was deleted.");
  const active = await getRepo().hasActiveJob(websiteId);
  if (active) throw new ServiceError(`A ${active.type} job is ${active.status} for this website. Cancel it or wait for it to finish before deleting.`, 409);

  const { runIds, comparisonIds, pageIds } = await getRepo().deleteWebsite(websiteId);

  // Stored files: best effort after the database rows are gone (a leftover file is harmless, a dangling row is not).
  const storage = getStorage();
  const pageSet = new Set(pageIds.map(String));
  const removals: Promise<void>[] = [
    ...runIds.map((id) => storage.remove(`runs/${id}`)),
    ...comparisonIds.flatMap((id) => [storage.remove(storageKeys.comparison(id)), storage.remove(storageKeys.report(id, "xlsx")), storage.remove(storageKeys.report(id, "pdf"))]),
  ];
  for (const dir of await storage.list("manual")) {
    const [a, b] = dir.split("-");
    if (pageSet.has(a) || pageSet.has(b)) removals.push(storage.remove(`manual/${dir}`));
  }
  await Promise.allSettled(removals);
  return { deletedRuns: runIds.length, deletedComparisons: comparisonIds.length };
}

/**
 * Permanently deletes a baseline version together with the comparisons made against it. Only ever done on
 * explicit user request with the version number typed as confirmation. When the active version is deleted,
 * the newest remaining usable version becomes active (`newActiveVersion`; null when none is left).
 * Stored files that other versions still use (pages copied by "Update selected pages") are kept.
 */
export async function deleteBaselineVersion(
  websiteId: number,
  runId: number,
  confirmVersion: string,
): Promise<{ version: number | null; deletedComparisons: number; wasActive: boolean; newActiveVersion: number | null }> {
  await requireWebsite(websiteId);
  const run = await getRepo().getRun(runId);
  if (!run || run.websiteId !== websiteId || run.kind !== "baseline") throw new ServiceError("Baseline version not found", 404);
  if ((confirmVersion ?? "").trim().replace(/^v/i, "") !== String(run.version)) throw new ServiceError(`Type v${run.version} to confirm. Nothing was deleted.`);
  const active = await getRepo().hasActiveJob(websiteId);
  if (active) throw new ServiceError(`A ${active.type} job is ${active.status} for this website. Wait for it to finish before deleting a baseline version.`, 409);

  let res: Awaited<ReturnType<ReturnType<typeof getRepo>["deleteBaselineRun"]>>;
  try {
    res = await getRepo().deleteBaselineRun(websiteId, runId);
  } catch (e) {
    throw new ServiceError((e as Error).message);
  }

  // Stored files: best effort after the database rows are gone (a leftover file is harmless, a dangling row is not).
  const storage = getStorage();
  const pageSet = new Set(res.pageIds.map(String));
  const shared = new Set(res.sharedRunIds);
  const removals: Promise<void>[] = [
    // Whole run folder when nothing in it is used any more; otherwise only the unused files.
    ...res.runIds.map((id) => (shared.has(id) ? storage.remove(`runs/${id}/discovered.json`) : storage.remove(`runs/${id}`))),
    ...res.unusedFiles.filter((f) => shared.has(Number(f.split("/")[1]))).map((f) => storage.remove(f)),
    ...res.comparisonIds.flatMap((id) => [storage.remove(storageKeys.comparison(id)), storage.remove(storageKeys.report(id, "xlsx")), storage.remove(storageKeys.report(id, "pdf"))]),
  ];
  for (const dir of await storage.list("manual")) {
    const [a, b] = dir.split("-");
    if (pageSet.has(a) || pageSet.has(b)) removals.push(storage.remove(`manual/${dir}`));
  }
  await Promise.allSettled(removals);
  const wasActive = res.newActiveRunId !== undefined;
  const newActiveVersion = res.newActiveRunId ? ((await getRepo().getRun(res.newActiveRunId))?.version ?? null) : null;
  return { version: run.version, deletedComparisons: res.comparisonIds.length, wasActive, newActiveVersion };
}

export async function deleteComparison(id: number): Promise<void> {
  const cmp = await getRepo().getComparison(id);
  if (!cmp) throw new ServiceError("Comparison not found", 404);
  if (cmp.status === "running") throw new ServiceError("This comparison is still running. Wait for it to finish before deleting it.", 409);
  let res: { removedRunIds: number[] };
  try {
    res = await getRepo().deleteComparison(id);
  } catch (e) {
    throw new ServiceError((e as Error).message);
  }
  const storage = getStorage();
  await Promise.allSettled([
    storage.remove(storageKeys.comparison(id)),
    storage.remove(storageKeys.report(id, "xlsx")),
    storage.remove(storageKeys.report(id, "pdf")),
    ...res.removedRunIds.map((r) => storage.remove(`runs/${r}`)),
  ]);
}

export async function deleteJob(id: number): Promise<void> {
  try {
    await getRepo().deleteJob(id);
  } catch (e) {
    throw new ServiceError((e as Error).message, (e as Error).message.includes("not found") ? 404 : 409);
  }
}

/** Shape sent to the browser: never includes credentials. */
export function publicWebsite(w: Website) {
  return w;
}

/** "Import baseline from ZIP/folder": screenshots downloaded from this tool become a baseline version again. */
export async function importBaselineFiles(
  websiteId: number,
  files: import("./baseline/import").FileMap,
  opts: { mode: "new" | "update"; label?: string | null; setActive?: boolean },
): Promise<{ runId: number; version: number | null; pages: number }> {
  const w = await requireWebsite(websiteId);
  await ensureNoActiveJob(websiteId);
  const { importBaseline } = await import("./baseline/import");
  const ctx = createCliContext({ id: 0, type: "baseline_update", websiteId, payload: {}, status: "running", progress: 0, message: null, error: null, result: null, cancelRequested: false, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, heartbeatAt: null });
  try {
    const { run, pages } = await importBaseline(w, files, opts, ctx);
    return { runId: run.id, version: run.version, pages };
  } catch (e) {
    throw new ServiceError((e as Error).message);
  }
}
