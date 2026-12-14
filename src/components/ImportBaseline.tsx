"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLockBodyScroll } from "@/lib/useLockBodyScroll";

/**
 * "Import from ZIP / folder": a screenshots ZIP downloaded from this tool (or the folder extracted from it)
 * becomes a baseline version again – as a new version, or replacing only the uploaded pages in the active one.
 */
export default function ImportBaseline({ websiteId, hasActiveBaseline }: { websiteId: number; hasActiveBaseline: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} title="Create a baseline from a screenshots ZIP downloaded earlier, or its extracted folder">
        Import from ZIP / folder
      </button>
      {open && <Dialog websiteId={websiteId} hasActiveBaseline={hasActiveBaseline} onClose={() => setOpen(false)} />}
    </>
  );
}

function Dialog({ websiteId, hasActiveBaseline, onClose }: { websiteId: number; hasActiveBaseline: boolean; onClose: () => void }) {
  useLockBodyScroll();
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"new" | "update">("new");
  const [setActive, setSetActive] = useState(true);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function upload() {
    setBusy(true);
    setError(null);
    const fd = new FormData();
    for (const f of files) {
      fd.append("files", f);
      fd.append("paths", (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
    }
    fd.append("mode", mode);
    fd.append("label", label);
    fd.append("setActive", setActive ? "1" : "0");
    const r = await fetch(`/api/websites/${websiteId}/import-baseline`, { method: "POST", body: fd }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok) return setError(d?.error ?? "Import failed");
    setDone(`Baseline v${d.version} created from ${d.pages} imported screenshot(s).`);
    router.refresh();
  }

  const zipCount = files.filter((f) => /\.zip$/i.test(f.name)).length;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold text-slate-900">Import baseline from ZIP / folder</h2>
        <p className="mt-1 text-sm text-slate-600">
          Use a screenshots ZIP downloaded from this tool, or the folder extracted from it. Imported pages have screenshots only, so comparisons against them compare the pictures.
        </p>
        {done ? (
          <>
            <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">✓ {done}</p>
            <div className="mt-5 flex justify-end"><button type="button" className="btn-primary" onClick={onClose}>Close</button></div>
          </>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap gap-2">
              <label className="btn cursor-pointer">
                Choose ZIP file
                <input type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
              <label className="btn cursor-pointer">
                Choose folder
                <input type="file" className="hidden" {...({ webkitdirectory: "", directory: "" } as object)} multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
            </div>
            <p className="mt-2 text-xs text-slate-500">{files.length ? (zipCount ? `${files[0].name} selected` : `${files.length} file(s) from the folder selected`) : "Nothing selected yet"}</p>

            <div className="mt-4 space-y-2 text-sm text-slate-700">
              <label className="flex items-start gap-2"><input type="radio" className="mt-1" checked={mode === "new"} onChange={() => setMode("new")} /> <span><strong>New baseline version</strong> – exactly the pages in the upload</span></label>
              <label className={`flex items-start gap-2 ${hasActiveBaseline ? "" : "opacity-50"}`}><input type="radio" className="mt-1" disabled={!hasActiveBaseline} checked={mode === "update"} onChange={() => setMode("update")} /> <span><strong>Update selected pages</strong> – only the uploaded pages are replaced/added in the active baseline; all other pages stay as they are</span></label>
              {mode === "new" && <label className="flex items-center gap-2"><input type="checkbox" checked={setActive} onChange={(e) => setSetActive(e.target.checked)} /> Make it the active baseline (untick to only use it for comparisons)</label>}
              <input className="input" placeholder="Note (optional), e.g. “Restored from backup”" value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="button" className="btn-primary" disabled={busy || !files.length} onClick={upload}>{busy ? "Importing…" : "Import"}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
