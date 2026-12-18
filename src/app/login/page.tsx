"use client";

import { useState } from "react";

/** Team sign-in page (shown when SITE_PASSWORD is set and there is no session). */
export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) }).catch(() => null);
    if (!r?.ok) {
      setBusy(false);
      return setError(r ? ((await r.json().catch(() => ({}))).error ?? "Sign-in failed") : "Cannot reach the server");
    }
    const next = new URLSearchParams(window.location.search).get("next");
    window.location.href = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  }

  return (
    <div className="flex min-h-[70vh] items-center justify-center">
      <form onSubmit={submit} className="w-full max-w-sm overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-xl">
        <div className="bg-indigo-700 px-6 py-5 text-white">
          <div className="text-xl font-bold">Website Change Monitor</div>
          <div className="text-sm text-white/80">Sign in to continue</div>
        </div>
        <div className="space-y-4 p-6">
          <label className="block text-sm font-medium text-slate-700">
            Username
            <input className="input mt-1 w-full" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Password
            <span className="relative mt-1 block">
              <input className="input w-full pr-10" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} title={show ? "Hide password" : "Show password"} className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-slate-500 hover:text-slate-800">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                  {show && <line x1="3" y1="3" x2="21" y2="21" />}
                </svg>
              </button>
            </span>
          </label>
          {error && <p className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </div>
      </form>
    </div>
  );
}
