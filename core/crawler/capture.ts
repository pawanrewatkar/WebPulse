import crypto from "node:crypto";
import type { BrowserContext, Page } from "playwright";
import sharp, { type OverlayOptions } from "sharp";
import {
  buildNoiseCss,
  EXTRACT_SCRIPT,
  FREEZE_SLIDERS_SCRIPT,
  SETTLE_SCRIPT,
} from "./extract";
import { errorMessage } from "../logger";
import { normalizeUrl } from "../security/url";
import type { PageData, PageStatus } from "../types";

export interface CaptureOptions {
  timeoutMs: number;
  waitAfterLoadMs: number;
  maxScreenshotHeight: number;
  ignoreSelectors: string[];
  retries: number;
  loginUrl?: string | null;
}

export interface CaptureResult {
  status: PageStatus;
  httpStatus: number | null;
  finalUrl: string | null;
  error: string | null;
  title: string | null;
  data: PageData | null;
  screenshot: Buffer | null;
  thumbnail: Buffer | null;
  screenshotWidth: number | null;
  screenshotHeight: number | null;
  html: string | null;
  /** Raw HTML as sent by the server (before scripts run), for the source-code quick check. */
  source: string | null;
  contentHash: string | null;
  loadMs: number | null;
  attempts: number;
}

function friendlyError(e: unknown): string {
  const msg = errorMessage(e);
  if (/Timeout .*exceeded/i.test(msg))
    return `Timed out loading page (${msg.match(/Timeout (\d+)ms/)?.[1] ?? "?"} ms)`;
  if (/ERR_NAME_NOT_RESOLVED/.test(msg))
    return "DNS lookup failed (host not found)";
  if (/ERR_CONNECTION_REFUSED/.test(msg)) return "Connection refused";
  if (/ERR_BLOCKED_BY_CLIENT/.test(msg))
    return "Blocked by SSRF protection (private/internal address)";
  if (/ERR_CERT|SSL/i.test(msg)) return `TLS/certificate error: ${msg}`;
  if (/ERR_ABORTED/.test(msg))
    return "Navigation aborted (download or blocked resource)";
  return msg;
}

/** origin + path, ignoring query (e.g. /login?next=/account matches /login). */
function pathKey(u: string): string {
  const n = new URL(normalizeUrl(u));
  return n.origin + n.pathname;
}

export function contentHashOf(data: PageData): string {
  const h = crypto.createHash("sha1");
  h.update(data.title);
  for (const x of data.headings) h.update(`h${x.level}:${x.text}\n`);
  for (const x of data.textBlocks) h.update(x.text + "\n");
  return h.digest("hex");
}

/** Loads one URL in a fresh page and captures screenshot, DOM and extracted data, with retries. */
export async function capturePage(
  context: BrowserContext,
  url: string,
  opts: CaptureOptions,
): Promise<CaptureResult> {
  let lastError = "";
  const maxAttempts = 1 + Math.max(0, opts.retries);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const page = await context.newPage();
    const started = Date.now();
    try {
      page.setDefaultTimeout(opts.timeoutMs);
      const response = await page.goto(url, {
        waitUntil: "load",
        timeout: opts.timeoutMs,
      });
      const httpStatus = response?.status() ?? 200;
      const source = response ? await response.text().catch(() => null) : null;
      if (httpStatus >= 500 && attempt < maxAttempts) {
        lastError = `HTTP ${httpStatus}`;
        await page.close().catch(() => {});
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      await page
        .waitForLoadState("networkidle", {
          timeout: Math.min(10_000, opts.timeoutMs),
        })
        .catch(() => {});
      const loadMs = Date.now() - started;
      const finalUrl = page.url();

      // Session lost / not authenticated: treat as a failed capture, never as content.
      if (
        opts.loginUrl &&
        finalUrl &&
        pathKey(finalUrl) === pathKey(opts.loginUrl) &&
        pathKey(url) !== pathKey(opts.loginUrl)
      ) {
        await page.close().catch(() => {});
        return emptyResult(
          "failed",
          httpStatus,
          finalUrl,
          "Redirected to the login page – session is not authenticated",
          attempt,
        );
      }

      await page
        .addStyleTag({ content: buildNoiseCss(opts.ignoreSelectors) })
        .catch(() => {});
      await page
        .evaluate(`(${SETTLE_SCRIPT})(${opts.maxScreenshotHeight})`)
        .catch(() => {});
      // Show every slider on its first slide so each visit captures the same image.
      const frozen = (await page
        .evaluate(`(${FREEZE_SLIDERS_SCRIPT})()`)
        .catch(() => 0)) as number;
      if (frozen > 0) await page.waitForTimeout(1500); // let the slide transition finish
      if (opts.waitAfterLoadMs) await page.waitForTimeout(opts.waitAfterLoadMs);

      const data = (await page.evaluate(
        `(${EXTRACT_SCRIPT})(${JSON.stringify({ ignoreSelectors: opts.ignoreSelectors, requestedUrl: url })})`,
      )) as PageData;
      const html = await page.content();

      const vp = page.viewportSize()!;
      const fullHeight = Math.max(vp.height, data.layout.scrollHeight);
      const shotHeight = Math.min(fullHeight, opts.maxScreenshotHeight);
      // Chromium's full-page screenshot leaves embedded frames (forms, maps, videos from other sites)
      // blank when they are below the first screen. For such pages, capture with a window as tall as the page.
      // If the page layout changes with a tall window, the frames are pasted in one by one instead.
      const framesBelowFold =
        shotHeight > vp.height &&
        ((await page
          .evaluate(HAS_IFRAME_BELOW_FOLD_SCRIPT)
          .catch(() => false)) as boolean);
      let screenshot: Buffer | null = null;
      if (framesBelowFold)
        screenshot = await tallViewportScreenshot(page, vp, shotHeight).catch(
          () => null,
        );
      if (!screenshot) {
        screenshot = await page.screenshot({
          fullPage: true,
          animations: "disabled",
          caret: "hide",
          type: "png",
          clip: { x: 0, y: 0, width: vp.width, height: shotHeight },
        });
        if (framesBelowFold) {
          const base = screenshot;
          screenshot = await paintFramesInto(page, base, vp, shotHeight).catch(
            () => base,
          );
        }
      }
      const meta = await sharp(screenshot).metadata();
      const thumbnail = await sharp(screenshot)
        .resize(400, 300, { fit: "cover", position: "top" })
        .jpeg({ quality: 70 })
        .toBuffer();

      await page.close().catch(() => {});
      return {
        status: httpStatus >= 400 ? "http_error" : "captured",
        httpStatus,
        finalUrl,
        error:
          httpStatus >= 400
            ? `HTTP ${httpStatus}`
            : fullHeight > shotHeight
              ? `Screenshot truncated at ${shotHeight}px (page is ${fullHeight}px)`
              : null,
        title: data.title || null,
        data,
        screenshot,
        thumbnail,
        screenshotWidth: meta.width ?? vp.width,
        screenshotHeight: meta.height ?? shotHeight,
        html,
        source,
        contentHash: contentHashOf(data),
        loadMs,
        attempts: attempt,
      };
    } catch (e) {
      lastError = friendlyError(e);
      await page.close().catch(() => {});
      if (attempt < maxAttempts && !/SSRF/.test(lastError))
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      else break;
    }
  }
  return emptyResult(
    "failed",
    null,
    null,
    `${lastError} (after ${maxAttempts} attempt${maxAttempts > 1 ? "s" : ""})`,
    maxAttempts,
  );
}

/** True when a visible iframe extends below the first screen (plain JS string: runs in the browser). */
const HAS_IFRAME_BELOW_FOLD_SCRIPT = String.raw`(() => {
  const vh = window.innerHeight;
  return Array.from(document.querySelectorAll('iframe')).some((f) => {
    const r = f.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(f);
    if (s.visibility === 'hidden' || s.display === 'none') return false;
    return r.bottom + window.scrollY > vh;
  });
})()`;

/**
 * Screenshot taken with the window resized to the page height, so every embedded frame is painted.
 * Returns null (caller falls back to the normal full-page screenshot) when the page layout depends on
 * the window height (e.g. full-screen sections) – that would distort the capture.
 */
async function tallViewportScreenshot(
  page: Page,
  vp: { width: number; height: number },
  shotHeight: number,
): Promise<Buffer | null> {
  const heightOf = () =>
    page.evaluate("document.documentElement.scrollHeight") as Promise<number>;
  await page.evaluate("window.scrollTo(0, 0)");
  const before = await heightOf();
  await page.setViewportSize({ width: vp.width, height: shotHeight });
  try {
    await page
      .waitForLoadState("networkidle", { timeout: 5000 })
      .catch(() => {});
    await page.waitForTimeout(1500); // let frames (incl. lazy-loaded ones) paint
    const after = await heightOf();
    if (Math.abs(after - before) > 2) return null;
    return await page.screenshot({
      animations: "disabled",
      caret: "hide",
      type: "png",
      clip: { x: 0, y: 0, width: vp.width, height: shotHeight },
    });
  } finally {
    await page.setViewportSize(vp).catch(() => {});
  }
}

/** Page-coordinate boxes of visible iframes that reach below the first screen. */
const FRAME_RECTS_SCRIPT = String.raw`(() => Array.from(document.querySelectorAll('iframe')).map((f) => {
  const r = f.getBoundingClientRect();
  const s = getComputedStyle(f);
  if (r.width < 2 || r.height < 2 || s.visibility === 'hidden' || s.display === 'none') return null;
  if (r.bottom + window.scrollY <= window.innerHeight) return null;
  f.setAttribute('data-wcm-frame', '');
  return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
}).filter(Boolean).slice(0, 10))()`;

/** Hides floating layers (pop-ups, chat bubbles, sticky bars) that could cover a frame while it is captured. */
const HIDE_OVERLAYS_SCRIPT = String.raw`(() => {
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const p = getComputedStyle(el).position;
    if ((p === 'fixed' || p === 'sticky') && !el.querySelector('[data-wcm-frame]') && !el.hasAttribute('data-wcm-frame')) el.setAttribute('data-wcm-overlay', '');
  }
  if (!document.getElementById('wcm-overlay-style')) {
    const s = document.createElement('style');
    s.id = 'wcm-overlay-style';
    s.textContent = '[data-wcm-overlay]{visibility:hidden !important}';
    document.head.appendChild(s);
  }
})()`;

const RESTORE_OVERLAYS_SCRIPT = String.raw`(() => {
  document.getElementById('wcm-overlay-style')?.remove();
  for (const el of Array.from(document.querySelectorAll('[data-wcm-overlay],[data-wcm-frame]'))) { el.removeAttribute('data-wcm-overlay'); el.removeAttribute('data-wcm-frame'); }
})()`;

/**
 * Fallback: scrolls each frame into the middle of the window (where it is painted), captures it and pastes it
 * into the full-page screenshot at its page position. The page layout itself is not changed.
 */
async function paintFramesInto(
  page: Page,
  shot: Buffer,
  vp: { width: number; height: number },
  shotHeight: number,
): Promise<Buffer> {
  const rects = (await page.evaluate(FRAME_RECTS_SCRIPT)) as Array<{
    x: number;
    y: number;
    w: number;
    h: number;
  }>;
  if (!rects.length) return shot;
  const dpr = (await page.evaluate("window.devicePixelRatio")) as number;
  const meta = await sharp(shot).metadata();
  const W = meta.width ?? 0,
    H = meta.height ?? 0;
  const layers: OverlayOptions[] = [];
  const seg = Math.max(100, Math.floor(vp.height * 0.6)); // tall frames are captured in parts
  try {
    for (const r of rects) {
      for (let off = 0; off < r.h; off += seg) {
        const docTop = r.y + off;
        if (docTop >= shotHeight) break;
        const segH = Math.min(seg, r.h - off, shotHeight - docTop);
        await page.evaluate(
          `window.scrollTo(0, ${Math.max(0, Math.round(docTop - (vp.height - segH) / 2))})`,
        );
        await page.waitForTimeout(off === 0 ? 1500 : 400);
        const scrollY = (await page.evaluate("window.scrollY")) as number;
        const vy = docTop - scrollY;
        if (vy < 0 || vy + segH > vp.height + 1) continue; // could not bring this part into view
        await page.evaluate(HIDE_OVERLAYS_SCRIPT); // again each time: pop-ups can appear while scrolling
        const view = await page.screenshot({
          animations: "disabled",
          caret: "hide",
          type: "png",
        });
        const vm = await sharp(view).metadata();
        const left = Math.max(0, Math.round(r.x * dpr));
        const top = Math.round(vy * dpr);
        const width = Math.min(
          Math.round(r.w * dpr),
          (vm.width ?? 0) - left,
          W - left,
        );
        const height = Math.min(
          Math.round(segH * dpr),
          (vm.height ?? 0) - top,
          H - Math.round(docTop * dpr),
        );
        if (width < 2 || height < 2) continue;
        const piece = await sharp(view)
          .extract({ left, top, width, height })
          .toBuffer();
        layers.push({ input: piece, left, top: Math.round(docTop * dpr) });
      }
    }
  } finally {
    await page.evaluate(RESTORE_OVERLAYS_SCRIPT).catch(() => {});
    await page.evaluate("window.scrollTo(0, 0)").catch(() => {});
  }
  return layers.length ? sharp(shot).composite(layers).png().toBuffer() : shot;
}

function emptyResult(
  status: PageStatus,
  httpStatus: number | null,
  finalUrl: string | null,
  error: string,
  attempts: number,
): CaptureResult {
  return {
    status,
    httpStatus,
    finalUrl,
    error,
    title: null,
    data: null,
    screenshot: null,
    thumbnail: null,
    screenshotWidth: null,
    screenshotHeight: null,
    html: null,
    source: null,
    contentHash: null,
    loadMs: null,
    attempts,
  };
}
