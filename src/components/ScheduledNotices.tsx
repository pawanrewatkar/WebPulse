import { getRepo } from "@core/db";
import { nextDue } from "@core/schedule";
import ScheduledBanner, { type ActiveRun, type ScheduledRun, type UpcomingRun } from "./ScheduledBanner";

/** Server part of the scheduled-run message: scheduled comparisons running now, and those finished in the last 7 days. */
export default async function ScheduledNotices() {
  try {
    const repo = getRepo();
    const since = Date.now() - 24 * 3600_000; // finished-run messages show for 24 hours only
    const all = await repo.listJobs({ limit: 300 });
    const activeJobs = all.filter((j) => j.type === "compare" && j.payload?.scheduled && (j.status === "running" || j.status === "queued"));
    const jobs = all.filter(
      (j) => j.type === "compare" && j.payload?.scheduled && j.finishedAt && Date.parse(j.finishedAt) > since && (j.status === "completed" || j.status === "failed"),
    );
    const websites = await repo.listWebsites();
    // Hide results whose comparison was deleted (their report link would not open).
    const existing = new Set((await repo.listComparisons()).map((c) => c.id));
    const active: ActiveRun[] = activeJobs.map((j) => ({
      jobId: j.id,
      website: websites.find((w) => w.id === j.websiteId)?.name ?? "website",
      queued: j.status === "queued",
      progress: j.progress ?? 0,
      message: j.message ?? "",
      pages: Array.isArray(j.payload?.urls) ? (j.payload.urls as string[]).length : null,
    }));
    const runs: ScheduledRun[] = jobs.filter((j) => j.status !== "completed" || existing.has(j.result?.comparisonId as number)).map((j) => ({
      jobId: j.id,
      website: websites.find((w) => w.id === j.websiteId)?.name ?? "website",
      ok: j.status === "completed",
      finishedAt: j.finishedAt!,
      message: j.error ?? j.message ?? "",
      comparisonId: typeof j.result?.comparisonId === "number" ? j.result.comparisonId : null,
      changes: typeof j.result?.totalChanges === "number" ? j.result.totalChanges : null,
    }));
    const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const upcoming: UpcomingRun[] = websites
      .map((w) => ({ w, s: w.settings.schedule, next: nextDue(w.settings.schedule) }))
      .filter((x) => x.next && x.s?.enabled)
      .sort((a, b) => a.next!.getTime() - b.next!.getTime())
      .map(({ w, s, next }) => ({
        websiteId: w.id,
        website: w.name,
        next: next!.toISOString(),
        repeat: s.frequency === "once" ? "Once" : s.frequency === "daily" ? `Every day at ${s.time}` : `Every ${DAYS[s.weekday]} at ${s.time}`,
        scope: s.scope === "selected" ? `${s.urls.length} page(s)` : "Whole website",
        devices: s.devices === "both" ? "Desktop + mobile" : s.devices === "desktop" ? "Desktop" : "Mobile",
        noBaseline: !w.activeBaselineId,
      }));
    return <ScheduledBanner runs={runs} active={active} upcoming={upcoming} />;
  } catch {
    return null; // never block a page because of the notice
  }
}
