"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import JobProgress from "./JobProgress";
import { Section } from "./ui";
import BaselineUpdateDialog, { type UpdateSuggestions } from "./BaselineUpdateDialog";
import PagePicker from "./PagePicker";
import QuickCheckReport from "./QuickCheckReport";
import type { QuickCheckResult } from "@core/compare/source";
import ImportBaseline from "./ImportBaseline";
import { useLockBodyScroll } from "@/lib/useLockBodyScroll";

/** Polls a job until it ends; returns the job (completed, failed or cancelled). */
async function waitForJob(id: number, onMessage: (m: string, progress: number) => void) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const j = await fetch(`/api/jobs/${id}`, { cache: "no-store" }).then((r) => r.json()).then((d) => d.job ?? d).catch(() => null);
    if (!j) continue;
    if (j.status === "completed" || j.status === "failed" || j.status === "cancelled") return j;
    if (j.message) onMessage(j.message, j.progress ?? 0);
  }
}

/** "Also report spacing changes" option shown before a comparison starts. */
function SpacingOption({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-1" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>Also report spacing changes</strong>
        <span className="block text-xs text-slate-500">e.g. a space added or removed between words (“healing.Alyssa” → “healing. Alyssa”). Untick to ignore them.</span>
      </span>
    </label>
  );
}

/** Which devices to check: both, desktop only or mobile only. */
function DeviceOption({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="mb-3 text-sm text-slate-700">
      <strong>Devices to check</strong>
      <div className="mt-1 flex flex-wrap gap-4">
        {[["both", "Desktop + mobile"], ["desktop", "Desktop only"], ["mobile", "Mobile only"]].map(([v, l]) => (
          <label key={v} className="flex cursor-pointer items-center gap-1.5">
            <input type="radio" name="compare-devices" checked={value === v} onChange={() => onChange(v)} />
            {l}
          </label>
        ))}
      </div>
    </div>
  );
}

function HiddenOption({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-1" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>Also report hidden changes</strong>
        <span className="block text-xs text-slate-500">Things visitors cannot see: image descriptions (alt text), Google/meta tags, link addresses behind unchanged text, code structure. Untick to report only visible changes.</span>
      </span>
    </label>
  );
}

function UiOption({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-1" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>Check UI sections against baseline</strong>
        <span className="block text-xs text-slate-500">Compares each section of the page (header, banner, content blocks, footer) with the same section in the baseline and highlights any section that looks disturbed.</span>
      </span>
    </label>
  );
}

function QuickCheckDialog({ result, websiteId, onClose }: { result: QuickCheckResult; websiteId: number; onClose: () => void }) {
  useLockBodyScroll();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 p-5">
          <h2 className="text-lg font-semibold text-slate-900">Quick check (source code)</h2>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        <div className="overflow-auto p-5"><QuickCheckReport result={result} websiteId={websiteId} /></div>
      </div>
    </div>
  );
}

interface BaselineOpt {
  id: number;
  version: number | null;
  label: string | null;
  createdAt: string;
}

export default function WebsiteActions(props: {
  websiteId: number;
  hasActiveBaseline: boolean;
  activeBaselineId: number | null;
  nextVersion: number;
  baselines: BaselineOpt[];
  activeJobId: number | null;
  baseUrl: string;
  activeVersion: number | null;
  suggestions: UpdateSuggestions;
}) {
  const router = useRouter();
  const [jobId, setJobId] = useState<number | null>(props.activeJobId);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [label, setLabel] = useState("");
  const [baselineId, setBaselineId] = useState<number | "">(props.activeBaselineId ?? props.baselines[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  // Page picker: compare selected pages, or make a baseline from the pages found by "Find pages first".
  const [picker, setPicker] = useState<{ mode: "compare" | "baseline"; urls: string[] } | null>(null);
  const [finding, setFinding] = useState<string | null>(null);

  async function findPages() {
    setError(null);
    const res = await fetch(`/api/websites/${props.websiteId}/discover`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
    setFinding("Finding pages…");
    const j = await waitForJob(data.job.id, setFinding);
    setFinding(null);
    if (j.status !== "completed") return setError(j.error ?? "Finding pages failed");
    setPicker({ mode: "baseline", urls: (j.result?.urls as string[]) ?? [] });
  }

  const [quick, setQuick] = useState<string | null>(null);
  const [quickPct, setQuickPct] = useState<number | null>(null);
  const [checkSpacing, setCheckSpacing] = useState(false);
  const [fullAsk, setFullAsk] = useState(false);
  const [devicePick, setDevicePick] = useState("both");
  const [checkHidden, setCheckHidden] = useState(false);
  const [checkUI, setCheckUI] = useState(false);
  const devicesBody = devicePick === "both" ? {} : { devices: [devicePick] };
  const [quickResult, setQuickResult] = useState<QuickCheckResult | null>(null);
  async function quickCheck() {
    setError(null);
    const res = await fetch(`/api/websites/${props.websiteId}/quick-compare`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baselineRunId: baselineId }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
    setQuick("Quick check…");
    setQuickPct(0);
    const j = await waitForJob(data.job.id, (m, p) => {
      setQuick(m.replace(/: http.*/, ""));
      setQuickPct(p);
    });
    setQuick(null);
    setQuickPct(null);
    router.refresh();
    if (j.status !== "completed") return setError(j.error ?? "Quick check failed");
    setQuickResult(j.result as QuickCheckResult);
  }

  async function pickCompare() {
    setError(null);
    const d = await fetch(`/api/runs/${baselineId}/pages`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (!d?.pages) return setError("Could not load the baseline pages");
    setPicker({ mode: "compare", urls: [...new Set((d.pages as Array<{ url: string }>).map((p) => p.url))].sort() });
  }

  async function post(url: string, body: unknown) {
    setError(null);
    setBusy(true);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? `Request failed (${res.status})`);
      return;
    }
    setJobId(data.job.id);
    setConfirming(false);
    router.refresh();
  }

  const saveBaseline = () =>
    post(`/api/websites/${props.websiteId}/baseline`, { label: label || undefined, setActive: true, confirmNewVersion: props.hasActiveBaseline });

  return (
    <Section title="Baseline & comparison" subtitle="Keep the reference up to date and check the website for changes" color="violet">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <h3 className="font-semibold">A. {props.hasActiveBaseline ? "Update baseline" : "Capture baseline"}</h3>
          <p className="min-h-10 text-sm text-gray-600">
            {props.hasActiveBaseline
              ? "Capture the whole website again and make it the new reference. Previous versions stay in the history and can be restored."
              : "This website has no baseline yet. Capture all configured pages (screenshots, content and DOM) as the reference."}
          </p>
          <input className="input" placeholder={`Note (optional), e.g. "Release 2.4"`} value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <button
              className="btn-primary"
              disabled={busy || !!jobId}
              onClick={() => (props.hasActiveBaseline ? setConfirming(true) : saveBaseline())}
            >
              {props.hasActiveBaseline ? "Update baseline" : "Capture baseline"}
            </button>
            {props.activeBaselineId && (
              <button className="btn" disabled={busy || !!jobId} onClick={() => setUpdating(true)} title="Re-capture only chosen pages into a new baseline version">
                Update selected pages
              </button>
            )}
            <button className="btn" disabled={busy || !!jobId || !!finding} onClick={findPages} title="List the pages first, then choose which ones become the baseline">
              {finding ?? "Find pages first"}
            </button>
            <ImportBaseline websiteId={props.websiteId} hasActiveBaseline={props.hasActiveBaseline} />
          </div>
          {updating && props.activeBaselineId && (
            <BaselineUpdateDialog
              websiteId={props.websiteId}
              baseUrl={props.baseUrl}
              activeBaselineId={props.activeBaselineId}
              activeVersion={props.activeVersion}
              suggestions={props.suggestions}
              onClose={() => setUpdating(false)}
              onStarted={(id) => {
                setUpdating(false);
                setJobId(id);
                router.refresh();
              }}
            />
          )}
        </div>
        <div className="space-y-2">
          <h3 className="font-semibold">B. Compare website</h3>
          <p className="min-h-10 text-sm text-gray-600">
            <strong>Full comparison</strong>: screenshots and content of every page (accurate, slower). <strong>Quick check</strong>: page source only, in minutes
            (no visual changes).
          </p>
          <select className="input" value={baselineId} onChange={(e) => setBaselineId(Number(e.target.value))} disabled={!props.baselines.length}>
            {!props.baselines.length && <option value="">No baselines yet</option>}
            {props.baselines.map((b) => (
              <option key={b.id} value={b.id}>
                v{b.version} {b.label ? `– ${b.label}` : ""} ({new Date(b.createdAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}){b.id === props.activeBaselineId ? " · active" : ""}
              </option>
            ))}
          </select>
          <button className="btn-primary" disabled={busy || !!jobId || !baselineId} onClick={() => setFullAsk(true)}>
            Full comparison
          </button>
          {fullAsk && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => !busy && setFullAsk(false)}>
              <div role="dialog" aria-modal="true" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <h2 className="text-lg font-semibold text-slate-900">Full comparison</h2>
                <p className="mt-1 mb-4 text-sm text-slate-600">Every page is captured again and compared with the selected baseline.</p>
                <DeviceOption value={devicePick} onChange={setDevicePick} />
                <SpacingOption value={checkSpacing} onChange={setCheckSpacing} />
                <HiddenOption value={checkHidden} onChange={setCheckHidden} />
                <UiOption value={checkUI} onChange={setCheckUI} />
                <div className="mt-5 flex justify-end gap-2">
                  <button type="button" className="btn" onClick={() => setFullAsk(false)} disabled={busy}>Cancel</button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      await post(`/api/websites/${props.websiteId}/compare`, { baselineRunId: baselineId, checkSpacing, checkHidden, checkUI, ...devicesBody });
                      setFullAsk(false);
                    }}
                  >
                    {busy ? "Starting…" : "Start comparison"}
                  </button>
                </div>
              </div>
            </div>
          )}
          <button className="btn ml-2" disabled={busy || !!jobId || !baselineId || !!quick} onClick={quickCheck} title="Compare page source over HTTP – fast, no screenshots">
            {quick ?? "Quick check (source code)"}
          </button>
          {quickResult && <QuickCheckDialog result={quickResult} websiteId={props.websiteId} onClose={() => setQuickResult(null)} />}
          <button className="btn ml-2" disabled={busy || !!jobId || !baselineId} onClick={pickCompare} title="Choose the pages to compare instead of the whole website">
            Compare selected pages
          </button>
          {quickPct !== null && (
            <div className="mt-2 w-full max-w-md" title={quick ?? ""}>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                <div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${Math.max(3, Math.round(quickPct * 100))}%` }} />
              </div>
              <div className="mt-1 text-xs text-slate-500">Quick check running… {Math.round(quickPct * 100)}%</div>
            </div>
          )}
          {picker && (
            <PagePicker
              title={picker.mode === "compare" ? "Compare selected pages" : `Choose pages for baseline v${props.nextVersion}`}
              description={
                picker.mode === "compare"
                  ? "Only the pages you pick are crawled now and compared with the selected baseline. Other pages are not checked."
                  : `${picker.urls.length} page(s) found with the current settings. All are selected; untick pages you do not want in the baseline.`
              }
              urls={picker.urls}
              allSelected={picker.mode === "baseline"}
              busy={busy}
              error={error}
              confirmLabel={(n) => (picker.mode === "compare" ? `Compare ${n} page(s)` : `Create baseline from ${n} page(s)`)}
              onClose={() => setPicker(null)}
              extra={picker.mode === "compare" ? <><DeviceOption value={devicePick} onChange={setDevicePick} /><SpacingOption value={checkSpacing} onChange={setCheckSpacing} /><HiddenOption value={checkHidden} onChange={setCheckHidden} /><UiOption value={checkUI} onChange={setCheckUI} /></> : undefined}
              onConfirm={async (urls) => {
                await post(
                  picker.mode === "compare" ? `/api/websites/${props.websiteId}/compare` : `/api/websites/${props.websiteId}/baseline`,
                  picker.mode === "compare"
                    ? { baselineRunId: baselineId, urls, checkSpacing, checkHidden, checkUI, ...devicesBody }
                    : { urls, label: label || undefined, setActive: true, confirmNewVersion: props.hasActiveBaseline },
                );
                setPicker(null);
              }}
            />
          )}
        </div>
      </div>

      {confirming && (
        <div role="dialog" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="font-medium text-amber-900">Update the baseline?</p>
          <p className="mt-1 text-amber-900">
            The whole website is captured again and becomes the new reference (saved as <strong>v{props.nextVersion}</strong>). The current version is
            <strong> kept in history</strong> and can be restored at any time.
          </p>
          <div className="mt-3 flex gap-2">
            <button className="btn-primary" onClick={saveBaseline} disabled={busy}>Yes, update baseline</button>
            <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</div>}
      {jobId && (
        <div className="border-t border-gray-100 pt-4">
          <JobProgress jobId={jobId} />
          <button className="mt-2 text-xs text-gray-500 hover:underline" onClick={() => setJobId(null)}>Dismiss</button>
        </div>
      )}
    </Section>
  );
}

export function RestoreBaselineButton({ websiteId, runId, version }: { websiteId: number; runId: number; version: number | null }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        className="btn py-0.5 text-xs"
        onClick={async () => {
          if (!confirm(`Make baseline v${version} the active baseline? Other versions are kept.`)) return;
          const r = await fetch(`/api/websites/${websiteId}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId }) });
          if (!r.ok) setErr((await r.json()).error);
          router.refresh();
        }}
      >
        Restore as active
      </button>
      {err && <span className="ml-2 text-xs text-red-700">{err}</span>}
    </>
  );
}

/** Continue an interrupted baseline: already captured pages are kept, only the remaining pages are captured. */
export function ResumeBaselineButton({ websiteId, runId }: { websiteId: number; runId: number }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        className="btn border-emerald-300 py-0.5 text-xs text-emerald-700 hover:bg-emerald-50"
        title="Capture only the pages that were not captured yet"
        onClick={async () => {
          const r = await fetch(`/api/websites/${websiteId}/baseline`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resumeRunId: runId }) });
          if (!r.ok) setErr((await r.json()).error);
          router.refresh();
        }}
      >
        Resume capture
      </button>
      {err && <span className="ml-2 text-xs text-red-700">{err}</span>}
    </>
  );
}
