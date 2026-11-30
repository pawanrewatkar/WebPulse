"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import JobProgress from "./JobProgress";
import { Section } from "./ui";
import BaselineUpdateDialog, { type UpdateSuggestions } from "./BaselineUpdateDialog";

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
          <h3 className="font-semibold">B. Compare Website</h3>
          <p className="min-h-10 text-sm text-gray-600">Recrawl the website now and compare it against a saved baseline.</p>
          <select className="input" value={baselineId} onChange={(e) => setBaselineId(Number(e.target.value))} disabled={!props.baselines.length}>
            {!props.baselines.length && <option value="">No baselines yet</option>}
            {props.baselines.map((b) => (
              <option key={b.id} value={b.id}>
                v{b.version} {b.label ? `– ${b.label}` : ""} ({new Date(b.createdAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}){b.id === props.activeBaselineId ? " · active" : ""}
              </option>
            ))}
          </select>
          <button className="btn-primary" disabled={busy || !!jobId || !baselineId} onClick={() => post(`/api/websites/${props.websiteId}/compare`, { baselineRunId: baselineId })}>
            Compare Website
          </button>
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
