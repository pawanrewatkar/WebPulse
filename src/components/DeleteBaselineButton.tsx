"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLockBodyScroll } from "@/lib/useLockBodyScroll";

/**
 * Permanently deletes a baseline version after the user types its version number.
 * For the active version, the dialog says which version becomes active instead (`nextActiveVersion`).
 */
export default function DeleteBaselineButton(props: {
  websiteId: number;
  runId: number;
  version: number | null;
  comparisons: number;
  busy: boolean;
  isActive?: boolean;
  nextActiveVersion?: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const label = `v${props.version}`;
  const matches = typed.trim().toLowerCase() === label.toLowerCase();
  useLockBodyScroll(open);

  const close = () => {
    if (deleting) return;
    setOpen(false);
    setTyped("");
    setError(null);
  };

  async function del() {
    setError(null);
    setDeleting(true);
    const res = await fetch(`/api/websites/${props.websiteId}/baselines/${props.runId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmVersion: typed }),
    });
    const data = await res.json().catch(() => ({}));
    setDeleting(false);
    if (!res.ok) return setError(data.error ?? `Delete failed (${res.status})`);
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn border-rose-300 py-0.5 text-xs text-rose-700 hover:border-rose-400 hover:bg-rose-50 hover:text-rose-800" onClick={() => setOpen(true)}>
        Delete
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 text-left whitespace-normal" onClick={close}>
          <div role="dialog" aria-modal="true" aria-labelledby={`del-bl-${props.runId}`} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-rose-100 text-xl text-rose-700">!</div>
            <h2 id={`del-bl-${props.runId}`} className="text-lg font-semibold text-slate-900">Delete baseline {label}?</h2>
            <p className="mt-2 text-sm text-slate-600">This permanently removes:</p>
            <ul className="mt-2 list-disc pl-5 text-sm text-slate-600">
              <li>Baseline {label} with its screenshots and page data</li>
              <li>
                {props.comparisons > 0
                  ? `${props.comparisons} comparison(s) made against ${label}, with their changes, review notes and reports`
                  : `No comparisons were made against ${label}`}
              </li>
            </ul>
            {props.isActive ? (
              props.nextActiveVersion != null ? (
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {label} is the <strong>active baseline</strong>. After deleting it, <strong>v{props.nextActiveVersion}</strong> becomes the active baseline and is used for
                  comparisons. All other versions are not affected.
                </p>
              ) : (
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {label} is the <strong>only usable baseline</strong>. After deleting it, this website has no baseline: use <strong>Capture baseline</strong> before
                  comparing again.
                </p>
              )
            ) : (
              <p className="mt-2 text-sm text-slate-600">The active baseline and all other versions are not affected.</p>
            )}
            <p className="mt-3 text-sm font-medium text-rose-700">This cannot be undone.</p>
            {props.busy && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">A crawl or comparison is running for this website. Wait for it to finish first.</p>}
            <label className="label mt-4" htmlFor={`del-bl-input-${props.runId}`}>Type {label} to confirm</label>
            <input id={`del-bl-input-${props.runId}`} className="input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={label} autoFocus autoComplete="off" />
            {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn" onClick={close} disabled={deleting}>Cancel</button>
              <button type="button" className="btn-danger" onClick={del} disabled={!matches || deleting || props.busy}>
                {deleting ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
