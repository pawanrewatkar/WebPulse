/** Row ↔ object conversion shared by the SQLite and PostgreSQL repositories (same column names in both). */
import { parseSettings } from "../settings";
import type { Change, Comparison, CrawlRun, Job, PageCapture, Website } from "../types";

export const now = () => new Date().toISOString();
export const j = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export type Row = Record<string, any>;

export function toWebsite(r: Row): Website {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    settings: parseSettings(j(r.settings, {})),
    hasCredentials: !!r.credentials_enc,
    credentialsUsername: r.credentials_username ?? null,
    activeBaselineId: r.active_baseline_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export function toRun(r: Row): CrawlRun {
  return {
    id: r.id,
    websiteId: r.website_id,
    kind: r.kind,
    version: r.version ?? null,
    label: r.label ?? null,
    status: r.status,
    devices: j(r.devices, []),
    stats: j(r.stats, {}),
    error: r.error ?? null,
    jobId: r.job_id ?? null,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    parentRunId: r.parent_run_id ?? null,
    note: r.note ?? null,
    updateInfo: j(r.update_info, null),
  };
}
export function toPage(r: Row): PageCapture {
  return {
    id: r.id,
    runId: r.run_id,
    url: r.url,
    urlKey: r.url_key,
    device: r.device,
    status: r.status,
    httpStatus: r.http_status ?? null,
    finalUrl: r.final_url ?? null,
    error: r.error ?? null,
    title: r.title ?? null,
    screenshotPath: r.screenshot_path ?? null,
    thumbPath: r.thumb_path ?? null,
    domPath: r.dom_path ?? null,
    dataPath: r.data_path ?? null,
    screenshotWidth: r.screenshot_width ?? null,
    screenshotHeight: r.screenshot_height ?? null,
    contentHash: r.content_hash ?? null,
    loadMs: r.load_ms ?? null,
    attempts: r.attempts,
    capturedAt: r.captured_at,
    sourceRunId: r.source_run_id ?? null,
  };
}
export function toComparison(r: Row): Comparison {
  return {
    id: r.id,
    websiteId: r.website_id,
    baselineRunId: r.baseline_run_id,
    currentRunId: r.current_run_id,
    status: r.status,
    summary: j(r.summary, null),
    error: r.error ?? null,
    jobId: r.job_id ?? null,
    createdAt: r.created_at,
    finishedAt: r.finished_at ?? null,
  };
}
export function toChange(r: Row): Change {
  return {
    id: r.id,
    comparisonId: r.comparison_id,
    url: r.url,
    urlKey: r.url_key,
    device: r.device,
    pageTitle: r.page_title ?? null,
    category: r.category,
    changeType: r.change_type,
    severity: r.severity,
    description: r.description,
    expected: r.expected ?? null,
    actual: r.actual ?? null,
    selector: r.selector ?? null,
    evidence: j(r.evidence, {}),
    fingerprint: r.fingerprint,
    reviewStatus: r.review_status,
    reviewNote: r.review_note ?? null,
    autoIgnored: !!r.auto_ignored,
    reviewedAt: r.reviewed_at ?? null,
  };
}
export function toJob(r: Row): Job {
  return {
    id: r.id,
    type: r.type,
    websiteId: r.website_id ?? null,
    payload: j(r.payload, {}),
    status: r.status,
    progress: r.progress,
    message: r.message ?? null,
    error: r.error ?? null,
    result: j(r.result, null),
    cancelRequested: !!r.cancel_requested,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    heartbeatAt: r.heartbeat_at ?? null,
  };
}

