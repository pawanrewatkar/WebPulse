import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepo } from "@core/db";
import ComparisonView from "@/components/ComparisonView";
import { PageHeader, Section, Stat, StatusBadge } from "@/components/ui";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function ComparisonPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const repo = getRepo();
  const cmp = await repo.getComparison(id);
  if (!cmp) notFound();
  const [website, baseline, current] = await Promise.all([repo.getWebsite(cmp.websiteId), repo.getRun(cmp.baselineRunId), repo.getRun(cmp.currentRunId)]);
  const s = cmp.summary;
  // Nothing to review: show one clear "no changes" card instead of empty tables.
  const clean = cmp.status === "completed" && !!s && s.totalChanges === 0 && !s.pagesFailed && !s.pagesNew && !s.pagesRemoved;
  return (
    <div className="space-y-5">
      <PageHeader
        title={`${website?.name ?? "Website"} – compared ${fmtDate(cmp.createdAt)}`}
        subtitle={
          <>
            Baseline v{baseline?.version} ({fmtDate(baseline?.finishedAt ?? baseline?.createdAt)}) → current crawl {fmtDate(current?.finishedAt ?? current?.createdAt)} ·{" "}
            <StatusBadge status={cmp.status} />
            {current && current.status !== "completed" && <span className="ml-2 text-amber-800">Current crawl status: {current.status}{current.error ? ` – ${current.error}` : ""}</span>}
          </>
        }
        actions={
          cmp.status === "completed" ? (
            <>
              <a className="pill pill-lg pill-solid-emerald" href={`/api/comparisons/${cmp.id}/report?format=xlsx`} title="Spreadsheet listing every change, page by page">
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4"><path d="M10.75 2.75a.75.75 0 0 0-1.5 0v8.69L6.28 8.47a.75.75 0 0 0-1.06 1.06l4.25 4.25a.75.75 0 0 0 1.06 0l4.25-4.25a.75.75 0 1 0-1.06-1.06l-2.97 2.97V2.75Z" /><path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" /></svg>
                {clean ? "Report (Excel)" : "Changes report (Excel)"}
              </a>
              {!clean && <a className="pill pill-lg pill-solid-rose" href={`/api/comparisons/${cmp.id}/report?format=pdf`} title="Detailed report of the changes only: zoomed-in before/after pictures, Was/Now text and what to do">
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4"><path d="M10.75 2.75a.75.75 0 0 0-1.5 0v8.69L6.28 8.47a.75.75 0 0 0-1.06 1.06l4.25 4.25a.75.75 0 0 0 1.06 0l4.25-4.25a.75.75 0 1 0-1.06-1.06l-2.97 2.97V2.75Z" /><path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" /></svg>
                Changes report (PDF)
              </a>}
              <a className="pill pill-lg pill-solid-violet" href={`/api/comparisons/${cmp.id}/report?format=shots`} title="Every page, changed or not: whole baseline and current screenshot side by side, changes boxed">
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4"><path d="M10.75 2.75a.75.75 0 0 0-1.5 0v8.69L6.28 8.47a.75.75 0 0 0-1.06 1.06l4.25 4.25a.75.75 0 0 0 1.06 0l4.25-4.25a.75.75 0 1 0-1.06-1.06l-2.97 2.97V2.75Z" /><path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" /></svg>
                All pages – screenshots (PDF)
              </a>
              <Link className="pill pill-lg pill-solid-sky" href={`/explorer?website=${cmp.websiteId}&run=${cmp.baselineRunId}&compare=${cmp.currentRunId}&focus=compare`} title="Compare baseline and current pages side by side">
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4"><path d="M3 4.25A2.25 2.25 0 0 1 5.25 2h2.5A2.25 2.25 0 0 1 10 4.25v11.5A2.25 2.25 0 0 1 7.75 18h-2.5A2.25 2.25 0 0 1 3 15.75V4.25Zm8.5 0A2.25 2.25 0 0 1 13.75 2h1A2.25 2.25 0 0 1 17 4.25v11.5A2.25 2.25 0 0 1 14.75 18h-1a2.25 2.25 0 0 1-2.25-2.25V4.25Z" /></svg>
                Open in Explorer
              </Link>
            </>
          ) : undefined
        }
      />
      {cmp.error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{cmp.error}</div>}
      {clean && s && (
        <div className="overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center gap-4 bg-linear-to-r from-emerald-500 to-teal-500 px-6 py-5 text-white">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/20 text-3xl ring-2 ring-white/50" aria-hidden="true">✓</span>
            <div className="min-w-60 flex-1">
              <div className="text-2xl font-bold">No changes found</div>
              <div className="text-white/90">
                All {s.pages.length} page view(s) look the same as baseline v{baseline?.version}. Nothing to review.
              </div>
            </div>
          </div>
          <div className="space-y-4 p-6">
            <p className="text-sm text-slate-600">
              Checked: text, images, sections, forms, buttons, links and colours, plus a picture-by-picture comparison of every page.
              Download <strong>All pages – screenshots (PDF)</strong> above as proof of what was checked.
            </p>
            <div className="flex flex-wrap gap-2">
              {s.pages.map((p) => (
                <span key={`${p.urlKey}|${p.device}`} className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-sm text-emerald-900" title={p.url}>
                  <span aria-hidden="true">✓</span>
                  {p.url.replace(/^https?:\/\/(www\.)?[^/]+/, "") || "/"}
                  <span className="rounded-full bg-white px-2 text-xs text-slate-600">{p.device}</span>
                </span>
              ))}
            </div>
            {s.autoIgnored ? <p className="text-xs text-slate-500">{s.autoIgnored} difference(s) were left out by your “always ignore” rules.</p> : null}
            {s.existingBrokenLinks && s.existingBrokenLinks.length > 0 && (
              <p className="text-xs text-slate-500">{s.existingBrokenLinks.length} broken link(s) were already broken in the baseline (not counted as changes).</p>
            )}
          </div>
        </div>
      )}
      {s && !clean && (
        <Section n={1} title="Overview" subtitle="How many differences were found compared with the baseline" color="indigo">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
          <Stat label="Changes" value={s.totalChanges} accent="indigo" />
          <Stat label="Critical" value={s.bySeverity.critical ?? 0} tone={s.bySeverity.critical ? "text-red-700" : undefined} accent="rose" />
          <Stat label="High" value={s.bySeverity.high ?? 0} tone={s.bySeverity.high ? "text-orange-700" : undefined} accent="amber" />
          <Stat label="Pages changed" value={`${s.pagesChanged}/${s.pages.length}`} accent="violet" />
          <Stat label="New pages" value={s.pagesNew} accent="sky" />
          <Stat label="Removed (404/410)" value={s.pagesRemoved} tone={s.pagesRemoved ? "text-red-700" : undefined} accent="fuchsia" />
          <Stat label="Crawl failures" value={s.pagesFailed} tone={s.pagesFailed ? "text-red-700" : undefined} accent="slate" />
        </div>
      {s.pagesFailed > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {s.pagesFailed} page view(s) could not be loaded during the current crawl. They are listed as <strong>crawl failed – not verified</strong> and are
          <strong> not</strong> reported as removed. Re-run the comparison or check them manually.
        </div>
      )}
      {s.existingBrokenLinks && s.existingBrokenLinks.length > 0 && (
        <details className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          <summary className="cursor-pointer font-medium">
            Existing issues: {s.existingBrokenLinks.length} broken link(s) were already broken when the baseline was saved (not counted as changes)
          </summary>
          <ul className="mt-2 space-y-1">
            {s.existingBrokenLinks.map((l) => (
              <li key={l.url} className="break-all">
                <a href={l.url} target="_blank" rel="noreferrer" className="underline">{l.url}</a> → {l.status ? `HTTP ${l.status}` : l.error ?? "request failed"}
              </li>
            ))}
          </ul>
        </details>
      )}
      {s.autoIgnored ?<p className="text-xs text-gray-500">{s.autoIgnored} change(s) were automatically ignored by your “always ignore” rules (shown when “include ignored” is ticked).</p> : null}
        </Section>
      )}
      {cmp.status === "completed" && s && !clean && <ComparisonView comparisonId={cmp.id} websiteId={cmp.websiteId} baselineRunId={cmp.baselineRunId} currentRunId={cmp.currentRunId} pages={s.pages} baseUrl={website?.baseUrl ?? ""} />}
    </div>
  );
}
