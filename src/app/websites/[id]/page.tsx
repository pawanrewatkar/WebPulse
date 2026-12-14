import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepo } from "@core/db";
import { Empty, PageHeader, Section, StatusBadge } from "@/components/ui";
import WebsiteActions, { RestoreBaselineButton, ResumeBaselineButton } from "@/components/WebsiteActions";
import WorkerStatus from "@/components/WorkerStatus";
import ScheduleCard from "@/components/ScheduleCard";
import { nextDue } from "@core/schedule";
import IgnoreRules from "@/components/IgnoreRules";
import DeleteWebsiteButton from "@/components/DeleteWebsiteButton";
import DeleteBaselineButton from "@/components/DeleteBaselineButton";
import PaginatedTable from "@/components/Paginated";
import { fmtDate, fmtDuration } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function WebsitePage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const repo = getRepo();
  const website = await repo.getWebsite(id);
  if (!website) notFound();
  const [runs, comparisons, activeJob, jobs] = await Promise.all([
    repo.listRuns(id),
    repo.listComparisons(id),
    repo.hasActiveJob(id),
    repo.listJobs({ websiteId: id, limit: 200 }),
  ]);
  const baselines = runs.filter((r) => r.kind === "baseline");
  const otherRuns = runs.filter((r) => r.kind !== "baseline");
  const usableBaselines = baselines.filter((b) => b.status === "completed" || b.status === "partial");
  const s = website.settings;
  const activeVersion = baselines.find((b) => b.id === website.activeBaselineId)?.version ?? null;
  // Suggestions for "Update selected pages": what the latest finished comparison found.
  const latestCmp = comparisons.find((c) => c.status === "completed" && c.summary);
  const sugg = { update: new Set<string>(), add: new Set<string>(), remove: new Set<string>() };
  for (const p of latestCmp?.summary?.pages ?? []) {
    if (p.status === "changed" || p.status === "http_error") sugg.update.add(p.urlKey);
    else if (p.status === "new_page") sugg.add.add(p.urlKey);
    else if (p.status === "removed") sugg.remove.add(p.urlKey);
  }
  const pathOf = (u: string) => {
    try {
      return new URL(u).pathname + new URL(u).search;
    } catch {
      return u;
    }
  };

  return (
    <div className="space-y-6">
      <WorkerStatus />
      <PageHeader
        title={website.name}
        subtitle={<a href={website.baseUrl} target="_blank" rel="noreferrer" className="hover:underline">{website.baseUrl}</a>}
        actions={
          <>
            <Link className="btn" href={`/explorer?website=${id}`}>Baseline Explorer</Link>
            <Link className="btn" href={`/websites/${id}/edit`}>Settings</Link>
            <DeleteWebsiteButton websiteId={id} name={website.name} baselines={baselines.length} comparisons={comparisons.length} busy={!!activeJob} />
          </>
        }
      />

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600">
        <span>Access: <strong>{s.auth ? `Login (${website.credentialsUsername ?? "no credentials"})` : "Public"}</strong></span>
        <span>Devices: <strong>{s.devices.join(", ")}</strong></span>
        <span>Pages: <strong>{s.maxPages >= 1000 ? "Whole website" : `up to ${s.maxPages} (link depth ${s.maxDepth})`}</strong></span>
        <span>Pages from: <strong>{s.discoveryMode === "navigation" ? "menus (2 levels)" : s.discoveryMode === "sitemap" || !s.followLinks ? "sitemap only" : "sitemap + all links"}</strong></span>
        {s.includeUrls.length > 0 && <span>Manual URLs: <strong>{s.includeUrls.length}</strong></span>}
        {s.excludePatterns.length > 0 && <span>Exclusions: <strong>{s.excludePatterns.length}</strong></span>}
      </div>

      <WebsiteActions
        websiteId={id}
        hasActiveBaseline={!!website.activeBaselineId}
        activeBaselineId={website.activeBaselineId}
        nextVersion={(baselines[0]?.version ?? 0) + 1}
        baselines={usableBaselines.map((b) => ({ id: b.id, version: b.version, label: b.label, createdAt: b.createdAt }))}
        activeJobId={activeJob?.id ?? null}
        baseUrl={website.baseUrl}
        activeVersion={activeVersion}
        suggestions={{ update: [...sugg.update], add: [...sugg.add], remove: [...sugg.remove], comparedOn: latestCmp ? fmtDate(latestCmp.createdAt) : null }}
      />

      <div className="mb-5">
        <ScheduleCard
          websiteId={id}
          schedule={website.settings.schedule}
          nextRun={(() => { const d = nextDue(website.settings.schedule); return d ? d.toLocaleString("en-GB", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : null; })()}
          hasBaseline={!!website.activeBaselineId}
          baselineId={website.activeBaselineId ?? null}
        />
      </div>

      <Section title="Baseline versions & history" subtitle="Every saved version, what changed in it and which one is active" color="indigo">
        <PaginatedTable
          bare
          label="baseline versions"
          headers={["Version", "What changed", "Status", "Pages", "Saved", "Duration", ""]}
          rows={baselines.map((b) => ({
            key: b.id,
            cells: (
              <>
                <td className="font-medium">v{b.version} {b.id === website.activeBaselineId && <span className="badge ml-1 bg-blue-100 text-blue-800">active</span>}</td>
                <td className="max-w-md">
                  {b.updateInfo ? (
                    <>
                      <div className="font-medium text-slate-800">
                        Updated from v{b.updateInfo.basedOnVersion}
                        {b.updateInfo.source === "comparison" ? " (accepted from a comparison)" : ""}:{" "}
                        <span className="font-normal text-slate-600">
                          {[
                            b.updateInfo.updated.length && `${b.updateInfo.updated.length} updated`,
                            b.updateInfo.added.length && `${b.updateInfo.added.length} added`,
                            b.updateInfo.removed.length && `${b.updateInfo.removed.length} removed`,
                            b.updateInfo.kept.length && `${b.updateInfo.kept.length} kept (could not be captured)`,
                          ].filter(Boolean).join(", ") || "no page changes"}
                        </span>
                      </div>
                      {b.note && <div className="mt-0.5 text-sm text-indigo-800">“{b.note}”</div>}
                      <details className="mt-1 text-xs text-slate-600">
                        <summary className="cursor-pointer text-indigo-700 hover:underline">Show pages</summary>
                        <ul className="mt-1 space-y-0.5">
                          {b.updateInfo.updated.map((u) => <li key={"u" + u}><span className="text-emerald-700">↻ updated</span> {pathOf(u)}</li>)}
                          {b.updateInfo.added.map((u) => <li key={"a" + u}><span className="text-sky-700">+ added</span> {pathOf(u)}</li>)}
                          {b.updateInfo.removed.map((u) => <li key={"r" + u}><span className="text-rose-700">− removed</span> {pathOf(u)}</li>)}
                          {b.updateInfo.kept.map((u) => <li key={"k" + u}><span className="text-amber-700">! not captured, previous kept</span> {pathOf(u)}</li>)}
                        </ul>
                      </details>
                    </>
                  ) : (
                    <>
                      <div className="font-medium text-slate-800">Full capture of the website</div>
                      {b.label && !/^Baseline v\d+$/.test(b.label) && <div className="mt-0.5 text-sm text-indigo-800">“{b.label}”</div>}
                    </>
                  )}
                </td>
                <td><StatusBadge status={b.status} />{b.error && <div className="mt-1 max-w-xs text-xs text-red-700">{b.error}</div>}</td>
                <td title="page × device captures">{b.stats.captured ?? 0} captures{b.stats.failed ? <span className="text-red-700"> · {b.stats.failed} failed</span> : null}{b.stats.httpErrors ? <span className="text-orange-700"> · {b.stats.httpErrors} HTTP err</span> : null}</td>
                <td className="whitespace-nowrap text-gray-600">{fmtDate(b.finishedAt ?? b.createdAt)}</td>
                <td>{fmtDuration(b.stats.durationMs)}</td>
                <td className="space-x-2 whitespace-nowrap text-right">
                  {(b.status === "completed" || b.status === "partial") && (
                    <>
                      <Link className="btn py-0.5 text-xs" href={`/explorer?website=${id}&run=${b.id}`}>Explore</Link>
                      {b.id !== website.activeBaselineId && <RestoreBaselineButton websiteId={id} runId={b.id} version={b.version} />}
                    </>
                  )}
                  {b.status !== "completed" && b.status !== "queued" && !activeJob && <ResumeBaselineButton websiteId={id} runId={b.id} />}
                  {b.status !== "queued" && (b.status !== "running" || !activeJob) && (
                    <DeleteBaselineButton
                      websiteId={id}
                      runId={b.id}
                      version={b.version}
                      comparisons={comparisons.filter((c) => c.baselineRunId === b.id).length}
                      busy={!!activeJob}
                      isActive={b.id === website.activeBaselineId}
                      nextActiveVersion={usableBaselines.find((x) => x.id !== b.id)?.version ?? null}
                    />
                  )}
                </td>
              </>
            ),
          }))}
          empty={<Empty>No baselines yet. Use “Capture baseline” to capture the first one.</Empty>}
        />
      </Section>

      <Section title="Comparisons" subtitle="Results of each Compare Website run – click a date to open it" color="amber">
        <PaginatedTable
          bare
          label="comparisons"
          headers={["Compared on", "Baseline", "Status", "Changes", "Pages changed", "Failed"]}
          rows={comparisons.map((c) => {
            const b = baselines.find((r) => r.id === c.baselineRunId);
            return {
              key: c.id,
              cells: (
                <>
                  <td className="whitespace-nowrap"><Link href={`/comparisons/${c.id}`} className="font-medium text-blue-700 hover:underline" title="Open comparison results">{fmtDate(c.createdAt)}</Link></td>
                  <td>v{b?.version ?? "?"}</td>
                  <td><StatusBadge status={c.status} /></td>
                  <td>{c.summary?.totalChanges ?? "—"}</td>
                  <td>{c.summary ? `${c.summary.pagesChanged} / ${c.summary.pagesCompared}` : "—"}</td>
                  <td>{c.summary?.pagesFailed ? <span className="text-red-700">{c.summary.pagesFailed}</span> : 0}</td>
                </>
              ),
            };
          })}
          empty={<Empty>No comparisons yet.</Empty>}
        />
      </Section>

      {otherRuns.length > 0 && (
        <Section title="Other captures" subtitle="Pages captured during comparisons and manual “capture now” checks" color="sky">
          <PaginatedTable
            bare
            label="captures"
            headers={["Kind", "Status", "Pages", "Date", ""]}
            rows={otherRuns.map((r) => ({
              key: r.id,
              cells: (
                <>
                  <td>{r.kind}</td>
                  <td><StatusBadge status={r.status} /></td>
                  <td>{r.stats.captured ?? 0}{r.stats.failed ? ` · ${r.stats.failed} failed` : ""}</td>
                  <td className="text-gray-600">{fmtDate(r.createdAt)}</td>
                  <td className="text-right"><Link className="btn py-0.5 text-xs" href={`/explorer?website=${id}&run=${r.id}`}>Explore</Link></td>
                </>
              ),
            }))}
          />
        </Section>
      )}

      <IgnoreRules websiteId={id} />

      <Section title="Recent jobs" subtitle="Background work for this website – click a message for its log" color="slate">
        <PaginatedTable
          bare
          label="jobs"
          headers={["Type", "Status", "Message", "Created"]}
          rows={jobs.map((j) => ({
            key: j.id,
            cells: (
              <>
                <td>{j.type}</td>
                <td><StatusBadge status={j.status} /></td>
                <td className="max-w-lg truncate"><Link href={`/jobs/${j.id}`} className="text-blue-700 hover:underline" title="Open job details and log">{j.error ?? j.message ?? "View details"}</Link></td>
                <td className="text-gray-500">{fmtDate(j.createdAt)}</td>
              </>
            ),
          }))}
          empty={<Empty>No jobs yet.</Empty>}
        />
      </Section>
    </div>
  );
}
