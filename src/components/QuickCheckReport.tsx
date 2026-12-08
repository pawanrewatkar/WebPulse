"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { QuickCheckResult, SourceChange } from "@core/compare/source";
import { pathOf } from "./PagePicker";

const KIND: Record<string, string> = { title: "Page title", description: "Meta description", headings: "Headings", text: "Text", links: "Links", images: "Images", formFields: "Form fields" };
const STATUS: Record<string, [string, string]> = {
  changed: ["Changed", "bg-amber-100 text-amber-800"],
  removed: ["Removed (404/410)", "bg-rose-100 text-rose-800"],
  http_error: ["HTTP error", "bg-orange-100 text-orange-800"],
  failed: ["Could not load", "bg-slate-200 text-slate-700"],
  no_source: ["No saved source", "bg-slate-100 text-slate-600"],
  unchanged: ["Unchanged", "bg-emerald-100 text-emerald-800"],
};

const q = (s: string) => `“${s.length > 160 ? s.slice(0, 160) + "…" : s}”`;

/** One readable line per change: "changed from → to" when a line was replaced in the same place, with where it is on the page. */
function ChangeLines({ c }: { c: SourceChange }) {
  const near = c.near ?? {};
  const label = new Set(c.labels ?? []);
  const what = (x: string) => (label.has(x) ? "Form field label " : c.kind === "headings" ? "Heading " : c.kind === "text" ? "Text " : "");
  const where = (x: string) => (near[x] ? <span className="text-slate-500"> — below {q(near[x])}</span> : null);
  const added = [...c.added];
  const rows: React.ReactNode[] = [];
  c.removed.forEach((x, i) => {
    const j = near[x] ? added.findIndex((y) => near[y] === near[x]) : -1;
    if (j >= 0) {
      const [y] = added.splice(j, 1);
      rows.push(<div key={"c" + i} className="break-all">✎ {what(x)}changed from <span className="text-rose-700 line-through">{q(x)}</span> to <span className="text-emerald-700">{q(y)}</span>{where(x)}</div>);
    } else rows.push(<div key={"r" + i} className="break-all"><span className="text-rose-700">− {what(x)}removed: {q(x)}</span>{where(x)}</div>);
  });
  added.forEach((y, i) => rows.push(<div key={"a" + i} className="break-all"><span className="text-emerald-700">+ {what(y)}added: {q(y)}</span>{where(y)}</div>));
  return <>{rows}</>;
}

/** Results of "Quick check (source code)", with a button to run the full comparison on the changed pages. */
export default function QuickCheckReport({ result, websiteId }: { result: QuickCheckResult; websiteId: number }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flagged = result.pages.filter((p) => p.status !== "unchanged" && p.status !== "no_source");
  const changedUrls = result.pages.filter((p) => p.status === "changed").map((p) => p.url);

  async function fullCheck() {
    setBusy(true);
    const r = await fetch(`/api/websites/${websiteId}/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baselineRunId: result.baselineRunId, urls: changedUrls }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(d.error ?? `Request failed (${r.status})`);
    router.push(`/jobs/${d.job.id}`);
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="badge bg-indigo-100 text-indigo-800">vs baseline v{result.baselineVersion}</span>
        <span className="badge bg-amber-100 text-amber-800">{result.changed} changed</span>
        <span className="badge bg-emerald-100 text-emerald-800">{result.checked - result.changed - result.failed} unchanged</span>
        {result.failed > 0 && <span className="badge bg-slate-200 text-slate-700">{result.failed} could not be loaded</span>}
        {result.noSource > 0 && <span className="badge bg-slate-100 text-slate-600">{result.noSource} without saved source</span>}
        {changedUrls.length > 0 && (
          <button className="btn-primary ml-auto" disabled={busy} onClick={fullCheck} title="Screenshots and full detection for the changed pages only">
            {busy ? "Starting…" : `Run full comparison on ${changedUrls.length} changed page(s)`}
          </button>
        )}
      </div>
      {err && <p className="text-rose-700">{err}</p>}
      {result.noSource > 0 && (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600">
          Pages without saved source were captured before this feature existed. Update the baseline once to include them in quick checks.
        </p>
      )}
      <p className="text-xs text-slate-500">
        Quick check compares the page source (text, headings, links, images, form fields, title, description). It does not see visual/CSS changes or content added
        by scripts – use the full comparison for those.
      </p>
      {flagged.length === 0 ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">No source changes found.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {flagged.map((p) => (
            <li key={p.url} className="px-3 py-2">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                  <span className={`badge ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span>
                  <span className="font-medium">{pathOf(p.url)}</span>
                  {p.changes && <span className="text-xs text-slate-500">{p.changes.map((c) => KIND[c.kind]).join(", ")}</span>}
                  {p.error && <span className="text-xs text-slate-500">{p.error}</span>}
                </summary>
                {p.changes?.map((c) => (
                  <div key={c.kind} className="mt-2 pl-2">
                    <div className="text-xs font-semibold text-slate-700 uppercase">{KIND[c.kind]}</div>
                    <ChangeLines c={c} />
                  </div>
                ))}
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
