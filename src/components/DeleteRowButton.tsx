"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Small "Delete" button for a table row: asks for confirmation, calls DELETE on `url`, then refreshes the page. */
export default function DeleteRowButton({ url, confirmText, disabled, disabledTitle }: { url: string; confirmText: string; disabled?: boolean; disabledTitle?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function del() {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    const res = await fetch(url, { method: "DELETE" });
    setBusy(false);
    if (!res.ok) {
      window.alert((await res.json().catch(() => ({})))?.error ?? "Delete failed");
      return;
    }
    router.refresh();
  }
  return (
    <button type="button" onClick={del} disabled={disabled || busy} title={disabled ? disabledTitle : "Delete permanently"}
      className="whitespace-nowrap rounded border border-red-200 px-2 py-0.5 text-xs text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40">
      {busy ? "Deleting…" : "Delete"}
    </button>
  );
}
