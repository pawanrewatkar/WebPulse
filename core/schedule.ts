import { getRepo } from "./db";
import type { WebsiteSettings } from "./settings";

type Schedule = WebsiteSettings["schedule"];

/** The latest scheduled time that is not in the future (null when the schedule is off). */
export function lastDue(s: Schedule | undefined, now = new Date()): Date | null {
  if (!s?.enabled) return null;
  const [h, m] = s.time.split(":").map(Number);
  if (s.frequency === "once") {
    if (!s.date) return null;
    const [y, mo, da] = s.date.split("-").map(Number);
    const d = new Date(y, mo - 1, da, h, m, 0, 0);
    return d <= now ? d : null;
  }
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (s.frequency === "weekly") d.setDate(d.getDate() - ((d.getDay() - s.weekday + 7) % 7));
  if (d > now) d.setDate(d.getDate() - (s.frequency === "weekly" ? 7 : 1));
  return d;
}

/** The next scheduled time after now, for display. */
export function nextDue(s: Schedule | undefined, now = new Date()): Date | null {
  if (s?.enabled && s.frequency === "once") {
    if (!s.date) return null;
    const [h, m] = s.time.split(":").map(Number);
    const [y, mo, da] = s.date.split("-").map(Number);
    const d = new Date(y, mo - 1, da, h, m, 0, 0);
    return d > now ? d : null;
  }
  const last = lastDue(s, now);
  if (!last) return null;
  const d = new Date(last);
  d.setDate(d.getDate() + (s!.frequency === "weekly" ? 7 : 1));
  return d;
}

/**
 * Queues the scheduled comparisons that are due. A due time is run once (also after the computer was off:
 * the missed run happens when the worker starts). Websites without an active baseline or with a running job wait.
 */
export async function enqueueDueSchedules(log: { info: (m: string) => void }): Promise<void> {
  const repo = getRepo();
  for (const w of await repo.listWebsites()) {
    const s = w.settings.schedule;
    const due = lastDue(s);
    if (!due || !w.activeBaselineId) continue;
    if (s.since && due <= new Date(s.since)) continue;
    const key = due.toISOString();
    const recent = await repo.listJobs({ websiteId: w.id, limit: 200 });
    if (recent.some((j) => j.payload?.scheduledFor === key)) continue;
    if (await repo.hasActiveJob(w.id)) continue;
    await repo.enqueueJob("compare", w.id, {
      baselineRunId: w.activeBaselineId,
      scheduled: true,
      scheduledFor: key,
      checkSpacing: false,
      checkHidden: false,
      ...(s.checkUI ? { checkUI: true } : {}),
      ...(s.scope === "selected" && s.urls.length ? { urls: s.urls } : {}),
      ...(s.devices !== "both" ? { devices: [s.devices] } : {}),
    });
    log.info(`Scheduled comparison queued for ${w.name} (due ${due.toLocaleString()})`);
    // A one-time schedule is finished once queued: switch it off so it can never run again.
    if (s.frequency === "once") await repo.updateWebsite(w.id, { settings: { ...w.settings, schedule: { ...s, enabled: false, since: null } } });
  }
}
