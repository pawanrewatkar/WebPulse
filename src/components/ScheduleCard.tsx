"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import PagePicker from "./PagePicker";

type Schedule = { enabled: boolean; frequency: "once" | "daily" | "weekly"; date: string | null; scope: "all" | "selected"; urls: string[]; time: string; weekday: number; devices: "both" | "desktop" | "mobile"; checkUI?: boolean; since: string | null };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Scheduled comparison settings for one website (the worker runs it; results appear under Comparisons). */
export default function ScheduleCard({ websiteId, schedule, nextRun, hasBaseline, baselineId }: { websiteId: number; schedule: Schedule; nextRun: string | null; hasBaseline: boolean; baselineId: number | null }) {
  const router = useRouter();
  const [s, setS] = useState<Schedule>(schedule);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pages, setPages] = useState<string[] | null>(null);

  async function choosePages() {
    setMsg(null);
    if (!baselineId) return setMsg("Needs an active baseline to choose pages from.");
    const d = await fetch(`/api/runs/${baselineId}/pages`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (!d?.pages) return setMsg("Could not load the baseline pages");
    setPages([...new Set((d.pages as Array<{ url: string }>).map((p) => p.url))].sort());
  }

  async function save(next: Schedule) {
    setMsg(null);
    if (next.enabled && next.frequency === "once" && !next.date) return setMsg("Pick the date for the one-time run.");
    if (next.enabled && next.scope === "selected" && !next.urls.length) return setMsg("Choose the pages to compare, or pick Whole website.");
    setBusy(true);
    const body = { settings: { schedule: { ...next, since: next.enabled ? (!schedule.enabled || next.frequency === "once" ? new Date().toISOString() : schedule.since) : null } } };
    const r = await fetch(`/api/websites/${websiteId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setMsg(d.error ?? "Could not save the schedule");
    setMsg(next.enabled ? "Schedule saved" : "Schedule switched off");
    router.refresh();
  }

  return (
    <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-2xl" aria-hidden="true">⏰</span>
        <div className="min-w-48 flex-1">
          <div className="font-semibold text-slate-900">Scheduled comparison</div>
          <div className="text-xs text-slate-600">
            {schedule.enabled && nextRun ? `On – ${schedule.frequency === "once" ? "runs once on" : "next run"} ${nextRun} (${schedule.scope === "selected" ? `${schedule.urls.length} selected page(s)` : "whole website"}). Results are saved under Comparisons.` : schedule.enabled && schedule.frequency === "once" ? "One-time run finished or its time has passed – results are under Comparisons." : "Off – compare this website automatically with the active baseline."}
            {!hasBaseline && " Needs an active baseline."}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Enabled
        </label>
        <select className="input w-auto" value={s.frequency} onChange={(e) => setS({ ...s, frequency: e.target.value as Schedule["frequency"] })} aria-label="How often">
          <option value="once">Once</option>
          <option value="daily">Every day</option>
          <option value="weekly">Every week</option>
        </select>
        {s.frequency === "once" && (
          <input type="date" className="input w-auto" value={s.date ?? ""} onChange={(e) => setS({ ...s, date: e.target.value || null })} aria-label="Date" />
        )}
        {s.frequency === "weekly" && (
          <select className="input w-auto" value={s.weekday} onChange={(e) => setS({ ...s, weekday: Number(e.target.value) })} aria-label="Day">
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        )}
        <input type="time" className="input w-auto" value={s.time} onChange={(e) => setS({ ...s, time: e.target.value })} aria-label="Time" />
        <select className="input w-auto" value={s.devices} onChange={(e) => setS({ ...s, devices: e.target.value as Schedule["devices"] })} aria-label="Devices">
          <option value="both">Desktop + mobile</option>
          <option value="desktop">Desktop only</option>
          <option value="mobile">Mobile only</option>
        </select>
        <select className="input w-auto" value={s.scope} onChange={(e) => setS({ ...s, scope: e.target.value as Schedule["scope"] })} aria-label="What to compare">
          <option value="all">Whole website</option>
          <option value="selected">Selected pages</option>
        </select>
        {s.scope === "selected" && (
          <button type="button" className="btn" onClick={choosePages}>
            {s.urls.length ? `Pages: ${s.urls.length} (change)` : "Choose pages…"}
          </button>
        )}
        <label className="flex cursor-pointer items-center gap-1.5 text-sm text-slate-700" title="Compare each section of the page with the baseline and highlight disturbed sections">
          <input type="checkbox" checked={!!s.checkUI} onChange={(e) => setS({ ...s, checkUI: e.target.checked })} />
          Check UI sections
        </label>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => save(s)}>{busy ? "Saving…" : "Save"}</button>
      </div>
      {pages && (
        <PagePicker
          title="Pages for the scheduled comparison"
          description="Only the pages you tick are checked on each scheduled run."
          urls={pages}
          initial={s.urls}
          confirmLabel={(n) => `Use ${n} page(s)`}
          onClose={() => setPages(null)}
          onConfirm={(urls) => { setS({ ...s, scope: "selected", urls }); setPages(null); }}
        />
      )}
      {msg && <p className="mt-2 text-sm text-violet-800">{msg}</p>}
      <p className="mt-2 text-xs text-slate-500">Runs while this computer and the worker are on. A run missed while the computer was off starts when the worker starts again. Only visible changes are reported.</p>
    </div>
  );
}
