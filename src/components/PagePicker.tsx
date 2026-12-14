"use client";

import { useMemo, useState } from "react";
import { useLockBodyScroll } from "@/lib/useLockBodyScroll";

export const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
};

/** Groups URLs by their first path segment ("/blog/a", "/blog/b" → folder "blog"); single pages stay ungrouped. */
/** Search that also matches pasted full URLs (ignores http(s)://, www. and a trailing slash). */
export function urlMatches(url: string, query: string): boolean {
  const norm = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return norm(url).includes(norm(query));
}

export function groupByFolder<T>(items: T[], urlOf: (t: T) => string): Array<{ folder: string | null; items: T[] }> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const segs = pathOf(urlOf(it)).split("?")[0].split("/").filter(Boolean);
    const key = segs.length > 1 ? segs[0] : "";
    m.set(key, [...(m.get(key) ?? []), it]);
  }
  const out: Array<{ folder: string | null; items: T[] }> = [];
  const loose: T[] = [...(m.get("") ?? [])];
  for (const [k, v] of m) if (k) (v.length > 1 ? out.push({ folder: k, items: v }) : loose.push(...v));
  out.sort((a, b) => a.folder!.localeCompare(b.folder!));
  return [{ folder: null, items: loose }, ...out];
}

/** Dialog to pick pages (grouped in folders), e.g. for "Compare selected pages" or a baseline from found pages. */
export default function PagePicker(props: {
  title: string;
  description: string;
  urls: string[];
  allSelected?: boolean;
  /** Pages ticked when the dialog opens. */
  initial?: string[];
  confirmLabel: (n: number) => string;
  busy?: boolean;
  error?: string | null;
  onConfirm: (urls: string[]) => void;
  onClose: () => void;
  /** Extra options shown above the buttons (e.g. "Also report spacing changes"). */
  extra?: React.ReactNode;
}) {
  useLockBodyScroll();
  const [sel, setSel] = useState<Set<string>>(new Set(props.allSelected ? props.urls : (props.initial ?? [])));
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => props.urls.filter((u) => !filter || urlMatches(u, filter)), [props.urls, filter]);
  const groups = useMemo(() => groupByFolder(shown, (u) => u), [shown]);
  const toggle = (urls: string[], on: boolean) => {
    const n = new Set(sel);
    for (const u of urls) on ? n.add(u) : n.delete(u);
    setSel(n);
  };
  const row = (u: string) => (
    <label key={u} className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-indigo-50/50">
      <input type="checkbox" checked={sel.has(u)} onChange={(e) => toggle([u], e.target.checked)} />
      <span className="truncate">{pathOf(u)}</span>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => !props.busy && props.onClose()}>
      <div role="dialog" aria-modal="true" className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-slate-100 p-5">
          <h2 className="text-lg font-semibold text-slate-900">{props.title}</h2>
          <p className="mt-1 text-sm text-slate-600">{props.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
          <input className="input max-w-xs" placeholder={`Search ${props.urls.length} page(s)…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="btn text-xs" onClick={() => toggle(shown, true)}>Select all{filter ? " shown" : ""}</button>
          <button type="button" className="btn text-xs" onClick={() => toggle(shown, false)}>Clear{filter ? " shown" : ""}</button>
        </div>
        <div className="mx-5 mt-3 flex-1 overflow-auto overscroll-contain rounded-xl border border-slate-200">
          {groups.map((g) =>
            g.folder === null ? (
              g.items.map(row)
            ) : (
              <details key={g.folder} className="border-t border-slate-100">
                <summary className="flex cursor-pointer items-center gap-2 bg-slate-50 px-3 py-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={g.items.every((u) => sel.has(u))}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => toggle(g.items, e.target.checked)}
                  />
                  📁 {g.folder} <span className="text-xs font-normal text-slate-500">({g.items.filter((u) => sel.has(u)).length}/{g.items.length} selected)</span>
                </summary>
                <div className="pl-5">{g.items.map(row)}</div>
              </details>
            ),
          )}
          {!shown.length && <p className="p-4 text-sm text-slate-500">No pages.</p>}
        </div>
        {props.extra && <div className="border-t border-slate-100 px-5 pt-4">{props.extra}</div>}
        <div className="flex flex-wrap items-center justify-between gap-2 p-5">
          <span className="text-sm text-slate-600">{sel.size} of {props.urls.length} selected</span>
          {props.error && <span className="text-sm text-rose-700">{props.error}</span>}
          <span className="flex gap-2">
            <button type="button" className="btn" onClick={props.onClose} disabled={props.busy}>Cancel</button>
            <button type="button" className="btn-primary" disabled={props.busy || !sel.size} onClick={() => props.onConfirm(props.urls.filter((u) => sel.has(u)))}>
              {props.busy ? "Starting…" : props.confirmLabel(sel.size)}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
