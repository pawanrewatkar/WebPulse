import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepo } from "@core/db";
import JobProgress from "@/components/JobProgress";
import QuickCheckReport from "@/components/QuickCheckReport";
import type { QuickCheckResult } from "@core/compare/source";
import { PageHeader, Section } from "@/components/ui";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

const JOB_TYPE_LABEL: Record<string, string> = {
  baseline: "Baseline",
  compare: "Full comparison",
  capture: "Capture",
  recompare: "Re-comparison",
  baseline_update: "Baseline update",
  discover: "Find pages",
  quick_compare: "Quick check (source code)",
};

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const job = await getRepo().getJob(Number((await params).id));
  if (!job) notFound();
  const website = job.websiteId ? await getRepo().getWebsite(job.websiteId) : null;
  return (
    <div className="space-y-4">
      <PageHeader
        title={`${JOB_TYPE_LABEL[job.type] ?? job.type} – ${website?.name ?? "deleted website"} – ${fmtDate(job.createdAt)}`}
        subtitle={website ? <Link className="hover:underline" href={`/websites/${website.id}`}>Open {website.name}</Link> : undefined}
      />
      {job.type === "quick_compare" && job.status === "completed" && job.result && (job.result as { pages?: unknown }).pages ? (
        <Section title="Quick check results" subtitle="Pages whose source code changed compared with the baseline" color="amber">
          <QuickCheckReport result={job.result as unknown as QuickCheckResult} websiteId={job.websiteId!} />
        </Section>
      ) : null}
      <Section title="Progress & log" subtitle="Live status of this job and every step the worker recorded" color="slate">
        <JobProgress jobId={job.id} showLogs refreshOnDone={false} />
      </Section>
    </div>
  );
}
