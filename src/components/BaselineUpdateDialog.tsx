"use client";

import { useEffect, useMemo, useState } from "react";
import type { PageCapture } from "@core/types";
import { useLockBodyScroll } from "@/lib/useLockBodyScroll";

export interface UpdateSuggestions {
  /** Pages that changed in the latest comparison (re-capture). */
  update: string[];
  /** New pages found in the latest comparison (add). */
  add: string[];
  /** Pages that returned 404/410 in the latest comparison (remove). */
  remove: string[];
  comparedOn: string | null;
}

/** Pick pages of the active baseline to re-capture, add or remove → new baseline version. */
export default function BaselineUpdateDialog(props: {
  websiteId: number;
  baseUrl: string;
  activeBaselineId: number;
  activeVersion: number | null;
  suggestions: UpdateSuggestions;
  onClose: () => void;
  onStarted: (jobId: number) => void;
}) {
  const [pages, setPages] = useState<Array<{ urlKey: string; title: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [update, setUpdate] = useState<Set<string>>(new Set());
  const [remove, setRemove] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<string[]>([]);
  const [newUrl, setNewUrl] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useLockBodyScroll();

  useEffect(() => {
    let current = true;
    fetch(`/api/runs/${props.activeBaselineId}/pages`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { pages: PageCapture[] }) => {
        if (!current) return;
        const m = new Map<string, string | null>();
        for (const p of d.pages) if (!m.has(p.urlKey) || (!m.get(p.urlKey) && p.title)) m.set(p.urlKey, p.title);
        setPages([...m.entries()].map(([urlKey, title]) => ({ urlKey, title })).sort((a, b) => a.urlKey.localeCompare(b.urlKey)));
        setLoading(false);
      })
      .catch(() => setError("Could not load the baseline pages"));
    return () => {
      current = false;
    };
  }, [props.activeBaselineId]);

  const path = (u: string) => {
    try {
      const x = new URL(u);
      return x.pathname + x.search;
    } catch {
      return u;
    }
  };
  const shown = useMemo(
    () => {
      // Pasted full URLs match too: ignore http(s)://, www. and a trailing slash on both sides.
      const norm = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
      const q = norm(filter);
      return pages.filter((p) => !q || norm(p.urlKey).includes(q) || (p.title ?? "").toLowerCase().includes(filter.trim().toLowerCase()));
    },
    [pages, filter],
  );
  const s = props.suggestions;
  const suggestionCount = s.update.length + s.add.length + s.remove.length;

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, k: string, other?: { set: Set<string>; setter: (s: Set<string>) => void }) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k);
    else {
      n.add(k);
      if (other?.set.has(k)) {
        const o = new Set(other.set);
        o.delete(k);
        other.setter(o);
      }
    }
    setter(n);
  };
  const applySuggestions = () => {
    const known = new Set(pages.map((p) => p.urlKey));
    setUpdate(new Set([...update, ...s.update.filter((k) => known.has(k))]));
    setRemove(new Set([...remove, ...s.remove.filter((k) => known.has(k))]));
    setAdded([...new Set([...added, ...s.add.filter((k) => !known.has(k))])]);
  };
  const addUrl = () => {
    const raw = newUrl.trim();
    if (!raw) return;
    let full: string;
    try {
      full = new URL(raw, props.baseUrl).toString();
    } catch {
      return setError("Enter a valid page address, e.g. /new-page");
    }
    setAdded([...new Set([...added, full])]);
    setNewUrl("");
    setError(null);
  };

  async function submit() {
    setError(null);
    setBusy(true);
    const res = await fetch(`/api/websites/${props.websiteId}/baseline/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urls: [...update, ...added], removeUrls: [...remove], note }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
    props.onStarted(data.job.id);
  }

  const total = update.size + added.length + remove.size;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overscroll-contain bg-slate-900/50 p-4" onClick={() => !busy && props.onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="upd-title" className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-slate-100 p-5">
          <h2 id="upd-title" className="text-lg font-semibold text-slate-900">Update selected pages</h2>
          <p className="mt-1 text-sm text-slate-600">
            Creates <strong>a new baseline version</strong> from <strong>v{props.activeVersion}</strong>: only the pages you pick are captured again (or added/removed). All other pages are
            kept exactly as they are. v{props.activeVersion} itself is not changed and can be restored at any time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
          <input className="input max-w-xs" placeholder={`Search ${pages.length} page(s)…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          {suggestionCount > 0 && (
            <button type="button" className="btn text-xs" onClick={applySuggestions} title={`From the comparison of ${s.comparedOn ?? "the latest check"}`}>
              Select pages changed in the latest comparison ({suggestionCount})
            </button>
          )}
          {(update.size > 0 || remove.size > 0) && (
            <button type="button" className="btn text-xs" onClick={() => { setUpdate(new Set()); setRemove(new Set()); }}>Clear selection</button>
          )}
        </div>

        <div className="mx-5 mt-3 flex-1 overflow-auto overscroll-contain rounded-xl border border-slate-200">
          {loading ? (
            <p className="p-4 text-sm text-slate-500">Loading pages…</p>
          ) : (
            <table className="tbl">
              <thead className="sticky top-0">
                <tr><th className="w-24">Update</th><th>Page</th><th className="w-28 text-right">Remove</th></tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.urlKey} className={remove.has(p.urlKey) ? "bg-rose-50" : update.has(p.urlKey) ? "bg-emerald-50" : ""}>
                    <td>
                      <input type="checkbox" aria-label={`Update ${path(p.urlKey)}`} checked={update.has(p.urlKey)} onChange={() => toggle(update, setUpdate, p.urlKey, { set: remove, setter: setRemove })} />
                    </td>
                    <td>
                      <div className="font-medium">{path(p.urlKey)}</div>
                      <div className="text-xs text-slate-500">{p.title}</div>
                    </td>
                    <td className="text-right">
                      <button type="button" className={`text-xs ${remove.has(p.urlKey) ? "font-semibold text-rose-700" : "text-slate-500 hover:text-rose-700"}`} onClick={() => toggle(remove, setRemove, p.urlKey, { set: update, setter: setUpdate })}>
                        {remove.has(p.urlKey) ? "✕ will be removed" : "Remove"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="space-y-3 p-5">
          <div>
            <label className="label" htmlFor="upd-add">Add a new page (optional)</label>
            <div className="flex gap-2">
              <input id="upd-add" className="input" placeholder="/new-page or full URL" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addUrl())} />
              <button type="button" className="btn" onClick={addUrl}>Add</button>
            </div>
            {added.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {added.map((u) => (
                  <span key={u} className="badge bg-sky-100 text-sky-800">
                    + {path(u)}
                    <button type="button" className="ml-1 text-sky-900" aria-label={`Do not add ${u}`} onClick={() => setAdded(added.filter((x) => x !== u))}>✕</button>
                  </span>
                ))}
              </div>
            )}
          </div>
          <div>
            <label className="label" htmlFor="upd-note">Note for the baseline history (optional)</label>
            <input id="upd-note" className="input" maxLength={1000} placeholder="e.g. Pricing page updated – new prices approved" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error && <p className="text-sm text-rose-700">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-slate-600">
              {update.size} to update · {added.length} to add · {remove.size} to remove
            </span>
            <span className="flex gap-2">
              <button type="button" className="btn" onClick={props.onClose} disabled={busy}>Cancel</button>
              <button type="button" className="btn-primary" onClick={submit} disabled={busy || total === 0}>
                {busy ? "Starting…" : `Create new version (${total} page${total === 1 ? "" : "s"})`}
              </button>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
