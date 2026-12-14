"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export type ScheduledRun = { jobId: number; website: string; ok: boolean; finishedAt: string; message: string; comparisonId: number | null; changes: number | null };
export type ActiveRun = { jobId: number; website: string; queued: boolean; progress: number; message: string; pages: number | null };
export type UpcomingRun = { websiteId: number; website: string; next: string; repeat: string; scope: string; devices: string; noBaseline: boolean };
const KEY = "wcm-dismissed-scheduled";

/** "in 25 min", "in 3 h", "in 2 days". */
function inTime(iso: string): string {
  const min = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000));
  if (min < 1) return "starting now";
  if (min < 60) return `in ${min} min`;
  if (min < 48 * 60) return `in ${Math.round(min / 60)} h`;
  return `in ${Math.round(min / 1440)} days`;
}

/**
 * Message on every page: scheduled comparisons running now (with live progress) and those that finished
 * recently (until dismissed). Checks every few seconds so a run that starts or ends shows up without reloading.
 */
export default function ScheduledBanner({ runs, active, upcoming = [] }: { runs: ScheduledRun[]; active: ActiveRun[]; upcoming?: UpcomingRun[] }) {
  const router = useRouter();
  const [hidden, setHidden] = useState<number[] | null>(null);
  const lastJobs = useRef<string | null>(null);
  useEffect(() => setHidden(JSON.parse(localStorage.getItem(KEY) ?? "[]")), []);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000); // keeps "in 25 min" up to date
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    // While a scheduled run is active: refresh its progress every 5 s. Otherwise: look every 20 s whether a job started.
    const t = setInterval(async () => {
      if (document.hidden) return;
      if (active.length) return router.refresh();
      const h = await fetch("/api/health", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
      const key = h ? `${h.runningJobs}|${h.queuedJobs}` : null;
      if (key && lastJobs.current !== null && key !== lastJobs.current) router.refresh();
      lastJobs.current = key;
    }, active.length ? 5000 : 20000);
    return () => clearInterval(t);
  }, [active.length, router]);
  if (!hidden) return null;
  const shown = runs.filter((r) => !hidden.includes(r.jobId));
  const next = upcoming.filter((u) => !active.some((a) => a.website === u.website));
  if (!shown.length && !active.length && !next.length) return null;
  const dismiss = (ids: number[]) => {
    const next = [...new Set([...hidden, ...ids])].slice(-500);
    localStorage.setItem(KEY, JSON.stringify(next));
    setHidden(next);
  };
  return (
    <div className="mb-5 space-y-2">
      {next.length > 0 && (
        <div className="relative overflow-hidden rounded-2xl bg-linear-to-r from-violet-600 via-indigo-600 to-sky-500 px-4 py-3 text-white shadow-md">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2 font-semibold">
              <span className="relative flex h-3 w-3" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full rounded-full bg-white/70 motion-safe:animate-ping" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-white" />
              </span>
              📅 Scheduled comparisons
            </div>
            {next.map((u) => (
              <Link
                key={u.websiteId}
                href={`/websites/${u.websiteId}`}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-white/15 px-3 py-1.5 text-sm ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25"
                title="Open the website to change or switch off the schedule"
              >
                <span className="font-semibold">{u.website}</span>
                <span className="rounded-full bg-amber-300 px-2 py-0.5 text-xs font-bold text-slate-900">{inTime(u.next)}</span>
                <span>{new Date(u.next).toLocaleString("en-GB", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                <span className="opacity-80">· {u.repeat} · {u.scope} · {u.devices}</span>
                {u.noBaseline && <span className="rounded-full bg-rose-500 px-2 py-0.5 text-xs font-bold">needs a baseline</span>}
              </Link>
            ))}
          </div>
        </div>
      )}
      {active.map((a) => (
        <div key={a.jobId} className="rounded-2xl border border-sky-200 bg-linear-to-r from-sky-50 to-indigo-50 px-4 py-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-2xl motion-safe:animate-spin" style={{ animationDuration: "3s" }} aria-hidden="true">⏳</span>
            <div className="min-w-48 flex-1">
              <div className="font-semibold text-slate-900">
                {a.queued ? `Scheduled comparison for ${a.website} is about to start` : `Scheduled comparison for ${a.website} is running now`}
                {a.pages ? ` (${a.pages} selected page(s))` : " (whole website)"}
              </div>
              <div className="text-sm text-slate-600">{a.queued ? "Waiting for the worker…" : a.message || "Starting…"} · Please do not change this website's baseline until it finishes.</div>
            </div>
            <Link className="btn" href={`/jobs/${a.jobId}`}>Watch progress</Link>
          </div>
          {!a.queued && (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-sky-100" role="progressbar" aria-valuenow={Math.round(a.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${Math.max(3, Math.round(a.progress * 100))}%` }} />
            </div>
          )}
        </div>
      ))}
      {shown.map((r) => (
        <div key={r.jobId} className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 shadow-sm ${r.ok ? (r.changes ? "border-amber-200 bg-linear-to-r from-amber-50 to-orange-50" : "border-emerald-200 bg-linear-to-r from-emerald-50 to-teal-50") : "border-rose-200 bg-linear-to-r from-rose-50 to-pink-50"}`}>
          <span className="text-2xl" aria-hidden="true">{r.ok ? (r.changes ? "🔔" : "🎉") : "⚠️"}</span>
          <div className="min-w-48 flex-1">
            <div className="font-semibold text-slate-900">
              {r.ok ? `Scheduled comparison for ${r.website} ran successfully` : `Scheduled comparison for ${r.website} did not finish`}
            </div>
            <div className="text-sm text-slate-600">
              {new Date(r.finishedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} ·{" "}
              {r.ok ? (r.changes ? `${r.changes} visible change(s) found – please review` : "No changes – the website matches the baseline") : r.message}
            </div>
          </div>
          {r.comparisonId ? <Link className="btn-primary" href={`/comparisons/${r.comparisonId}`} onClick={() => dismiss([r.jobId])}>View report</Link> : <Link className="btn" href={`/jobs/${r.jobId}`}>Details</Link>}
          <button type="button" className="btn" onClick={() => dismiss([r.jobId])} title="Hide this message">Dismiss</button>
        </div>
      ))}
      {shown.length > 1 && <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => dismiss(shown.map((r) => r.jobId))}>Dismiss all</button>}
    </div>
  );
}
