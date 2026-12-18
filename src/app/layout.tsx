import type { Metadata } from "next";
import Link from "next/link";
import NavLinks from "@/components/NavLinks";
import ScheduledNotices from "@/components/ScheduledNotices";
import LogoutButton from "@/components/LogoutButton";
import { cookies } from "next/headers";
import { loginEnabled, SESSION_COOKIE, validSession } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = {
  title: "Website Change Monitor",
  description: "Website change detection & QA monitoring",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Not signed in (team login on): only the sign-in page is shown, without menu or notices.
  const signedIn = !loginEnabled() || (await validSession((await cookies()).get(SESSION_COOKIE)?.value));
  return (
    // Browser extensions (e.g. Katalon Recorder, Grammarly) add attributes to <html> before React loads;
    // suppressHydrationWarning ignores those attribute differences on this element only.
    <html lang="en" suppressHydrationWarning>
      {/* Same for <body> (e.g. Grammarly adds data-gr-* attributes). */}
      <body className="min-h-screen antialiased" suppressHydrationWarning>
        <header className="border-b border-slate-800 bg-[#132b4a]">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-2 px-4 py-3">
            <Link href="/" className="flex items-center gap-2 font-semibold text-white">
              <span className="relative flex h-7 w-7 items-center justify-center rounded-lg bg-white/20 ring-1 ring-white/30">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
              </span>
              Website Change Monitor
            </Link>
            {signedIn && <NavLinks />}
            {signedIn && loginEnabled() && <LogoutButton />}
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6">
          {signedIn && <ScheduledNotices />}
          {children}
        </main>
      </body>
    </html>
  );
}
