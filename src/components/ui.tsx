import { STATUS_STYLE, SEVERITY_STYLE } from "@/lib/format";

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <span className={`badge ${STATUS_STYLE[status] ?? "bg-gray-100 text-gray-700"}`}>{label ?? status.replace(/_/g, " ")}</span>;
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <span className={`badge ${SEVERITY_STYLE[severity] ?? ""}`}>{severity}</span>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">{children}</div>;
}

const SECTION_COLORS = { // eslint-disable-line @typescript-eslint/no-unused-vars
  indigo: { bar: "from-indigo-500 to-violet-500", badge: "from-indigo-500 to-violet-600", head: "from-indigo-50/80" },
  violet: { bar: "from-violet-500 to-fuchsia-500", badge: "from-violet-500 to-fuchsia-600", head: "from-violet-50/80" },
  amber: { bar: "from-amber-400 to-orange-500", badge: "from-amber-400 to-orange-500", head: "from-amber-50/80" },
  sky: { bar: "from-sky-400 to-blue-500", badge: "from-sky-500 to-blue-600", head: "from-sky-50/80" },
  emerald: { bar: "from-emerald-400 to-teal-500", badge: "from-emerald-500 to-teal-600", head: "from-emerald-50/80" },
  rose: { bar: "from-rose-400 to-pink-500", badge: "from-rose-500 to-pink-600", head: "from-rose-50/80" },
  slate: { bar: "from-slate-300 to-slate-500", badge: "from-slate-400 to-slate-600", head: "from-slate-50/80" },
} as const;

/** A clearly separated page section: numbered, coloured header strip with title, hint and actions. */
export function Section({
  n,
  title,
  subtitle,
  color = "indigo",
  actions,
  children,
}: {
  n?: number;
  title: string;
  subtitle?: React.ReactNode;
  color?: keyof typeof SECTION_COLORS;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    // Uniform, neutral section style (the colour prop is kept for compatibility but no longer changes the look).
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" data-color={color}>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
        {n !== undefined && (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-700 text-sm font-semibold text-white">{n}</span>
        )}
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          {subtitle && <div className="text-xs text-slate-500">{subtitle}</div>}
        </div>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

export type Accent ="indigo" | "violet" | "sky" | "emerald" | "amber" | "rose" | "fuchsia" | "slate";

export const ACCENTS: Record<Accent, { bar: string; label: string; bg: string }> = {
  indigo: { bar: "from-indigo-500 to-indigo-600", label: "text-indigo-700", bg: "from-indigo-50" },
  violet: { bar: "from-violet-500 to-purple-600", label: "text-violet-700", bg: "from-violet-50" },
  sky: { bar: "from-sky-400 to-blue-600", label: "text-sky-700", bg: "from-sky-50" },
  emerald: { bar: "from-emerald-400 to-teal-600", label: "text-emerald-700", bg: "from-emerald-50" },
  amber: { bar: "from-amber-400 to-orange-500", label: "text-amber-700", bg: "from-amber-50" },
  rose: { bar: "from-rose-400 to-red-600", label: "text-rose-700", bg: "from-rose-50" },
  fuchsia: { bar: "from-fuchsia-400 to-pink-600", label: "text-fuchsia-700", bg: "from-fuchsia-50" },
  slate: { bar: "from-slate-300 to-slate-500", label: "text-slate-600", bg: "from-slate-50" },
};

export function Stat({ label, value, tone, accent = "indigo" }: { label: string; value: React.ReactNode; tone?: string; accent?: Accent }) {
  return (
    <div className="card relative overflow-hidden border-l-4 border-l-indigo-700 px-4 py-3" data-accent={accent}>
      <div className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{label}</div>
      <div className={`mt-1 text-3xl font-bold ${tone ?? "text-slate-900"}`}>{value}</div>
    </div>
  );
}
