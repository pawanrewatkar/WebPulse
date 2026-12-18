import { NextResponse, type NextRequest } from "next/server";
import { loginEnabled, SESSION_COOKIE, validSession } from "@/lib/session";

/** Team login: every page and API needs a valid session cookie (only when SITE_PASSWORD is set). */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!loginEnabled() || pathname === "/login" || pathname.startsWith("/api/auth/")) return NextResponse.next();
  if (await validSession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Please sign in" }, { status: 401 });
  const url = new URL("/login", request.url);
  if (pathname !== "/") url.searchParams.set("next", pathname + search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
