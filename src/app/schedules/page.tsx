import Link from "next/link";
import { getRepo } from "@core/db";
import { Empty, PageHeader } from "@/components/ui";
import ScheduleCard from "@/components/ScheduleCard";
import { nextDue } from "@core/schedule";

export const dynamic = "force-dynamic";

/** All websites' schedules in one place: each website keeps its own settings (pages, devices, checks, time). */
export default async function SchedulesPage() {
  const websites = await getRepo().listWebsites();
  const fmt = (d: Date | null) => (d ? d.toLocaleString("en-GB", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : null);
  return (
    <div>
      <PageHeader title="Schedules" subtitle="Set automatic comparisons for several websites from one place. Each website has its own settings; if several run at the same time they are queued and run one after another." />
      {websites.length === 0 ? (
        <Empty>No websites yet.</Empty>
      ) : (
        <div className="space-y-4">
          {websites.map((w) => (
            <div key={w.id}>
              <div className="mb-1 flex items-baseline gap-2">
                <Link href={`/websites/${w.id}`} className="font-semibold text-slate-900 hover:underline">{w.name}</Link>
                <span className="text-xs text-slate-500">{w.baseUrl}</span>
              </div>
              <ScheduleCard websiteId={w.id} schedule={w.settings.schedule} nextRun={fmt(nextDue(w.settings.schedule))} hasBaseline={!!w.activeBaselineId} baselineId={w.activeBaselineId ?? null} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
