/**
 * Team login session (signed cookie). Active only when SITE_PASSWORD is set in .env.local.
 * Uses Web Crypto so it works in the proxy and in route handlers. Changing the password signs everyone out.
 */
export const SESSION_COOKIE = "wcm_session";
export const SESSION_DAYS = 7;

export const loginEnabled = () => !!process.env.SITE_PASSWORD;
const siteUser = () => process.env.SITE_USER || "team";

async function sign(text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`${siteUser()}:${process.env.SITE_PASSWORD}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares without stopping at the first different character. */
export function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function checkLogin(username: string, password: string): boolean {
  return same(`${username.trim().toLowerCase()}:${password}`, `${siteUser().toLowerCase()}:${process.env.SITE_PASSWORD ?? ""}`);
}

export async function createSession(): Promise<string> {
  const expires = String(Date.now() + SESSION_DAYS * 86400_000);
  return `${expires}.${await sign(expires)}`;
}

export async function validSession(value: string | undefined): Promise<boolean> {
  if (!value) return false;
  const [expires, sig] = value.split(".");
  if (!expires || !sig || Number(expires) < Date.now()) return false;
  return same(sig, await sign(expires));
}
