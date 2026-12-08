"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Change, PageSummary } from "@core/types";
import { Section, SeverityBadge, StatusBadge } from "./ui";
import { fileUrl, PAGE_STATUS_LABEL, shortUrl } from "@/lib/format";
import { friendlyTitle, highlightColor, SEVERITY_MEANING, whatToDo } from "@core/reports/plain";
import HighlightShot, { type Box, type Mark } from "./Highlight";
import { DEVICE_PROFILES } from "@core/devices";
import { changedWordIndexes, findWordBoxes, wordCount } from "@/lib/wordBoxes";

const WORD_COLOR = "#dc2626";

/** Red boxes around the exact changed words inside a text block (found in the screenshot; none when not certain). */
function useWordBoxes(src: string | null, box: Box | null | undefined, cssWidth: number, text: string | null, wanted: number[]) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const key = `${src}|${box?.join(",")}|${wanted.join(",")}`;
  useEffect(() => {
    let off = false;
    setBoxes([]);
    if (src && box && text && wanted.length)
      findWordBoxes(src, box, cssWidth, wordCount(text), wanted)
        .then((r) => !off && r && setBoxes(r))
        .catch(() => {});
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return boxes;
}
import PaginatedTable, { PAGE_SIZE, Pager, usePage } from "./Paginated";

const CATEGORIES = ["page", "visual", "content", "heading", "cta", "image", "link", "metadata", "section", "structure", "form", "responsive"];

export default function ComparisonView(props: {
  comparisonId: number;
  websiteId: number;
  baselineRunId: number;
  currentRunId: number;
  pages: PageSummary[];
  baseUrl: string;
}) {
  const [changes, setChanges] = useState<Change[]>([]);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState({ device: "", category: "", severity: "", review: "", url: "", includeIgnored: false });
  const [pageFilter, setPageFilter] = useState<"all" | "changed">("changed");

  const load = useCallback(async () => {
    setLoading(true);
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v && k !== "includeIgnored") q.set(k, String(v));
    if (f.includeIgnored) q.set("includeIgnored", "1");
    const r = await fetch(`/api/comparisons/${props.comparisonId}/changes?${q}`, { cache: "no-store" });
    const d = await r.json();
    setChanges(d.changes ?? []);
    setLoading(false);
  }, [f, props.comparisonId]);
  useEffect(() => {
    load();
  }, [load]);

  const [changePage, setChangePage] = usePage(changes.length);
  useEffect(() => setChangePage(1), [f, setChangePage]); // new filter -> back to page 1
  const grouped = useMemo(() => {
    const m = new Map<string, Change[]>();
    for (const c of changes.slice((changePage - 1) * PAGE_SIZE, changePage * PAGE_SIZE)) {
      const k = `${c.urlKey}|${c.device}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(c);
    }
    return [...m.entries()];
  }, [changes, changePage]);
  const numberOf = new Map(changes.map((c, i) => [c.id, i + 1]));

  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState<{ ok: boolean; text: string } | null>(null);
  const accept = async (body: { urlKeys?: string[]; mode?: "confirmed" }, what: string) => {
    const note = prompt(`Accept ${what} into the baseline?\n\nThis creates a new baseline version (based on the active one) in which ${what === "the confirmed pages" ? "those pages" : "this page"} use the captures from this comparison. Older versions are kept.\n\nOptional note for the baseline history:`, "");
    if (note === null) return; // cancelled
    setAccepting(true);
    setAccepted(null);
    const r = await fetch(`/api/comparisons/${props.comparisonId}/accept`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, note }) });
    const d = await r.json().catch(() => ({}));
    setAccepting(false);
    if (!r.ok) return setAccepted({ ok: false, text: d.error ?? `Request failed (${r.status})` });
    setAccepted({ ok: true, text: `Baseline v${d.version} created: ${d.summary}.${d.skipped?.length ? ` ${d.skipped.length} page(s) skipped because they could not be captured in this comparison.` : ""}` });
  };

  const review = async (c: Change, reviewStatus: Change["reviewStatus"], alwaysIgnore = false) => {
    const note = reviewStatus === "flagged" ? prompt("Note for this flag (optional):") ?? undefined : undefined;
    const r = await fetch(`/api/changes/${c.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviewStatus, alwaysIgnore, note }) });
    if (r.ok) {
      const { change } = await r.json();
      setChanges((list) => list.map((x) => (x.id === change.id ? change : x)));
    }
  };

  const pages = props.pages.filter((p) => (pageFilter === "all" || p.status !== "unchanged") && (!f.device || p.device === f.device));
  const devicesInRun = [...new Set(props.pages.map((p) => p.device))];
  const sel = (key: keyof typeof f, options: string[], label: string) => (
    <select aria-label={label} className="input w-auto" value={f[key] as string} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      <option value="">{label}: all</option>
      {options.map((o) => <option key={o} value={o}>{o.replace("_", " ")}</option>)}
    </select>
  );

  return (
    <div className="space-y-5">
      <Section
        n={2}
        title="Page-wise summary"
        subtitle="One row per page and device – open its changes, download its PDF or compare it side by side"
        color="violet"
        actions={
          <span className="flex gap-2">
          {devicesInRun.length > 1 && (
            <select aria-label="Device" className="input w-auto py-1 text-xs" value={f.device} onChange={(e) => setF({ ...f, device: e.target.value, url: "" })} title="Show desktop or mobile results only (also filters the changes below)">
              <option value="">Desktop + mobile</option>
              {devicesInRun.map((d) => <option key={d} value={d}>{d === "desktop" ? "Desktop only" : d === "mobile" ? "Mobile only" : d}</option>)}
            </select>
          )}
          <select aria-label="Pages shown" className="input w-auto py-1 text-xs" value={pageFilter} onChange={(e) => setPageFilter(e.target.value as "all" | "changed")}>
            <option value="changed">Changed / problem pages</option>
            <option value="all">All pages</option>
          </select>
          </span>
        }
      >
        <PaginatedTable
          label="page views"
          headers={["Page", "Device", "Status", "Changes", "Severity", "Visual diff", ""]}
          rows={pages.map((p) => ({
            key: p.urlKey + p.device,
            className: f.url === p.urlKey && f.device === p.device ? "bg-blue-50" : "",
            cells: (
              <>
                <td className="max-w-sm"><div className="truncate font-medium">{shortUrl(p.url, props.baseUrl)}</div><div className="truncate text-xs text-gray-500">{p.title}</div>{p.note && <div className="text-xs text-amber-800">{p.note}</div>}</td>
                <td>{p.device}</td>
                <td><StatusBadge status={p.status} label={PAGE_STATUS_LABEL[p.status]} /></td>
                <td>{p.changeCount}</td>
                <td className="space-x-1 whitespace-nowrap">{(["critical", "high", "medium", "low"] as const).map((s) => (p.bySeverity[s] ? <span key={s} className="text-xs"><SeverityBadge severity={s} /> {p.bySeverity[s]}</span> : null))}</td>
                <td>{p.visualDiffPercent !== null ? `${p.visualDiffPercent.toFixed(2)}%` : "—"}</td>
                <td className="space-x-1 whitespace-nowrap text-right">
                  {p.changeCount > 0 && (
                    <button type="button" className="pill pill-indigo" title="Show this page's changes below" onClick={() => { setF({ ...f, url: p.urlKey, device: p.device }); document.getElementById("detected-changes")?.scrollIntoView({ behavior: "smooth" }); }}>
                      👁 Show
                    </button>
                  )}
                  {p.changeCount > 0 && <a className="pill pill-rose" href={`/api/comparisons/${props.comparisonId}/report?format=pdf&page=${encodeURIComponent(p.urlKey)}&device=${p.device}`} title="PDF report for just this page">⬇ PDF</a>}
                  {p.baselinePageId && p.currentPageId && (
                    <Link className="pill pill-sky" title="Open the side-by-side comparison of this page" href={`/explorer?website=${props.websiteId}&run=${props.baselineRunId}&compare=${props.currentRunId}&url=${encodeURIComponent(p.urlKey)}&device=${p.device}&focus=compare`}>⇆ Side by side</Link>
                  )}
                </td>
              </>
            ),
          }))}
          empty={<div className="p-2 text-center text-sm text-gray-500">No pages to show.</div>}
        />
      </Section>

      <div id="detected-changes" className="scroll-mt-4">
      <Section
        n={3}
        title="Detected changes"
        subtitle="Before / now pictures with the difference boxed – review each change"
        color="amber"
        actions={
          <button
            type="button"
            className="pill pill-lg pill-solid-emerald"
            disabled={accepting}
            onClick={() => accept({ mode: "confirmed" }, "the confirmed pages")}
            title="New baseline version in which every page whose changes are all marked Confirmed uses this comparison's capture"
          >
            {accepting ? "Updating baseline…" : "✓ Accept confirmed pages into baseline"}
          </button>
        }
      >
        {accepted && (
          <div className={`mb-3 rounded-xl border px-3 py-2 text-sm ${accepted.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>
            {accepted.text}{" "}
            {accepted.ok && <Link className="font-semibold underline" href={`/websites/${props.websiteId}`}>View baseline history →</Link>}
          </div>
        )}
        <p className="flex flex-wrap gap-x-4 gap-y-1 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 ring-1 ring-slate-100">
          {(["critical", "high", "medium", "low"] as const).map((s) => (
            <span key={s} className="flex items-center gap-1"><SeverityBadge severity={s} /> {SEVERITY_MEANING[s].split(" – ")[1]}</span>
          ))}
          <span><span className="font-semibold text-red-600">Red box</span> = changed or missing · <span className="font-semibold text-green-600">Green box</span> = new</span>
        </p>
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50/50 p-3 ring-1 ring-indigo-100">
          <span className="text-xs font-semibold tracking-wide text-indigo-800 uppercase">Filter</span>
          {sel("device", ["desktop", "mobile"], "Device")}
          {sel("category", CATEGORIES, "Category")}
          {sel("severity", ["critical", "high", "medium", "low"], "Severity")}
          {sel("review", ["pending", "confirmed", "ignored", "flagged"], "Review")}
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.includeIgnored} onChange={(e) => setF({ ...f, includeIgnored: e.target.checked })} /> include ignored</label>
          {f.url && <button type="button" className="pill pill-violet" onClick={() => setF({ ...f, url: "", device: "" })}>Page: {shortUrl(f.url, props.baseUrl)} ✕</button>}
          <span className="ml-auto text-sm text-gray-500">{loading ? "Loading…" : `${changes.length} change(s)`}</span>
        </div>
        {!loading && changes.length === 0 && <div className="card p-6 text-center text-sm text-gray-500">No changes match these filters.</div>}
        <div className="space-y-4">
          {grouped.map(([key, list]) => (
            <PageGroup key={key} list={list} numberOf={numberOf} onReview={review} websiteId={props.websiteId} baselineRunId={props.baselineRunId} comparisonId={props.comparisonId}
              pageStatus={props.pages.find((p) => p.urlKey === list[0].urlKey && p.device === list[0].device)?.status}
              accepting={accepting} onAccept={(k) => accept({ urlKeys: [k] }, "this page")} />
          ))}
        </div>
        {changes.length > PAGE_SIZE && (
          <div className="card mt-4">
            <Pager page={changePage} total={changes.length} onChange={(p) => { setChangePage(p); document.getElementById("detected-changes")?.scrollIntoView({ behavior: "smooth" }); }} label="changes" />
          </div>
        )}
      </Section>
      </div>
    </div>
  );
}

type ReviewFn = (c: Change, s: Change["reviewStatus"], always?: boolean) => void;

const isLoadFailure = (c: Change) => c.category === "page" && /could not be loaded/.test(c.description);
const regionBoxes = (c: Change): Box[] => (c.evidence.regions ?? []).map((r) => [r.x, r.y, r.width, r.height] as Box);

/** All changes for one page + device, with an optional whole-page before | now overview. */
function PageGroup({ list, numberOf, onReview, websiteId, baselineRunId, comparisonId, pageStatus, accepting, onAccept }: { list: Change[]; numberOf: Map<number, number>; onReview: ReviewFn; websiteId: number; baselineRunId: number; comparisonId: number; pageStatus?: string; accepting: boolean; onAccept: (urlKey: string) => void }) {
  const [overview, setOverview] = useState(false);
  const first = list[0];
  const ev = first.evidence;
  const canOverview = !!(ev.baselineScreenshot || ev.currentScreenshot) && list.some((c) => c.evidence.beforeBox || c.evidence.afterBox || c.evidence.regions?.length);
  const jump = (id: number) => document.getElementById(`change-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  const beforeMarks: Mark[] = [];
  const afterMarks: Mark[] = [];
  for (const c of list) {
    const label = `#${numberOf.get(c.id) ?? ""}`;
    const color = highlightColor(c);
    if (c.category === "visual") for (const b of regionBoxes(c)) (beforeMarks.push({ box: b, color, label, onClick: () => jump(c.id) }), afterMarks.push({ box: b, color, label, onClick: () => jump(c.id) }));
    if (c.evidence.beforeBox && c.category !== "visual") beforeMarks.push({ box: c.evidence.beforeBox, color, label, onClick: () => jump(c.id) });
    if (c.evidence.afterBox && c.category !== "visual") afterMarks.push({ box: c.evidence.afterBox, color, label, onClick: () => jump(c.id) });
  }
  let pageName = first.pageTitle ?? "";
  try {
    if (!pageName) pageName = new URL(first.url).pathname;
  } catch {
    /* keep */
  }
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 border-l-4 border-l-violet-400 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3 text-sm">
        <div className="min-w-0">
          <div className="font-semibold text-slate-900">{pageName}</div>
          <a href={first.url} target="_blank" rel="noreferrer" className="text-xs break-all text-blue-700 hover:underline">{first.url}</a>
        </div>
        <span className="badge bg-gray-100 text-gray-700">{first.device}</span>
        <span className="text-xs text-slate-500">{list.length} change(s) shown</span>
        <a
          href={`/api/comparisons/${comparisonId}/report?format=pdf&page=${encodeURIComponent(first.urlKey)}&device=${first.device}`}
          title="PDF report for just this page (screenshots, URL and every mismatch)"
          className="pill pill-rose ml-auto"
        >
          ⬇ PDF for this page
        </a>
        {pageStatus !== "crawl_failed" && pageStatus !== "not_checked" && (
          <button
            type="button"
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold shadow-sm ring-1 transition hover:-translate-y-0.5 ${pageStatus === "removed" ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-emerald-50 text-emerald-700 ring-emerald-200"}`}
            disabled={accepting}
            onClick={() => onAccept(first.urlKey)}
            title={pageStatus === "removed" ? "The page is gone (404/410) – remove it from the baseline" : "These changes are correct – use this page's new capture in the baseline"}
          >
            {pageStatus === "removed" ? "✓ Remove page from baseline" : "✓ Accept into baseline"}
          </button>
        )}
        {canOverview && (
          <button type="button" className="pill pill-violet" onClick={() => setOverview(!overview)}>
            {overview ? "Hide whole page" : "Show whole page (before | now)"}
          </button>
        )}
      </div>
      {overview && (
        <div className="grid gap-3 border-b border-gray-100 p-4 md:grid-cols-2">
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-600">Before (saved baseline) – click a box to jump to the change</div>
            {ev.baselineScreenshot ? <HighlightShot src={fileUrl(ev.baselineScreenshot)!} marks={beforeMarks} mode="full" cssWidth={DEVICE_PROFILES[first.device].viewport.width} alt="Whole page before" maxHeight={700} /> : <NoShot text="No baseline screenshot" />}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-600">Now (latest check)</div>
            {ev.currentScreenshot ? <HighlightShot src={fileUrl(ev.currentScreenshot)!} marks={afterMarks} mode="full" cssWidth={DEVICE_PROFILES[first.device].viewport.width} alt="Whole page now" maxHeight={700} /> : <NoShot text="No current screenshot (the page could not be loaded)" />}
          </div>
        </div>
      )}
      <ul className="divide-y divide-gray-100">
        {list.map((c) => <ChangeItem key={c.id} c={c} no={numberOf.get(c.id) ?? 0} onReview={onReview} websiteId={websiteId} baselineRunId={baselineRunId} />)}
      </ul>
    </div>
  );
}

function NoShot({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-amber-300 bg-amber-50 p-4 text-center text-sm text-amber-900">
      <span>{text}</span>
      {children}
    </div>
  );
}

/** Before / now pictures for one change, with the changed area boxed. */
function ChangeVisual({ c, websiteId, baselineRunId }: { c: Change; websiteId: number; baselineRunId: number }) {
  const ev = c.evidence;
  const before = fileUrl(ev.baselineScreenshot);
  const now = fileUrl(ev.currentScreenshot);
  const color = highlightColor(c);
  const cssW = DEVICE_PROFILES[c.device].viewport.width;
  const textChange = c.changeType === "modified" && !!c.expected && !!c.actual && ["content", "heading", "cta", "link"].includes(c.category);
  const idx = useMemo(() => (textChange ? changedWordIndexes(c.expected!, c.actual!) : { a: [], b: [] }), [textChange, c.expected, c.actual]);
  const bWords = useWordBoxes(textChange ? before : null, ev.beforeBox, cssW, c.expected, idx.a);
  const aWords = useWordBoxes(textChange ? now : null, ev.afterBox, cssW, c.actual, idx.b);

  if (isLoadFailure(c)) {
    return (
      <Pair
        left={before ? <HighlightShot src={before} marks={[]} mode="crop" cssWidth={DEVICE_PROFILES[c.device].viewport.width} alt="Page before" /> : <NoShot text="No baseline screenshot" />}
        right={
          <NoShot text="This page could not be loaded during the latest check, so there is no current picture.">
            <RetryPage c={c} websiteId={websiteId} baselineRunId={baselineRunId} />
          </NoShot>
        }
      />
    );
  }

  let bFocus: Box | null = null;
  let aFocus: Box | null = null;
  let bMarks: Mark[] = [];
  let aMarks: Mark[] = [];
  if (c.category === "visual") {
    const regions = regionBoxes(c);
    bFocus = aFocus = regions[0] ?? null;
    bMarks = aMarks = regions.map((box) => ({ box, color }));
  } else if (ev.beforeBox || ev.afterBox) {
    bFocus = ev.beforeBox ?? ev.afterBox ?? null; // show the same area if the element is missing on one side
    aFocus = ev.afterBox ?? ev.beforeBox ?? null;
    if (ev.beforeBox) bMarks = [{ box: ev.beforeBox, color, label: c.changeType === "removed" ? "missing now" : undefined }];
    if (ev.afterBox) aMarks = [{ box: ev.afterBox, color, label: c.changeType === "added" ? "new" : undefined }];
    // Exact changed words inside the block: own red boxes (the block keeps its outline).
    if (bWords.length) bMarks = [{ box: ev.beforeBox!, color: "#f59e0b" }, ...bWords.map((box, i) => ({ box, color: WORD_COLOR, label: i === 0 ? "changed" : undefined }))];
    if (aWords.length) aMarks = [{ box: ev.afterBox!, color: "#f59e0b" }, ...aWords.map((box, i) => ({ box, color: WORD_COLOR, label: i === 0 ? "changed" : undefined }))];
  } else if (ev.baselineCrop || ev.currentCrop) {
    // Older comparisons: pre-cut evidence images (no position information stored).
    return (
      <Pair
        left={ev.baselineCrop ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={fileUrl(ev.baselineCrop)!} alt="Before" className="max-h-72 rounded-lg border border-slate-200" /> : <NoShot text="Not on the page before" />}
        right={ev.currentCrop ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={fileUrl(ev.currentCrop)!} alt="Now" className="max-h-72 rounded-lg border border-slate-200" /> : <NoShot text="Not on the page now" />}
      />
    );
  } else if (c.category !== "page") {
    return null; // nothing visual to point at (e.g. metadata) – the Was / Now text explains it
  }
  return (
    <>
    <Pair
      title="Exact issue (zoomed in)"
      left={
        // Something new (no position on the old page): the same coordinates there would show unrelated content.
        !before || (ev.afterBox && !ev.beforeBox && c.category !== "visual") ? <NoShot text="Not on the page before" /> : <HighlightShot src={before} marks={bMarks} mode="crop" cssWidth={DEVICE_PROFILES[c.device].viewport.width} focus={bFocus} alt="Before" />
      }
      right={now ? <HighlightShot src={now} marks={aMarks} mode="crop" cssWidth={DEVICE_PROFILES[c.device].viewport.width} focus={aFocus} alt="Now" /> : <NoShot text="No current picture" />}
    />
    {(bMarks.length > 0 || aMarks.length > 0) && (before || now) && (
      <Pair
        title="Whole page – where the change is (scroll to see the rest)"
        left={before ? <HighlightShot src={before} marks={bMarks} mode="full" cssWidth={cssW} alt="Whole page before" maxHeight={480} /> : <NoShot text="No baseline screenshot" />}
        right={now ? <HighlightShot src={now} marks={aMarks} mode="full" cssWidth={cssW} alt="Whole page now" maxHeight={480} /> : <NoShot text="No current picture" />}
      />
    )}
    </>
  );
}

function Pair({ left, right, title }: { left: React.ReactNode; right: React.ReactNode; title?: string }) {
  return (
    <div className="mt-3">
    {title && <div className="mb-1 text-xs font-bold tracking-wide text-indigo-700 uppercase">{title}</div>}
    <div className="grid gap-3 md:grid-cols-2">
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">Before (saved baseline)</div>
        {left}
      </div>
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-600">Now (latest check)</div>
        {right}
      </div>
    </div>
    </div>
  );
}

/** Word-level difference: which words were removed (baseline) and added (now). */
function wordDiff(a: string, b: string) {
  const A = a.split(/(\s+)/), B = b.split(/(\s+)/);
  if (A.length * B.length > 400_000) return null; // very long texts: plain view
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const left: Array<[string, boolean]> = [], right: Array<[string, boolean]> = [];
  let i = 0, j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { left.push([A[i], false]); right.push([B[j], false]); i++; j++; }
    else if (j < B.length && (i >= A.length || L[i][j + 1] >= L[i + 1][j])) right.push([B[j++], true]);
    else left.push([A[i++], true]);
  }
  // Consecutive changed words (and the spaces between them) form one piece.
  const pieces = (t: Array<[string, boolean]>) => {
    const out: string[] = [];
    let cur: string | null = null;
    for (const [w, ch] of t) {
      if (ch) cur = (cur ?? "") + w;
      else if (!w.trim() && cur !== null) cur += w;
      else {
        if (cur?.trim()) out.push(cur.trim());
        cur = null;
      }
    }
    if (cur?.trim()) out.push(cur.trim());
    return out;
  };
  return { left, right, removed: pieces(left), added: pieces(right) };
}

function Marked({ parts, cls }: { parts: Array<[string, boolean]>; cls: string }) {
  return <>{parts.map(([w, ch], k) => (ch && w.trim() ? <mark key={k} className={`rounded px-0.5 font-semibold ${cls}`}>{w}</mark> : <span key={k}>{w}</span>))}</>;
}

/** Spacing-only change: the exact spot with the added/removed space marked. */
function SpacingSpot({ a, b }: { a: string; b: string }) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const added = b.length > a.length;
  const t = added ? b : a;
  let j = i;
  while (j < t.length && /\s/.test(t[j])) j++;
  return (
    <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
      <span className="text-xs font-bold tracking-wide text-amber-800 uppercase">Exact difference: </span>
      a space was {added ? "added" : "removed"} here: <span className="font-mono">…{t.slice(Math.max(0, i - 40), i)}<mark className={`rounded px-1 font-bold ${added ? "bg-green-300 text-green-900" : "bg-red-300 text-red-900"}`}>␣</mark>{t.slice(j, j + 40)}…</span>
      <div className="mt-1 text-xs text-slate-600">Only the spacing differs; the words are the same. On screen this can look identical when the line wraps at that point.</div>
    </div>
  );
}

function WasNow({ c }: { c: Change }) {
  // Word-by-word highlighting only makes sense for text; visual/page changes show plain summaries.
  if (c.category === "visual" || c.category === "page") {
    return (
      <div className="mt-3 grid gap-2 md:grid-cols-2">
        <div className="rounded-lg bg-red-50 p-2"><div className="text-xs font-semibold text-red-800">Was (baseline)</div><div className="max-h-40 overflow-auto wrap-break-word whitespace-pre-wrap">{c.expected ?? "— (not there)"}</div></div>
        <div className="rounded-lg bg-green-50 p-2"><div className="text-xs font-semibold text-green-800">Now (current)</div><div className="max-h-40 overflow-auto wrap-break-word whitespace-pre-wrap">{c.actual ?? "— (not there anymore)"}</div></div>
      </div>
    );
  }
  const spacing = !!(c.expected && c.actual && c.expected !== c.actual && c.expected.replace(/\s+/g, "") === c.actual.replace(/\s+/g, ""));
  const d = c.expected && c.actual && !spacing ? wordDiff(c.expected, c.actual) : null;
  const q = (s: string) => `“${s.length > 120 ? s.slice(0, 120) + "…" : s}”`;
  return (
    <div className="mt-3">
      {spacing && <SpacingSpot a={c.expected!} b={c.actual!} />}
      {d && (d.removed.length > 0 || d.added.length > 0) && (
        <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <span className="text-xs font-bold tracking-wide text-amber-800 uppercase">Exact difference: </span>
          {d.removed.length > 0 && <span>removed <span className="rounded bg-red-200 px-1 text-red-900 line-through">{d.removed.slice(0, 5).map(q).join(", ")}</span> </span>}
          {d.added.length > 0 && <span>added <span className="rounded bg-green-200 px-1 text-green-900">{d.added.slice(0, 5).map(q).join(", ")}</span></span>}
          {d.removed.length + d.added.length > 10 && <span className="text-slate-500"> (and more – see the highlighted text below)</span>}
        </div>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded-lg bg-red-50 p-2"><div className="text-xs font-semibold text-red-800">Was (baseline)</div><div className="max-h-40 overflow-auto wrap-break-word whitespace-pre-wrap">{d ? <Marked parts={d.left} cls="bg-red-200 text-red-900 line-through" /> : (c.expected ?? "— (not there)")}</div></div>
        <div className="rounded-lg bg-green-50 p-2"><div className="text-xs font-semibold text-green-800">Now (current)</div><div className="max-h-40 overflow-auto wrap-break-word whitespace-pre-wrap">{d ? <Marked parts={d.right} cls="bg-green-200 text-green-900" /> : (c.actual ?? "— (not there anymore)")}</div></div>
      </div>
    </div>
  );
}

/** Re-checks a single page that failed to load and links to a side-by-side view when done. */
function RetryPage({ c, websiteId, baselineRunId }: { c: Change; websiteId: number; baselineRunId: number }) {
  const [state, setState] = useState<{ status: "idle" | "running" | "done" | "error"; msg?: string; runId?: number }>({ status: "idle" });
  async function retry() {
    setState({ status: "running", msg: "Checking the page again…" });
    const r = await fetch(`/api/websites/${websiteId}/capture`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ urls: [c.url], devices: [c.device] }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setState({ status: "error", msg: d.error ?? "Could not start the check" });
    for (let i = 0; i < 200; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      const j = await fetch(`/api/jobs/${d.job.id}`, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
      const job = j?.job;
      if (!job) continue;
      if (job.status === "completed") return setState({ status: "done", runId: job.result?.runId, msg: job.message });
      if (job.status === "failed" || job.status === "cancelled") return setState({ status: "error", msg: job.error ?? "The check did not finish" });
    }
    setState({ status: "error", msg: "Still running – see the Jobs page" });
  }
  if (state.status === "done")
    return (
      <span className="space-y-1">
        <span className="block text-green-800">{state.msg}</span>
        <Link className="pill pill-lg pill-solid-sky" href={`/explorer?website=${websiteId}&run=${baselineRunId}&compare=${state.runId}&url=${encodeURIComponent(c.urlKey)}&device=${c.device}&focus=compare`}>⇆ Compare side by side →</Link>
      </span>
    );
  return (
    <span className="space-y-1">
      <button type="button" className="pill pill-lg pill-solid-sky" onClick={retry} disabled={state.status === "running"}>
        {state.status === "running" ? "Checking…" : "Retry this page"}
      </button>
      {state.msg && <span className={`block text-xs ${state.status === "error" ? "text-red-700" : "text-slate-600"}`}>{state.msg}</span>}
    </span>
  );
}

function ChangeItem({ c, no, onReview, websiteId, baselineRunId }: { c: Change; no: number; onReview: ReviewFn; websiteId: number; baselineRunId: number }) {
  const ev = c.evidence;
  return (
    <li id={`change-${c.id}`} className={`px-4 py-4 text-sm ${c.reviewStatus === "ignored" ? "opacity-60" : ""}`} data-testid="change-item">
      <div className="flex flex-wrap items-center gap-2">
        <span className="badge bg-indigo-100 font-semibold text-indigo-800 tabular-nums" title="Change number">#{no}</span>
        <span title={SEVERITY_MEANING[c.severity]}><SeverityBadge severity={c.severity} /></span>
        <span className="text-base font-semibold text-slate-900">{friendlyTitle(c)}</span>
        <span className="ml-auto flex items-center gap-1">
          <StatusBadge status={c.reviewStatus} />
          {c.autoIgnored && <span className="text-xs text-gray-500">(rule)</span>}
        </span>
      </div>
      <div className="mt-1 text-slate-600">{c.description}</div>

      <ChangeVisual c={c} websiteId={websiteId} baselineRunId={baselineRunId} />

      {(c.expected || c.actual) && !isLoadFailure(c) && (
        <WasNow c={c} />
      )}

      <div className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-sky-900"><strong>What to do:</strong> {whatToDo(c)}</div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {c.reviewNote && <span className="text-purple-800">Note: {c.reviewNote}</span>}
        <span className="ml-auto flex flex-wrap gap-1">
          <button className="pill pill-emerald" title="This change is real / expected" onClick={() => onReview(c, "confirmed")}>✓ Confirm</button>
          <button className="pill pill-slate" title="Not a problem – hide it in this comparison" onClick={() => onReview(c, "ignored")}>Ignore</button>
          <button className="pill pill-amber" title="Ignore this exact change in future comparisons too" onClick={() => onReview(c, "ignored", true)}>Always ignore</button>
          <button className="pill pill-violet" title="Needs attention – add a note" onClick={() => onReview(c, "flagged")}>⚑ Flag</button>
          {c.reviewStatus !== "pending" && <button className="pill pill-slate" onClick={() => onReview(c, "pending")}>↺ Reset</button>}
        </span>
      </div>

      <details className="mt-2 text-xs text-slate-600">
        <summary className="cursor-pointer select-none">Technical details</summary>
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <span className="badge bg-gray-100 text-gray-700">category: {c.category}</span>
            <span className="badge bg-gray-100 text-gray-700">type: {c.changeType.replace("_", " ")}</span>
            {c.selector && <code className="rounded bg-gray-100 px-1">{c.selector}</code>}
          </div>
          <div className="flex flex-wrap gap-3">
            {ev.baselineScreenshot && <a className="text-blue-700 hover:underline" href={fileUrl(ev.baselineScreenshot)!} target="_blank" rel="noreferrer">full baseline screenshot</a>}
            {ev.currentScreenshot && <a className="text-blue-700 hover:underline" href={fileUrl(ev.currentScreenshot)!} target="_blank" rel="noreferrer">full current screenshot</a>}
            {ev.diffImage && <a className="text-blue-700 hover:underline" href={fileUrl(ev.diffImage)!} target="_blank" rel="noreferrer">pixel difference image</a>}
          </div>
          {ev.details?.length ? <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-2">{ev.details.join("\n")}</pre> : null}
        </div>
      </details>
    </li>
  );
}
