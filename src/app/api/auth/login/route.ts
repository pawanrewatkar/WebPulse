import { NextResponse } from "next/server";
import { checkLogin, createSession, SESSION_COOKIE, SESSION_DAYS } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { username?: string; password?: string };
  if (!checkLogin(String(body.username ?? ""), String(body.password ?? ""))) {
    await new Promise((r) => setTimeout(r, 800)); // slows down password guessing
    return NextResponse.json({ error: "Wrong username or password" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSession(), { httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400 });
  return res;
}
