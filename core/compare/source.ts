import { request } from "playwright";
import { getRepo } from "../db";
import { getStorage } from "../storage";
import { DEVICE_PROFILES } from "../devices";
import { safeFetch } from "../crawler/net";
import { patternToRegExp } from "../security/url";
import type { JobContext } from "../jobs/context";
import type { CrawlRun, Website } from "../types";

/** What the quick check compares, taken from the raw HTML (scripts, styles and comments removed). */
export interface SourceSnapshot {
  title: string;
  description: string;
  headings: string[];
  text: string[];
  links: string[];
  images: string[];
  formFields: string[];
  /** Texts of <label> elements (form field names as visitors see them). */
  labels?: string[];
}

export interface SourceChange {
  kind: "title" | "description" | "headings" | "text" | "links" | "images" | "formFields";
  removed: string[];
  added: string[];
  /** Where each item sits: the text line just before it on its page. */
  near?: Record<string, string>;
  /** Items that are form field labels. */
  labels?: string[];
}

export interface QuickPageResult {
  url: string;
  status: "unchanged" | "changed" | "removed" | "http_error" | "failed" | "no_source";
  httpStatus?: number | null;
  error?: string;
  changes?: SourceChange[];
}

export interface QuickCheckResult {
  baselineRunId: number;
  baselineVersion: number | null;
  checked: number;
  changed: number;
  failed: number;
  noSource: number;
  pages: QuickPageResult[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const clean = (s: string) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
/** URLs without query/hash, so cache-busting (?ver=…) and tracking parameters are not reported. */
const bareUrl = (u: string, base: string) => {
  try {
    const x = new URL(decode(u), base);
    return x.origin + x.pathname;
  } catch {
    return null;
  }
};
const all = (re: RegExp, s: string, group = 1) => [...s.matchAll(re)].map((m) => m[group]);
const uniqSorted = (a: Array<string | null>) => [...new Set(a.filter((x): x is string => !!x))].sort();
/** Dates, times and long numbers change on every visit ("Updated 2 minutes ago", counters). */
const NOISE = /^[\d\s:.,/\-–apmAPM]+$|\b\d{1,2}:\d{2}\b|\b(ago|just now)\b/;

export function snapshotFromHtml(html: string, baseUrl: string, ignore: RegExp[] = []): SourceSnapshot {
  const h = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    // Hidden anti-spam "honeypot" fields (Gravity Forms etc.) get a random label on every page load: invisible to visitors.
    .replace(/(<(div|li|p|span)\b[^>]*class=["'][^"']*(gform_validation_container|gfield--type-honeypot|honeypot)[^"']*["'][^>]*>[\s\S]*?)<label\b[^>]*>[\s\S]*?<\/label>/gi, "$1");
  const body = h.match(/<body\b[\s\S]*$/i)?.[0] ?? h;
  const text = body
    .replace(/<\/?(p|div|li|h[1-6]|br|tr|td|th|section|article|header|footer|nav|main|aside|button|label|option|figcaption|blockquote|dt|dd)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ") // remaining tags, also ones spanning several lines (their attributes are not text)
    .split("\n")
    .map(clean)
    .filter((t) => t.length > 1 && !NOISE.test(t) && !ignore.some((r) => r.test(t)));
  return {
    title: clean(h.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    description: decode(h.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ?? h.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] ?? "").trim(),
    headings: all(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, body).map(clean).filter(Boolean),
    text: [...new Set(text)],
    links: uniqSorted(all(/<a\b[^>]*?\shref=["']([^"'#][^"']*)["']/gi, body).filter((u) => !/^(mailto|tel|javascript):/i.test(u)).map((u) => bareUrl(u, baseUrl))),
    images: uniqSorted(all(/<img\b[^>]*?\s(?:data-src|src)=["']([^"']+)["']/gi, body).filter((u) => !u.startsWith("data:")).map((u) => bareUrl(u, baseUrl))),
    labels: [...new Set(all(/<label\b[^>]*>([\s\S]*?)<\/label>/gi, body).map(clean).filter(Boolean))],
    formFields: uniqSorted(all(/<(?:input|select|textarea)\b[^>]*?\sname=["']([^"']+)["']/gi, body)),
  };
}

/**
 * Same picture regardless of format, size variant or upload folder: image optimisers switch
 * photo.jpg → photo-768x771-1.avif / photo.webp without any visible change.
 */
export function imageKey(u: string): string {
  let n = (u.split("/").pop() ?? u).toLowerCase();
  n = n.replace(/(\.(jpe?g|png|gif|webp|avif|svg|bmp|tiff?))+$/, "");
  for (let prev = ""; prev !== n; ) {
    prev = n;
    n = n.replace(/-(\d+x\d+|\d+w|scaled|e\d{10,}|\d{1,2})$/, "");
  }
  return n;
}

const MAX_ITEMS = 25;
export function diffSnapshots(a: SourceSnapshot, b: SourceSnapshot): SourceChange[] {
  const out: SourceChange[] = [];
  for (const kind of ["title", "description"] as const) if (a[kind] !== b[kind]) out.push({ kind, removed: a[kind] ? [a[kind]] : [], added: b[kind] ? [b[kind]] : [] });
  for (const kind of ["headings", "text", "links", "images", "formFields"] as const) {
    const key = kind === "images" ? imageKey : (x: string) => x;
    const A = new Set(a[kind].map(key)),
      B = new Set(b[kind].map(key));
    const removed = a[kind].filter((x) => !B.has(key(x))).slice(0, MAX_ITEMS);
    const added = b[kind].filter((x) => !A.has(key(x))).slice(0, MAX_ITEMS);
    if (!removed.length && !added.length) continue;
    const c: SourceChange = { kind, removed, added };
    if (kind === "text" || kind === "headings") {
      const near: Record<string, string> = {};
      const moved = new Set([...removed, ...added]);
      const prev = (list: string[], x: string) => {
        for (let i = list.indexOf(x) - 1; i >= 0; i--) if (!moved.has(list[i])) return list[i]; // nearest unchanged line above
        return "";
      };
      for (const x of removed) near[x] = prev(a[kind], x);
      for (const x of added) near[x] = prev(b[kind], x);
      c.near = Object.fromEntries(Object.entries(near).filter(([, v]) => v));
      const L = new Set([...(a.labels ?? []), ...(b.labels ?? [])]);
      const lab = [...removed, ...added].filter((x) => L.has(x));
      if (lab.length) c.labels = lab;
    }
    out.push(c);
  }
  return out;
}

/**
 * Quick check: fetches the raw HTML of the baseline pages over HTTP (no browser, no screenshots) and compares
 * it with the source saved in the baseline. Fast, but blind to visual/CSS changes and to content added by scripts.
 */
export async function quickCompare(website: Website, baseline: CrawlRun, ctx: JobContext, onlyUrls?: string[]): Promise<QuickCheckResult> {
  const storage = getStorage();
  const s = website.settings;
  const ignore = s.ignoreTextPatterns.map(patternToRegExp).filter((r): r is RegExp => !!r);
  const device = baseline.devices.includes("desktop") ? "desktop" : baseline.devices[0];
  const pages = (await getRepo().listPages(baseline.id)).filter((p) => p.device === device && (!onlyUrls || onlyUrls.includes(p.url)));
  const rc = await request.newContext({ userAgent: DEVICE_PROFILES[device].userAgent, ignoreHTTPSErrors: false });
  const results: QuickPageResult[] = new Array(pages.length);
  let done = 0;
  try {
    let next = 0;
    const worker = async () => {
      while (next < pages.length) {
        const i = next++;
        const p = pages[i];
        await ctx.checkCancelled();
        const srcPath = p.domPath?.replace(/dom\.html$/, "source.html");
        const before = srcPath && (await storage.exists(srcPath)) ? await storage.readText(srcPath) : null;
        if (!before) {
          results[i] = { url: p.url, status: "no_source" };
        } else {
          const r = await safeFetch(rc, p.url, { readBody: true, timeoutMs: s.pageTimeoutMs });
          if (r.status === null) results[i] = { url: p.url, status: "failed", error: r.error };
          else if (r.status >= 400) results[i] = { url: p.url, status: r.status === 404 || r.status === 410 ? "removed" : "http_error", httpStatus: r.status };
          else {
            const changes = diffSnapshots(snapshotFromHtml(before, p.url, ignore), snapshotFromHtml(r.body ?? "", r.finalUrl, ignore));
            results[i] = changes.length ? { url: p.url, status: "changed", httpStatus: r.status, changes } : { url: p.url, status: "unchanged", httpStatus: r.status };
          }
        }
        done++;
        await ctx.progress(done / Math.max(pages.length, 1), `Quick check ${done}/${pages.length}: ${p.url}`);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    await rc.dispose().catch(() => {});
  }
  return {
    baselineRunId: baseline.id,
    baselineVersion: baseline.version,
    checked: results.filter((r) => r.status !== "no_source").length,
    changed: results.filter((r) => r.status === "changed" || r.status === "removed" || r.status === "http_error").length,
    failed: results.filter((r) => r.status === "failed").length,
    noSource: results.filter((r) => r.status === "no_source").length,
    pages: results,
  };
}
