import Link from "next/link";
import { getRepo } from "@core/db";
import { Empty, PageHeader, Section, StatusBadge } from "@/components/ui";
import PaginatedTable from "@/components/Paginated";
import WorkerStatus from "@/components/WorkerStatus";
import DeleteRowButton from "@/components/DeleteRowButton";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const repo = getRepo();
  const [jobs, websites] = await Promise.all([repo.listJobs({ limit: 500 }), repo.listWebsites()]); // newest first
  return (
    <div>
      <WorkerStatus />
      <PageHeader title="Jobs" subtitle="Background crawl and comparison jobs processed by the worker." />
      <Section title="All jobs" subtitle="Click a message to see the job details and full log" color="slate">
      <PaginatedTable
        bare
        label="jobs"
        headers={["Type", "Website", "Status", "Progress", "Message", "Created", "Finished", ""]}
        rows={jobs.map((j) => ({
          key: j.id,
          cells: (
            <>
              <td className="whitespace-nowrap">{j.type.replace("_", " ")}</td>
              <td>{websites.find((w) => w.id === j.websiteId)?.name ?? "—"}</td>
              <td><StatusBadge status={j.status} /></td>
              <td>{Math.round(j.progress * 100)}%</td>
              <td><Link href={`/jobs/${j.id}`} className="block max-w-[15rem] truncate text-blue-700 hover:underline" title="Open job details and log">{j.error ?? j.message ?? "View details"}</Link></td>
              <td className="text-sm text-gray-500">{fmtDate(j.createdAt)}</td>
              <td className="text-sm text-gray-500">{fmtDate(j.finishedAt)}</td>
              <td className="whitespace-nowrap"><DeleteRowButton url={`/api/jobs/${j.id}`} disabled={j.status === "queued" || j.status === "running"} disabledTitle="Cancel it or wait for it to finish first" confirmText="Delete this job and its log? Baselines and comparisons it created are kept." /></td>
            </>
          ),
        }))}
        empty={<Empty>No jobs yet.</Empty>}
      />
      </Section>
    </div>
  );
}
