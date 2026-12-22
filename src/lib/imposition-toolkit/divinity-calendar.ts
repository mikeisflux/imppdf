/* Divinity Calendar — a saddle-stitched WALL calendar: landscape pages,
 * 10.25" wide × 8.5" tall (the long edge horizontal), folded and stapled
 * along the TOP edge so the calendar hangs from the fold and opens upward.
 *
 * THE FILE (owner, 2026-12-22): ONE PDF, every page — the covers too — as a
 * single page SPUN 90° TO THE LEFT, so each lands as a sideways portrait
 * 8.5 × 10.25 with the calendar's top edge on the LEFT. That is how the shop
 * runs it: "just like the Fiery Booklet one" — the Fiery's booklet maker
 * makes an ordinary LEFT-bound saddle booklet of those portrait pages, and
 * the finished book is turned a quarter turn to hang. Check it: a recto
 * (odd) page's spine is its left edge = the calendar top, so it hangs
 * upright below the staples; a verso (even) page's spine is its right edge =
 * the calendar's BOTTOM, so when its leaf is lifted over the staples it hangs
 * upright above them. One uniform spin, no per-page turning — the alternation
 * a top-bound book needs falls out of the left binding.
 *
 * DEFAULT OUTPUT IS FIERY-STYLE: single pages in reading order, edited IN
 * PLACE like fieryBooklet (colour context kept), only the SPINE-side bleed
 * trimmed off each page — the displayed LEFT edge of odd pages, the RIGHT of
 * even — the other three edges keep their bleed, the TrimBox written, nothing
 * padded (the Fiery pads). A page that comes in upright landscape is spun
 * 90° left here (/Rotate) and reported. TWO PDFs: the cover (front, inside
 * front, inside back, back) is taken OFF THE FILE — its first 2 and last 2
 * pages by default (`coverFrom` 'file4'), or first + last ('file2', insides
 * blank), or a separate upload, or none — always written as 4 single pages so
 * it runs through the booklet maker as a one-sheet booklet; the rest is the
 * interior.
 *
 * `mode: 'flat'` instead imposes the leaves here, for a press that does not:
 * one leaf = a 10.25 × 17 flat, the fold across its middle, two 10.25 × 8.5
 * panels stacked, saddle-stitch order (sheet k: front = pages 2k+1 and N−2k,
 * back = 2k+2 and N−2k−1), every panel the way it HANGS: an odd page has its
 * top at the fold, an even page its bottom, so on the front BOTH panels are
 * upright (odd below, its even mate above); the back of a long-edge duplex
 * has BOTH turned 180° (even below, odd above); short-edge both upright,
 * even above. Spun pages are un-spun as they are drawn; each trim centred on
 * its panel at 1:1, never rescaled; press sheet default 12 × 18 (a 10.25 × 17
 * flat with bleed does NOT fit 11 × 17), crop marks + fold ticks. */

import { drawCropMarks, type MarkStyle } from './impose.ts';

export interface DivinityCalendarOptions {
  /** 'fiery' (default): single pages, spine bleed trimmed, the Fiery folds. 'flat': imposed leaves. */
  mode?: 'fiery' | 'flat';
  /** Where the cover comes from: this file's first 2 + last 2 pages (default), its first + last, a separate upload (`cover`), or none. */
  coverFrom?: 'file4' | 'file2' | 'upload' | 'none';
  trimWIn?: number;      // panel width, the long edge (default 10.25)
  trimHIn?: number;      // panel height (default 8.5)
  bleedIn?: number;      // default 0.125, used when a page has no TrimBox
  /** Press sheet (flat mode); null = the flat plus bleed. Default 12 × 18. */
  sheetWIn?: number | null;
  sheetHIn?: number | null;
  /** Duplex flip edge the press turns the sheet on (flat mode, default long). */
  flip?: 'long' | 'short';
  /** Separate cover upload (coverFrom 'upload'): 4 pages front, inside front, inside back, back; 2 = front + back; 1 = front. */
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
  pages: number;        // interior pages
  padded: number;       // what the booklet maker pads to (multiple of 4)
  sheets: number;       // interior sheets, each printed both sides
  coverPages: number[]; // 1-based pages of the source that became the cover (empty for an upload/none)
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

export async function imposeDivinityCalendar(file: Uint8Array, opts: DivinityCalendarOptions = {}): Promise<CalendarResult> {
  const problems: string[] = [];
  const PL = await import('pdf-lib');
  const { interiorDoc, interiorPages, coverDoc, coverPageList, coverPages } = await splitCover(PL, file, opts, problems);
  const n = interiorPages.length;
  const padded = Math.max(4, Math.ceil(n / 4) * 4);
  const W = (opts.trimWIn ?? 10.25) * PT, H = (opts.trimHIn ?? 8.5) * PT, B = Math.max(0, opts.bleedIn ?? 0.125) * PT;
  let interior: Uint8Array, cover: Uint8Array | null = null;
  if (opts.mode === 'flat') {
    if (padded !== n) problems.push(`${n} interior page${n === 1 ? '' : 's'} padded to ${padded} with ${padded - n} blank${padded - n === 1 ? '' : 's'} at the end — a saddle-stitched book is a multiple of 4.`);
    interior = await buildBook(PL, interiorPages, padded, opts, problems, 'interior');
    if (coverDoc) {
      const cn = coverPageList.length;
      const order = cn >= 4 ? [1, 2, 3, 4] : cn === 3 ? [1, 2, 3, null] : cn === 2 ? [1, null, null, 2] : [1, null, null, null];
      cover = await buildBook(PL, coverPageList, 4, opts, problems, 'cover', order);
    }
  } else {
    if (padded !== n) problems.push(`${n} interior page${n === 1 ? '' : 's'} — the booklet maker pads to ${padded} (${padded - n} blank${padded - n === 1 ? '' : 's'} at the end).`);
    fieryPages(PL, interiorPages, W, H, B, problems, 'Interior');
    interiorDoc.setTitle('Divinity Calendar — interior');
    interior = await interiorDoc.save();
    if (coverDoc) {
      const cn = coverPageList.length;
      fieryPages(PL, coverPageList, W, H, B, problems, 'Cover');
      // Pad IN PLACE to the 4-page cover booklet: front, inside front, inside back, back.
      const first = coverPageList[0], size: [number, number] = [first.getWidth(), first.getHeight()];
      const rot = first.getRotation().angle;
      const blank = (at: number) => { const p = coverDoc.insertPage(at, size); p.setRotation(PL.degrees(rot)); try { const t = first.getTrimBox(); p.setTrimBox(t.x, t.y, t.width, t.height); } catch { /* none */ } };
      if (cn === 1) { blank(1); blank(2); blank(3); }
      else if (cn === 2) { blank(1); blank(2); }           // page 2 of a 2-page cover is the BACK
      else if (cn === 3) blank(3);
      coverDoc.setTitle('Divinity Calendar — cover');
      cover = await coverDoc.save();
    }
  }
  return { interior, cover, pages: n, padded, sheets: padded / 4, coverPages, problems };
}

/** Load the file (twice when the cover comes off it) and separate the cover
 *  pages from the interior, both edited in place so nothing else changes.
 *  pdf-lib's getPages() cache is NOT refreshed by removePage, so the pages
 *  that remain are returned as explicit lists taken before the removals. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function splitCover(PL: any, file: Uint8Array, opts: DivinityCalendarOptions, problems: string[]) {
  const from = opts.coverFrom ?? 'file4';
  const interiorDoc = await PL.PDFDocument.load(file, { ignoreEncryption: true });
  const all = interiorDoc.getPages();
  const total: number = all.length;
  let coverIdx: number[] = [];   // 0-based, in cover order
  if (from === 'file4') { if (total >= 5) coverIdx = [0, 1, total - 2, total - 1]; else problems.push(`Only ${total} page${total === 1 ? '' : 's'} — not enough to take a 4-page cover off this file, so every page is interior.`); }
  else if (from === 'file2') { if (total >= 3) coverIdx = [0, total - 1]; else problems.push(`Only ${total} page${total === 1 ? '' : 's'} — not enough to take the front and back cover off this file, so every page is interior.`); }
  const isCover = new Set(coverIdx);
  for (const i of [...coverIdx].sort((a, b) => b - a)) interiorDoc.removePage(i);
  const interiorPages = all.filter((_: unknown, i: number) => !isCover.has(i));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let coverDoc: any = null, coverPageList: any[] = [];
  if (coverIdx.length) {
    coverDoc = await PL.PDFDocument.load(file.slice(), { ignoreEncryption: true });
    const call = coverDoc.getPages();
    for (let i = call.length - 1; i >= 0; i--) if (!isCover.has(i)) coverDoc.removePage(i);
    coverPageList = coverIdx.map((i) => call[i]);
  } else if (from === 'upload' && opts.cover?.length) {
    try {
      coverDoc = await PL.PDFDocument.load(opts.cover.slice(), { ignoreEncryption: true });
      const call = coverDoc.getPages();
      if (call.length > 4) { problems.push(`The cover file has ${call.length} pages; only the first 4 are used (front, inside front, inside back, back).`); for (let i = call.length - 1; i >= 4; i--) coverDoc.removePage(i); }
      coverPageList = call.slice(0, 4);
    } catch { coverDoc = null; problems.push('The cover file could not be read.'); }
  }
  return { interiorDoc, interiorPages, coverDoc, coverPageList, coverPages: coverIdx.map((i) => i + 1) };
}

/** Displayed rotation of a page, 0/90/180/270 (clockwise, per /Rotate). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rotOf(pg: any): number { return ((Math.round(pg.getRotation().angle / 90) * 90) % 360 + 360) % 360; }

/** The page's own trim (inside the media box) or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ownTrim(pg: any): { x: number; y: number; width: number; height: number } | null {
  const mb = pg.getMediaBox();
  try {
    const t = pg.getTrimBox();
    if (t.width > 1 && t.height > 1 && (Math.abs(t.width - mb.width) > 0.5 || Math.abs(t.height - mb.height) > 0.5) && t.x >= mb.x - 0.5 && t.y >= mb.y - 0.5 && t.x + t.width <= mb.x + mb.width + 0.5 && t.y + t.height <= mb.y + mb.height + 0.5) return t;
  } catch { /* none */ }
  return null;
}

/* ── Fiery mode: single pages, the spine bleed trimmed off each ──────────── */

/** In place: spin an upright page 90° left, cut the spine-side bleed (the
 *  displayed LEFT edge of odd pages, RIGHT of even — a left-bound booklet of
 *  pages spun left), write the TrimBox, report pages whose trim is not the
 *  calendar page. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fieryPages(PL: any, pages: any[], W: number, H: number, B: number, problems: string[], what: string) {
  let sizeWarned = false, noBleedWarned = false, spinWarned = false;
  pages.forEach((pg: any, i: number) => {   // eslint-disable-line @typescript-eslint/no-explicit-any
    const mb = pg.getMediaBox();
    let rot = rotOf(pg);
    const disp = (w: number, h: number) => (rot % 180 ? { w: h, h: w } : { w, h });
    const dv = disp(mb.width, mb.height);
    if (dv.w > dv.h + 1) {   // upright landscape: spin it 90° left so the calendar's top is on the left
      rot = (rot + 270) % 360; pg.setRotation(PL.degrees(rot));
      if (!spinWarned) { spinWarned = true; problems.push(`${what} page ${i + 1} came in upright; it is spun 90° left for the booklet maker (the file is expected sideways).`); }
    }
    let trim = ownTrim(pg);
    let b: number;
    if (trim) b = Math.max(0, Math.min(trim.x - mb.x, trim.y - mb.y, mb.x + mb.width - trim.x - trim.width, mb.y + mb.height - trim.y - trim.height));
    else {
      const v = disp(mb.width, mb.height);
      b = v.w >= H + 2 * B - 1 && v.h >= W + 2 * B - 1 ? B : 0;    // a page that is just the trim has no bleed to cut
      trim = { x: mb.x + b, y: mb.y + b, width: mb.width - 2 * b, height: mb.height - 2 * b };
    }
    const tv = disp(trim.width, trim.height);   // displayed trim: the page spun, H × W
    if (!sizeWarned && (Math.abs(tv.w - H) > 2 || Math.abs(tv.h - W) > 2)) { sizeWarned = true; problems.push(`${what} page ${i + 1} trims ${(tv.w / PT).toFixed(2)} × ${(tv.h / PT).toFixed(2)}" as it lies, not ${(H / PT).toFixed(2)} × ${(W / PT).toFixed(2)}" (${(W / PT).toFixed(2)} × ${(H / PT).toFixed(2)} spun) — passed through at its own size, never rescaled.`); }
    if (b <= 0.01) { if (!noBleedWarned) { noBleedWarned = true; problems.push(`${what} page ${i + 1} has no bleed; nothing trimmed off its spine edge.`); } pg.setTrimBox(trim.x, trim.y, trim.width, trim.height); return; }
    // Displayed edge to cut → media-space edge. A clockwise /Rotate of 90 puts
    // the media bottom on the left; 180 the right edge; 270 the top edge.
    const edge = i % 2 === 0 ? 'left' : 'right';
    const media = ({ 0: { left: 'minx', right: 'maxx' }, 90: { left: 'miny', right: 'maxy' }, 180: { left: 'maxx', right: 'minx' }, 270: { left: 'maxy', right: 'miny' } } as Record<number, Record<string, string>>)[rot]![edge]!;
    let nx = mb.x, ny = mb.y, nw = mb.width, nh = mb.height;
    if (media === 'minx') { nx += b; nw -= b; } else if (media === 'maxx') nw -= b; else if (media === 'miny') { ny += b; nh -= b; } else nh -= b;
    pg.setMediaBox(nx, ny, nw, nh);
    pg.setCropBox(nx, ny, nw, nh);
    pg.setTrimBox(trim.x, trim.y, trim.width, trim.height);
  });
}

/* ── Flat mode: the leaves imposed here ──────────────────────────────────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function buildBook(PL: any, srcPages: any[], N: number, opts: DivinityCalendarOptions, problems: string[], what: string, order?: (number | null)[]): Promise<Uint8Array> {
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
  const embeds = await out.embedPages(srcPages);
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
    const p = srcPages[i];
    const m = p.getMediaBox();
    const t0 = ownTrim(p) ?? { x: m.x, y: m.y, width: m.width, height: m.height };
    const tm = { x: t0.x - m.x, y: t0.y - m.y, w: t0.width, h: t0.height };   // trim within the media box
    // How the page is seen: /Rotate, plus 90° clockwise more if it is a spun (portrait) calendar page
    // — the embedded form is the media box, so the whole display turn is applied as it is drawn.
    const rot = rotOf(p);
    const dispPortrait = (rot % 180 ? m.width : m.height) > (rot % 180 ? m.height : m.width) + 1;
    const cw = (rot + (dispPortrait ? 90 : 0) + (turned ? 180 : 0)) % 360;   // clockwise turn of the media box
    const ccw = (360 - cw) % 360;                                                // pdf-lib rotates counter-clockwise
    // The drawn box and the trim within it, after a CCW turn of the media box about its corner.
    const bw = ccw % 180 ? m.height : m.width, bh = ccw % 180 ? m.width : m.height;
    const tr = ccw === 0 ? tm : ccw === 90 ? { x: m.height - tm.y - tm.h, y: tm.x, w: tm.h, h: tm.w }
      : ccw === 180 ? { x: m.width - tm.x - tm.w, y: m.height - tm.y - tm.h, w: tm.w, h: tm.h } : { x: tm.y, y: m.width - tm.x - tm.w, w: tm.h, h: tm.w };
    if (!sizeWarned && (Math.abs(tr.w - W) > 2 || Math.abs(tr.h - H) > 2)) {
      sizeWarned = true;
      problems.push(`${what === 'cover' ? 'Cover' : 'Interior'} page ${pg1} trims ${(tr.w / PT).toFixed(2)} × ${(tr.h / PT).toFixed(2)}", not ${(W / PT).toFixed(2)} × ${(H / PT).toFixed(2)}" — it is placed 1:1, centred on its panel, never rescaled.`);
    }
    const px = ox, py = oy + panel * H;
    // Clip: the panel, plus bleed on its outer edges (never across the fold).
    const cx = px - B, cwid = W + 2 * B;
    const cy = panel === 0 ? py - B : py, ch = H + B;
    page.pushOperators(pushGraphicsState(), rectangle(cx, cy, cwid, ch), clip(), endPath());
    // Centre the trim on the panel: the drawn box's lower-left, then the anchor pdf-lib rotates about.
    const bx = px + (W - tr.w) / 2 - tr.x, by = py + (H - tr.h) / 2 - tr.y;
    const anchor = ccw === 0 ? { x: bx, y: by } : ccw === 90 ? { x: bx + bw, y: by } : ccw === 180 ? { x: bx + bw, y: by + bh } : { x: bx, y: by + bh };
    page.drawPage(embeds[i], { x: anchor.x, y: anchor.y, width: m.width, height: m.height, rotate: degrees(ccw) });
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
    // Front: the odd page below with its top at the fold, its even mate above with its bottom at the fold — both upright.
    const front = out.addPage([sheetW, sheetH]);
    place(front, pageAt(s.frontBottom), 0, false);
    place(front, pageAt(s.frontTop), 1, false);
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
