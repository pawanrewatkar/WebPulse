"use client";

/** [x, y, width, height] in CSS pixels of the page. */
export type Box = [number, number, number, number];

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Indexes of the words that differ between two texts (longest-common-subsequence on words). */
export function changedWordIndexes(a: string, b: string): { a: number[]; b: number[] } {
  const A = words(a), B = words(b);
  if (!A.length || !B.length || A.length * B.length > 400_000) return { a: [], b: [] };
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ra: number[] = [], rb: number[] = [];
  let i = 0, j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) (i++, j++);
    else if (j < B.length && (i >= A.length || L[i][j + 1] >= L[i + 1][j])) rb.push(j++);
    else ra.push(i++);
  }
  return { a: ra, b: rb };
}

export const wordCount = (s: string) => words(s).length;

/**
 * Finds where the given words are inside a text block, from the screenshot pixels: text lines are the
 * rows with "ink", words are ink runs separated by wider gaps. Only used when the detected number of
 * words matches the text exactly, so a box is never drawn on the wrong word (null otherwise).
 */
export async function findWordBoxes(src: string, box: Box, cssWidth: number | undefined, total: number, wanted: number[]): Promise<Box[] | null> {
  if (!wanted.length || total <= 0) return null;
  const img = new Image();
  img.src = src;
  await img.decode();
  const k = cssWidth ? Math.max(1, img.naturalWidth / cssWidth) : 1;
  const x0 = Math.max(0, Math.floor(box[0] * k)), y0 = Math.max(0, Math.floor(box[1] * k));
  const w = Math.min(img.naturalWidth - x0, Math.ceil(box[2] * k)), h = Math.min(img.naturalHeight - y0, Math.ceil(box[3] * k));
  if (w < 4 || h < 4) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
  return locateWords(ctx.getImageData(0, 0, w, h).data, w, h, k, x0, y0, total, wanted);
}

/** Pure part of findWordBoxes (RGBA pixels of the block's area) – testable without a browser. */
export function locateWords(px: Uint8ClampedArray | Buffer, w: number, h: number, k: number, x0: number, y0: number, total: number, wanted: number[]): Box[] | null {
  const lum = new Uint8Array(w * h);
  const hist = new Uint32Array(32);
  for (let p = 0; p < w * h; p++) {
    const v = (px[p * 4] * 299 + px[p * 4 + 1] * 587 + px[p * 4 + 2] * 114) / 1000;
    lum[p] = v;
    hist[v >> 3]++;
  }
  const bg = (hist.indexOf(Math.max(...hist)) << 3) + 4; // most common brightness = background
  const ink = (p: number) => Math.abs(lum[p] - bg) > 70;

  // Text lines: runs of rows that contain ink.
  const lines: Array<[number, number]> = [];
  let start = -1;
  for (let y = 0; y <= h; y++) {
    let has = false;
    if (y < h) for (let x = 0; x < w && !has; x++) has = ink(y * w + x);
    if (has && start < 0) start = y;
    else if (!has && start >= 0) {
      if (y - start >= 3 * k) lines.push([start, y]);
      start = -1;
    }
  }
  if (!lines.length) return null;

  // Ink runs per line, then words = runs separated by a gap wider than `factor` × line height.
  const runsPerLine = lines.map(([t, b]) => {
    const runs: Array<[number, number]> = [];
    let s = -1;
    for (let x = 0; x <= w; x++) {
      let has = false;
      if (x < w) for (let y = t; y < b && !has; y++) has = ink(y * w + x);
      if (has && s < 0) s = x;
      else if (!has && s >= 0) (runs.push([s, x]), (s = -1));
    }
    return runs;
  });
  for (const factor of [0.22, 0.18, 0.26, 0.3, 0.15, 0.35]) {
    const found: Array<{ line: number; x1: number; x2: number }> = [];
    runsPerLine.forEach((runs, li) => {
      const thr = Math.max(2, (lines[li][1] - lines[li][0]) * factor);
      for (const [a, b] of runs) {
        const last = found[found.length - 1];
        if (last && last.line === li && a - last.x2 < thr) last.x2 = b;
        else found.push({ line: li, x1: a, x2: b });
      }
    });
    if (found.length !== total) continue;
    // Consecutive wanted words on the same line form one box.
    const out: Box[] = [];
    let cur: { line: number; x1: number; x2: number; last: number } | null = null;
    const flush = () => {
      if (!cur) return;
      const [t, b] = lines[cur.line];
      const pad = 3 * k;
      out.push([(x0 + cur.x1 - pad) / k, (y0 + t - pad) / k, (cur.x2 - cur.x1 + 2 * pad) / k, (b - t + 2 * pad) / k]);
      cur = null;
    };
    for (const i of [...wanted].sort((a, b) => a - b)) {
      const f = found[i];
      if (!f) continue;
      if (cur && cur.line === f.line && cur.last === i - 1) (cur.x2 = f.x2), (cur.last = i);
      else (flush(), (cur = { line: f.line, x1: f.x1, x2: f.x2, last: i }));
    }
    flush();
    return out.length ? out : null;
  }
  return null;
}
