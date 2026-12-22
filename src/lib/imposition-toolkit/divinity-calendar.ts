/* Divinity Calendar — a saddle-stitched WALL calendar: landscape pages,
 * 10.25" wide × 8.5" tall (the long edge horizontal), folded and stapled
 * along the TOP edge so the calendar hangs from the fold and opens upward.
 *
 * DEFAULT OUTPUT IS FIERY-STYLE (owner: "just like the Fiery Booklet one"):
 * the press's booklet maker does the folding, so the tool outputs SINGLE
 * pages in reading order and only trims the SPINE-side bleed off each page —
 * and with a top fold the spine is the TOP edge of EVERY page (a leaf turned
 * over a horizontal staple keeps its top at the top, so there is no
 * recto/verso alternation as in a side-bound book). The other three edges
 * keep their bleed; the TrimBox is written. The document is edited IN PLACE
 * like fieryBooklet, so the colour context survives. Nothing is padded — the
 * Fiery pads. The cover comes out the same way as its own 4-page PDF (front,
 * inside front, inside back, back — a 2-page upload is front, blank, blank,
 * back) so it runs through the booklet maker as a one-sheet booklet.
 *
 * `mode: 'flat'` instead imposes the leaves here, for a press that does not:
 * the flat sheet is one leaf of the book: trim 10.25 × 17 portrait, the fold
 * across its middle, two 10.25 × 8.5 panels stacked. Pages are imposed in
 * saddle-stitch order (sheet k: front = pages 2k+1 and N−2k, back = 2k+2 and
 * N−2k−1), and every panel is oriented for how it HANGS:
 *
 *   Closed: page 1 (the cover) hangs below the staple reading upright, so on
 *   the flat sheet the BOTTOM panel is upright. The last page hangs behind it,
 *   the same way up as seen from the back — on the flat sheet that is the TOP
 *   panel turned 180°.
 *   Open: a page is lifted over the staple and hangs ABOVE it, read through
 *   its back; what hangs below is the next leaf. Working through the fold, on
 *   a long-edge duplex back side BOTH panels are turned 180° (equivalently,
 *   short-edge duplex has both upright, top = the even page).
 *
 * So, in the output's own coordinates (bottom panel y 0..H, top panel H..2H):
 *   front: bottom = odd page upright,   top = its mate (N−2k) turned 180°
 *   back, long-edge flip:  bottom = even page turned, top = N−2k−1 turned
 *   back, short-edge flip: top = even page upright,   bottom = N−2k−1 upright
 *
 * The cover is its OWN sheet (heavier stock): 4 pages — front, inside front,
 * inside back, back — imposed exactly as one 4-page book, out as a separate
 * PDF. The interior is padded to a multiple of 4 with blanks at the end.
 *
 * Each source page's TRIM (TrimBox, else the page) is centred on its panel at
 * 1:1 (a book is never rescaled); its own bleed is kept on the outer edges and
 * clipped at the fold and at the sheet's bleed. The output page is the PRESS
 * SHEET (default 12 × 18 — a 10.25 × 17 flat with bleed does NOT fit 11 × 17)
 * with the flat centred on it, or the flat plus bleed when no sheet is set. */

import { drawCropMarks, type MarkStyle } from './impose.ts';

export interface DivinityCalendarOptions {
  /** 'fiery' (default): single pages, top bleed trimmed, the Fiery folds. 'flat': imposed leaves. */
  mode?: 'fiery' | 'flat';
  trimWIn?: number;      // panel width, the long edge (default 10.25)
  trimHIn?: number;      // panel height (default 8.5)
  bleedIn?: number;      // default 0.125
  /** Press sheet; null = the flat plus bleed. Default 12 × 18. */
  sheetWIn?: number | null;
  sheetHIn?: number | null;
  /** Duplex flip edge the press turns the sheet on (default long). */
  flip?: 'long' | 'short';
  /** 4-page cover (front, inside front, inside back, back); 2 pages = front + back; 1 = front only. */
  cover?: Uint8Array | null;
  addMarks?: boolean;
  foldTicks?: boolean;
  markLenIn?: number;
  markOffIn?: number;
  markWeightPt?: number;
}

export interface CalendarResult {
  interior: Uint8Array;
  cover: Uint8Array | null;
  pages: number;        // interior pages supplied
  padded: number;       // after padding to a multiple of 4
  sheets: number;       // interior leaves (each printed both sides)
  problems: string[];
}

const PT = 72;

/** Saddle-stitch order for N (multiple of 4) pages: per sheet, the
 *  [front bottom, front top, back even, back odd] 1-indexed pages. */
export function calendarSheetOrder(N: number): { frontBottom: number; frontTop: number; backEven: number; backOdd: number }[] {
  const out = [];
  for (let k = 0; k * 4 < N; k++) out.push({ frontBottom: 2 * k + 1, frontTop: N - 2 * k, backEven: 2 * k + 2, backOdd: N - 2 * k - 1 });
  return out;
}

export async function imposeDivinityCalendar(interior: Uint8Array, opts: DivinityCalendarOptions = {}): Promise<CalendarResult> {
  const problems: string[] = [];
  const PL = await import('pdf-lib');
  if (opts.mode !== 'flat') return fieryCalendar(PL, interior, opts, problems);
  const src = await PL.PDFDocument.load(interior, { ignoreEncryption: true });
  const n = src.getPageCount();
  const padded = Math.max(4, Math.ceil(n / 4) * 4);
  if (padded !== n) problems.push(`${n} interior page${n === 1 ? '' : 's'} padded to ${padded} with ${padded - n} blank${padded - n === 1 ? '' : 's'} at the end — a saddle-stitched book is a multiple of 4.`);
  const interiorOut = await buildBook(PL, src, padded, opts, problems, 'interior');
  let cover: Uint8Array | null = null;
  if (opts.cover?.length) {
    try {
      const cdoc = await PL.PDFDocument.load(opts.cover.slice(), { ignoreEncryption: true });
      const cn = cdoc.getPageCount();
      // 1 page: front only. 2 pages: front + back. 3+: front, inside front, inside back, back.
      let order: (number | null)[];
      if (cn >= 4) order = [1, 2, 3, 4];
      else if (cn === 3) order = [1, 2, 3, null];
      else if (cn === 2) order = [1, null, null, 2];
      else order = [1, null, null, null];
      if (cn > 4) problems.push(`The cover file has ${cn} pages; only the first 4 are used (front, inside front, inside back, back).`);
      cover = await buildBook(PL, cdoc, 4, opts, problems, 'cover', order);
    } catch { problems.push('The cover file could not be read.'); }
  }
  return { interior: interiorOut, cover, pages: n, padded, sheets: padded / 4, problems };
}

/* ── Fiery mode: single pages, the TOP (spine) bleed trimmed off each ─────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fieryCalendar(PL: any, interior: Uint8Array, opts: DivinityCalendarOptions, problems: string[]): Promise<CalendarResult> {
  const W = (opts.trimWIn ?? 10.25) * PT, H = (opts.trimHIn ?? 8.5) * PT, B = Math.max(0, opts.bleedIn ?? 0.125) * PT;
  const doc = await PL.PDFDocument.load(interior, { ignoreEncryption: true });
  const n = doc.getPageCount();
  const padded = Math.max(4, Math.ceil(n / 4) * 4);
  if (padded !== n) problems.push(`${n} interior page${n === 1 ? '' : 's'} — the booklet maker pads to ${padded} (${padded - n} blank${padded - n === 1 ? '' : 's'} at the end).`);
  trimTopBleed(doc, W, H, B, problems, 'Interior');
  doc.setTitle('Divinity Calendar — interior');
  const interiorOut = await doc.save();
  let cover: Uint8Array | null = null;
  if (opts.cover?.length) {
    try {
      const cdoc = await PL.PDFDocument.load(opts.cover.slice(), { ignoreEncryption: true });
      const cn = cdoc.getPageCount();
      if (cn > 4) { problems.push(`The cover file has ${cn} pages; only the first 4 are used (front, inside front, inside back, back).`); while (cdoc.getPageCount() > 4) cdoc.removePage(4); }
      trimTopBleed(cdoc, W, H, B, problems, 'Cover');
      // Pad IN PLACE to the 4-page cover booklet: front, inside front, inside back, back.
      const first = cdoc.getPage(0), size: [number, number] = [first.getWidth(), first.getHeight()];
      const rot = first.getRotation().angle;
      const blank = (at: number) => { const p = cdoc.insertPage(at, size); p.setRotation(PL.degrees(rot)); try { const t = first.getTrimBox(); p.setTrimBox(t.x, t.y, t.width, t.height); } catch { /* none */ } };
      if (cn === 1) { blank(1); blank(2); blank(3); }
      else if (cn === 2) { blank(1); blank(2); }           // page 2 of a 2-page cover is the BACK
      else if (cn === 3) blank(3);
      cdoc.setTitle('Divinity Calendar — cover');
      cover = await cdoc.save();
    } catch { problems.push('The cover file could not be read.'); }
  }
  return { interior: interiorOut, cover, pages: n, padded, sheets: padded / 4, problems };
}

/** Crop the top (spine) bleed off every page of `doc` in place, write the
 *  TrimBox, and report pages whose trim is not W × H. Honours /Rotate: the
 *  visual top edge is max-y at 0°, min-x at 90°, min-y at 180°, max-x at 270°. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function trimTopBleed(doc: any, W: number, H: number, B: number, problems: string[], what: string) {
  let sizeWarned = false, noBleedWarned = false;
  doc.getPages().forEach((pg: any, i: number) => {   // eslint-disable-line @typescript-eslint/no-explicit-any
    const mb = pg.getMediaBox();
    const rot = ((Math.round(pg.getRotation().angle / 90) * 90) % 360 + 360) % 360;
    // The page's own trim if it has one inside the media box, else infer it.
    let trim: { x: number; y: number; width: number; height: number } | null = null;
    try { const t = pg.getTrimBox(); if (t.width > 1 && t.height > 1 && (Math.abs(t.width - mb.width) > 0.5 || Math.abs(t.height - mb.height) > 0.5) && t.x >= mb.x - 0.5 && t.y >= mb.y - 0.5) trim = t; } catch { /* none */ }
    const vis = (w: number, h: number) => (rot === 90 || rot === 270 ? { w: h, h: w } : { w, h });   // as displayed
    let b: number;
    if (trim) b = Math.max(0, Math.min(trim.x - mb.x, trim.y - mb.y, mb.x + mb.width - trim.x - trim.width, mb.y + mb.height - trim.y - trim.height));
    else {
      const v = vis(mb.width, mb.height);
      b = v.w >= W + 2 * B - 1 && v.h >= H + 2 * B - 1 ? B : 0;    // a page that is just the trim has no bleed to cut
      trim = { x: mb.x + b, y: mb.y + b, width: mb.width - 2 * b, height: mb.height - 2 * b };
    }
    const tv = vis(trim.width, trim.height);
    if (!sizeWarned && (Math.abs(tv.w - W) > 2 || Math.abs(tv.h - H) > 2)) { sizeWarned = true; problems.push(`${what} page ${i + 1} trims ${(tv.w / PT).toFixed(2)} × ${(tv.h / PT).toFixed(2)}", not ${(W / PT).toFixed(2)} × ${(H / PT).toFixed(2)}" — it is passed through at its own size, never rescaled.`); }
    if (b <= 0.01) { if (!noBleedWarned) { noBleedWarned = true; problems.push(`${what} page ${i + 1} has no bleed; nothing trimmed off its top.`); } pg.setTrimBox(trim.x, trim.y, trim.width, trim.height); return; }
    // Which media-space edge is the TOP of the page as it is seen.
    let nx = mb.x, ny = mb.y, nw = mb.width, nh = mb.height;
    if (rot === 0) nh -= b; else if (rot === 90) { nx += b; nw -= b; } else if (rot === 180) { ny += b; nh -= b; } else nw -= b;
    pg.setMediaBox(nx, ny, nw, nh);
    pg.setCropBox(nx, ny, nw, nh);
    pg.setTrimBox(trim.x, trim.y, trim.width, trim.height);
  });
}

/* ── Flat mode: the leaves imposed here ──────────────────────────────────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function buildBook(PL: any, src: any, N: number, opts: DivinityCalendarOptions, problems: string[], what: string, order?: (number | null)[]): Promise<Uint8Array> {
  const { PDFDocument, rgb, degrees, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = PL;
  const W = (opts.trimWIn ?? 10.25) * PT, H = (opts.trimHIn ?? 8.5) * PT, B = Math.max(0, opts.bleedIn ?? 0.125) * PT;
  const flatW = W, flatH = 2 * H;
  // Default press sheet 12 × 18; null = the flat plus bleed.
  const sw = opts.sheetWIn === undefined ? 12 : opts.sheetWIn, sh = opts.sheetHIn === undefined ? 18 : opts.sheetHIn;
  const sheetW = sw ? sw * PT : flatW + 2 * B;
  const sheetH = sh ? sh * PT : flatH + 2 * B;
  if (sheetW < flatW - 0.5 || sheetH < flatH - 0.5) problems.push(`The ${what} flat (${(flatW / PT).toFixed(2)} × ${(flatH / PT).toFixed(2)}") does not fit the ${(sheetW / PT).toFixed(2)} × ${(sheetH / PT).toFixed(2)}" sheet.`);
  else if (sheetW < flatW + 2 * B - 0.5 || sheetH < flatH + 2 * B - 0.5) problems.push(`The ${what} bleed is clipped on the ${(sheetW / PT).toFixed(2)} × ${(sheetH / PT).toFixed(2)}" sheet.`);
  const ox = (sheetW - flatW) / 2, oy = (sheetH - flatH) / 2;   // flat's lower-left on the sheet
  const flip = opts.flip === 'short' ? 'short' : 'long';
  const out = await PDFDocument.create();
  const srcPages = src.getPages();
  const embeds = await out.embedPages(srcPages);
  // Trim rect of each source page (TrimBox inside the MediaBox, else the page).
  const trimOf = (i: number) => {
    const p = srcPages[i];
    const m = p.getMediaBox();
    try {
      const t = p.getTrimBox();
      if (t.width > 1 && t.height > 1 && t.x >= m.x - 0.5 && t.y >= m.y - 0.5) return { x: t.x - m.x, y: t.y - m.y, w: t.width, h: t.height, mw: m.width, mh: m.height };
    } catch { /* no trim box */ }
    return { x: 0, y: 0, w: m.width, h: m.height, mw: m.width, mh: m.height };
  };
  let sizeWarned = false;
  const pageAt = (k: number) => (order ? order[k - 1] ?? null : (k <= srcPages.length ? k : null));
  const markStyle: MarkStyle = { weight: opts.markWeightPt ?? 0.25, center: false };
  const off = (opts.markOffIn ?? 0.125) * PT, len = (opts.markLenIn ?? 0.43) * PT;

  /** Draw page `pg1` (1-indexed source page) on `panel` (0 = bottom, 1 = top) of `page`, turned or upright. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const place = (page: any, pg1: number | null, panel: 0 | 1, turned: boolean) => {
    if (pg1 == null) return;
    const i = pg1 - 1;
    if (i < 0 || i >= srcPages.length) return;
    const t = trimOf(i);
    if (!sizeWarned && (Math.abs(t.w - W) > 2 || Math.abs(t.h - H) > 2)) {
      sizeWarned = true;
      problems.push(`${what === 'cover' ? 'Cover' : 'Interior'} page ${pg1} trims ${(t.w / PT).toFixed(2)} × ${(t.h / PT).toFixed(2)}", not ${(W / PT).toFixed(2)} × ${(H / PT).toFixed(2)}" — it is placed 1:1, centred on its panel, never rescaled.`);
    }
    // Panel rect on the sheet.
    const px = ox, py = oy + panel * H;
    // Clip: the panel, plus bleed on its outer edges (never across the fold).
    const cx = px - B, cw = W + 2 * B;
    const cy = panel === 0 ? py - B : py, ch = H + B;
    page.pushOperators(pushGraphicsState(), rectangle(cx, cy, cw, ch), clip(), endPath());
    // Centre the trim on the panel; the whole embedded page (with its own bleed) is drawn.
    const tx = px + (W - t.w) / 2, ty = py + (H - t.h) / 2;   // where the trim's lower-left lands
    const mx = tx - t.x, my = ty - t.y;                         // the media box's lower-left
    if (!turned) page.drawPage(embeds[i], { x: mx, y: my, width: t.mw, height: t.mh });
    else page.drawPage(embeds[i], { x: mx + t.mw, y: my + t.mh, width: t.mw, height: t.mh, rotate: degrees(180) });
    page.pushOperators(popGraphicsState());
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const marks = (page: any) => {
    if (!opts.addMarks) return;
    drawCropMarks(page, rgb, ox, oy, flatW, flatH, off, len, markStyle);
    if (opts.foldTicks !== false) {
      const y = oy + H, k = rgb(0, 0, 0), t = opts.markWeightPt ?? 0.25;
      page.drawLine({ start: { x: ox - off - len, y }, end: { x: ox - off, y }, thickness: t, color: k, dashArray: [2, 2] });
      page.drawLine({ start: { x: ox + flatW + off, y }, end: { x: ox + flatW + off + len, y }, thickness: t, color: k, dashArray: [2, 2] });
    }
  };
  for (const s of calendarSheetOrder(N)) {
    const front = out.addPage([sheetW, sheetH]);
    place(front, pageAt(s.frontBottom), 0, false);
    place(front, pageAt(s.frontTop), 1, true);
    marks(front);
    const back = out.addPage([sheetW, sheetH]);
    if (flip === 'long') { place(back, pageAt(s.backEven), 0, true); place(back, pageAt(s.backOdd), 1, true); }
    else { place(back, pageAt(s.backEven), 1, false); place(back, pageAt(s.backOdd), 0, false); }
    marks(back);
    for (const pg of [front, back]) pg.setTrimBox(ox, oy, flatW, flatH);
  }
  out.setTitle(what === 'cover' ? 'Divinity Calendar — cover' : 'Divinity Calendar — interior');
  return out.save();
}
