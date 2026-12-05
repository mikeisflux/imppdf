/* Divinity Stickers — a sticker sheet for the UV flatbed: every sticker on the
 * sheet gets a W1 white under-base that follows its exact shape, and the
 * sheet goes out as the same TIFF the box and the pens use (rules 1–6, 10).
 *
 * "Select all of each sticker": the sheet is rendered with a transparent
 * background, so a sheet exported with real transparency already carries the
 * stickers' coverage as its alpha. A sheet that sits on a flat WHITE page
 * (the common export) is handled by flooding from the sheet's edges through
 * near-white: everything the flood reaches is background and goes to alpha
 * 0, everything it cannot reach is a sticker. A white sticker with a dark
 * border survives because the border stops the flood; white INSIDE a sticker
 * is never touched. The edge of the flood ramps (none at ≤221, full at
 * ≥245), never a hard threshold, so anti-aliased sticker edges stay soft.
 *
 * Then W1 = alpha choked `chokePx` (default 3, as the box) so misregistration
 * never shows a white halo past a sticker's edge; V1 = alpha unchoked when
 * varnish is on; both inverted; an empty sheet gets nothing. The stickers
 * are also counted (connected coverage on a coarse grid) so the panel can
 * say what it found before anything prints.                               */

import { pensPlanesFromRgba } from './pens.ts';

export interface StickerSheetOptions {
  page?: number;          // 1-based (default 1)
  dpi?: number;           // default 300
  chokePx?: number;       // W1 choke (default 3)
  varnish?: boolean;      // V1 plate (default ON: it is the first layer down on clear stock)
  whiteBg?: boolean;      // treat a white page background as transparent (default ON)
  /** Reverse print on CLEAR stock (default ON): the sheet is printed on the
   *  back of the film and viewed through it, so the whole sheet is MIRRORED
   *  left-to-right. The X600 then lays varnish first (against the film),
   *  color over it, and the white LAST on top as the backing — that order
   *  is the RIP's print mode; the file carries the plates. */
  mirror?: boolean;
  /** Smallest blob counted as a sticker, as a fraction of the sheet (default 0.0005 = 0.05%). */
  minStickerFrac?: number;
}

export interface StickerBox { x: number; y: number; w: number; h: number; areaPx: number; }

export interface StickerReport {
  w: number; h: number;             // px at the analysis dpi
  stickers: StickerBox[];
  coverageFrac: number;             // ink coverage of the sheet after background removal
  hadTransparency: boolean;         // the render already carried alpha < 255 somewhere
}

/** Knock the WHITE page background out of an RGBA render, in place: every
 *  near-white pixel reachable from the sheet's edges goes to alpha 0 through
 *  a soft ramp. Returns how many pixels were touched. */
export function knockoutWhiteBackground(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, none = 221, full = 245): number {
  const n = w * h;
  // Luminance plane (transparent pixels count as background too).
  const lum = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = rgba[p + 3]!;
    lum[i] = a <= 5 ? 255 : Math.round(0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!);
  }
  // Flood from the border through lum >= none (the generous side of the ramp).
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (i: number) => { if (!seen[i] && lum[i]! >= none) { seen[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp > 0) {
    const i = stack[--sp]!;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  // Apply the ramp inside the flood only.
  let touched = 0;
  for (let i = 0, p = 3; i < n; i++, p += 4) {
    if (!seen[i]) continue;
    const l = lum[i]!;
    const k = l >= full ? 0 : l <= none ? 1 : (full - l) / (full - none);   // keep
    const a = rgba[p]!;
    const na = Math.round(a * k);
    if (na !== a) { rgba[p] = na; touched++; }
  }
  return touched;
}

/** Mirror an RGBA raster left-to-right, in place. */
export function mirrorRgba(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): void {
  const half = w >> 1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < half; x++) {
      const a = row + x * 4, b = row + (w - 1 - x) * 4;
      for (let c = 0; c < 4; c++) { const t = rgba[a + c]!; rgba[a + c] = rgba[b + c]!; rgba[b + c] = t; }
    }
  }
}

/** Count the stickers: connected regions of coverage (alpha > 0) on a coarse
 *  grid, each at least `minFrac` of the sheet. Returns their boxes in px. */
export function findStickers(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, minFrac = 0.0005, step?: number): StickerBox[] {
  const st = Math.max(1, step ?? (Math.round(Math.min(w, h) / 400) || 1));
  const gw = Math.ceil(w / st), gh = Math.ceil(h / st);
  const ink = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    // A cell is ink if any sampled pixel in it has coverage.
    let hit = 0;
    const x0 = gx * st, y0 = gy * st;
    for (let y = y0; y < Math.min(h, y0 + st) && !hit; y++) for (let x = x0; x < Math.min(w, x0 + st); x++) {
      if (rgba[(y * w + x) * 4 + 3]! > 8) { hit = 1; break; }
    }
    ink[gy * gw + gx] = hit;
  }
  const label = new Int32Array(gw * gh).fill(-1);
  const stack = new Int32Array(gw * gh);
  const out: StickerBox[] = [];
  const minCells = (minFrac * w * h) / (st * st);
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || label[s] >= 0) continue;
    let sp = 0, area = 0, x0 = gw, y0 = gh, x1 = -1, y1 = -1;
    stack[sp++] = s; label[s] = s;
    while (sp > 0) {
      const c = stack[--sp]!; area++;
      const cx = c % gw, cy = (c / gw) | 0;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      const nb = [cx > 0 ? c - 1 : -1, cx < gw - 1 ? c + 1 : -1, cy > 0 ? c - gw : -1, cy < gh - 1 ? c + gw : -1,
        // 8-connectivity so a thin diagonal outline still holds a sticker together
        cx > 0 && cy > 0 ? c - gw - 1 : -1, cx < gw - 1 && cy > 0 ? c - gw + 1 : -1,
        cx > 0 && cy < gh - 1 ? c + gw - 1 : -1, cx < gw - 1 && cy < gh - 1 ? c + gw + 1 : -1];
      for (const q of nb) if (q >= 0 && ink[q] && label[q] < 0) { label[q] = s; stack[sp++] = q; }
    }
    if (area >= minCells) out.push({ x: x0 * st, y: y0 * st, w: (x1 - x0 + 1) * st, h: (y1 - y0 + 1) * st, areaPx: area * st * st });
  }
  out.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  return out;
}

async function renderPage(bytes: Uint8Array, page: number, dpi: number): Promise<{ w: number; h: number; rgba: Uint8ClampedArray; wPt: number; hPt: number }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pg = await doc.getPage(Math.min(doc.numPages, Math.max(1, Math.round(page))));
  const vp1 = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: dpi / 72 });
  const w = Math.max(1, Math.round(vp.width)), h = Math.max(1, Math.round(vp.height));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Transparent background and an integer transform: the alpha IS the coverage.
  await pg.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, 0, 0], background: 'rgba(0,0,0,0)' }).promise;
  const rgba = ctx.getImageData(0, 0, w, h).data as Uint8ClampedArray;
  try { await doc.destroy(); } catch { /* ignore */ }
  return { w, h, rgba, wPt: vp1.width, hPt: vp1.height };
}

/** What the sheet carries, at a modest resolution, for the panel. Browser only. */
export async function inspectStickerSheet(bytes: Uint8Array, opts: StickerSheetOptions = {}): Promise<StickerReport> {
  const dpi = Math.min(opts.dpi ?? 300, 100);
  const { w, h, rgba } = await renderPage(bytes, opts.page ?? 1, dpi);
  let hadTransparency = false;
  for (let p = 3; p < rgba.length; p += 4) if (rgba[p]! < 250) { hadTransparency = true; break; }
  if (opts.whiteBg !== false) knockoutWhiteBackground(rgba, w, h);
  const stickers = findStickers(rgba, w, h, opts.minStickerFrac ?? 0.0005);
  let ink = 0;
  for (let p = 3; p < rgba.length; p += 4) if (rgba[p]! > 0) ink++;
  return { w, h, stickers, coverageFrac: ink / (w * h), hadTransparency };
}

/** The flatbed TIFF for one sheet page. Browser only (pdf.js + canvas). */
export async function divinityStickersTiff(bytes: Uint8Array, opts: StickerSheetOptions = {}): Promise<{ tiff: Uint8Array; stickers: number }> {
  const dpi = opts.dpi ?? 300;
  const { w, h, rgba } = await renderPage(bytes, opts.page ?? 1, dpi);
  if (opts.whiteBg !== false) knockoutWhiteBackground(rgba, w, h);
  const stickers = findStickers(rgba, w, h, opts.minStickerFrac ?? 0.0005).length;
  if (opts.mirror !== false) mirrorRgba(rgba, w, h);
  const { buf } = pensPlanesFromRgba(rgba, w, h, { chokePx: opts.chokePx ?? 3, varnish: opts.varnish !== false, white: true });
  const { encodeRgbSpotTiff } = await import('./tiff.ts');
  const { srgbProfile } = await import('./srgb-profile.ts');
  const tiff = encodeRgbSpotTiff({ width: w, height: h, interleaved: buf, spotNames: ['W1', 'V1'], alpha: true, iccProfile: srgbProfile(), dpi });
  return { tiff, stickers };
}

/* ── Three layer files for PrintExp ────────────────────────────────────────────
 * The shop prints the stickers on a Chinese UV flatbed through PrintExp,
 * which takes multi-layer jobs as SEPARATE image files, one per layer, laid
 * down in the order they are listed. So instead of one TIFF with spot
 * channels, three plain RGB TIFFs of identical pixel size, all mirrored:
 *   1-varnish  the V1 plate as a mask (first down, against the clear film)
 *   2-color    the artwork over white (no alpha: white = no CMYK)
 *   3-white    the W1 plate as a mask, choked (last, the backing)
 * Mask polarity is the RIP's convention: `maskInk` 'black' (ink where the
 * file is black — the box's spot-channel polarity) or 'white'.             */

export interface StickerLayer { name: string; bytes: Uint8Array; }

/** Pure: the three layers' RGB planes from an RGBA render. */
export function stickerLayerPlanes(
  rgba: Uint8ClampedArray | Uint8Array, w: number, h: number,
  opts: { chokePx?: number; maskInk?: 'black' | 'white' } = {},
): { color: Uint8Array; white: Uint8Array; varnish: Uint8Array } {
  const { buf, spp } = pensPlanesFromRgba(rgba, w, h, { chokePx: opts.chokePx ?? 3, varnish: true, white: true });
  const n = w * h;
  const color = new Uint8Array(n * 3), white = new Uint8Array(n * 3), varnish = new Uint8Array(n * 3);
  const inkIsBlack = (opts.maskInk ?? 'black') === 'black';
  for (let i = 0, q = 0, c = 0; i < n; i++, q += spp, c += 3) {
    const a = buf[q + 3]! / 255;
    // Color over white: a soft edge pixel prints its share, not full color.
    color[c] = Math.round(buf[q]! * a + 255 * (1 - a));
    color[c + 1] = Math.round(buf[q + 1]! * a + 255 * (1 - a));
    color[c + 2] = Math.round(buf[q + 2]! * a + 255 * (1 - a));
    // Plates in the TIFF are inverted (0 = full ink); a mask file follows the RIP's convention.
    const wInk = 255 - buf[q + 4]!, vInk = 255 - buf[q + 5]!;
    const wv = inkIsBlack ? 255 - wInk : wInk, vv = inkIsBlack ? 255 - vInk : vInk;
    white[c] = white[c + 1] = white[c + 2] = wv;
    varnish[c] = varnish[c + 1] = varnish[c + 2] = vv;
  }
  return { color, white, varnish };
}

/** The three files, mirrored for clear stock unless `mirror` is false. Browser only. */
export async function divinityStickersLayers(
  bytes: Uint8Array, opts: StickerSheetOptions & { maskInk?: 'black' | 'white'; baseName?: string } = {},
): Promise<{ files: StickerLayer[]; stickers: number; w: number; h: number }> {
  const dpi = opts.dpi ?? 300;
  const { w, h, rgba } = await renderPage(bytes, opts.page ?? 1, dpi);
  if (opts.whiteBg !== false) knockoutWhiteBackground(rgba, w, h);
  const stickers = findStickers(rgba, w, h, opts.minStickerFrac ?? 0.0005).length;
  if (opts.mirror !== false) mirrorRgba(rgba, w, h);
  const planes = stickerLayerPlanes(rgba, w, h, { chokePx: opts.chokePx ?? 3, maskInk: opts.maskInk });
  const { encodeRgbSpotTiff } = await import('./tiff.ts');
  const { srgbProfile } = await import('./srgb-profile.ts');
  const enc = (p: Uint8Array) => encodeRgbSpotTiff({ width: w, height: h, interleaved: p, spotNames: [], alpha: false, iccProfile: srgbProfile(), dpi });
  const base = (opts.baseName ?? 'divinity-stickers').replace(/\.[a-z0-9]+$/i, '');
  const files: StickerLayer[] = [
    { name: `${base}-1-varnish.tif`, bytes: enc(planes.varnish) },
    { name: `${base}-2-color.tif`, bytes: enc(planes.color) },
    { name: `${base}-3-white.tif`, bytes: enc(planes.white) },
  ];
  return { files, stickers, w, h };
}
