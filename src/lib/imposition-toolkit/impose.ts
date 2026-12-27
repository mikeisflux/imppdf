// Browser-side PDF imposition engine — uses pdf-lib (dynamically imported so
// it doesn't bloat the initial bundle). Files never leave the browser.

const PT = 72; // PDF points per inch

export interface PdfPageInfo {
  count: number;
  widthPt: number;
  heightPt: number;
  widthIn: number;
  heightIn: number;
}

export async function getPdfInfo(bytes: Uint8Array): Promise<PdfPageInfo> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  if (!pages.length) throw new Error('PDF has no pages');
  const { width, height } = pages[0]!.getSize();
  return {
    count: pages.length,
    widthPt: Math.round(width * 100) / 100,
    heightPt: Math.round(height * 100) / 100,
    widthIn: Math.round((width / PT) * 1000) / 1000,
    heightIn: Math.round((height / PT) * 1000) / 1000,
  };
}

// Shared printer's-mark style. `center` adds midpoint ticks on each edge;
// `weight` sets the stroke; `color` overrides black (e.g. a registration hue).
export interface MarkStyle {
  weight?: number;
  center?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  color?: any;
  dash?: number[];
  knockout?: boolean;   // paint a white underlay so marks stay visible on dark art
  // Suppress marks on a vertical edge — used for the spine/fold of a booklet,
  // which is folded, not trimmed, so it carries no crop marks.
  skipLeft?: boolean;
  skipRight?: boolean;
  // Max outward distance (points) a mark may reach from the trim edge on each
  // side, measured from the trim box. Used to keep marks inside the gutter/margin
  // so ganged cards' crop marks never cross into a neighbor's artwork. Omit for
  // no clamp (full length).
  reach?: { l?: number; r?: number; t?: number; b?: number };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function drawCropMarks(page: any, rgb: any, tx: number, ty: number, tw: number, th: number, off: number, len: number, style?: MarkStyle) {
  const c = style?.color ?? rgb(0, 0, 0);
  const thickness = style?.weight ?? 0.5;
  const dashArray = style?.dash;
  const L = !style?.skipLeft, R = !style?.skipRight;   // draw left / right edge marks?
  // Clamp each side's mark length to the room available before the neighbor.
  const rc = style?.reach;
  const eff = (side: 'l' | 'r' | 't' | 'b') => {
    const r = rc?.[side];
    return r === undefined ? len : Math.max(0, Math.min(len, r - off));
  };
  const lL = eff('l'), lR = eff('r'), lT = eff('t'), lB = eff('b');
  const segs: [number, number, number, number][] = [];
  if (L) {
    if (lL > 0) segs.push([tx-off-lL,ty, tx-off,ty], [tx-off-lL,ty+th, tx-off,ty+th]);   // left horizontals
    if (lB > 0) segs.push([tx,ty-off-lB, tx,ty-off]);                                    // bottom-left vertical
    if (lT > 0) segs.push([tx,ty+th+off, tx,ty+th+off+lT]);                              // top-left vertical
  }
  if (R) {
    if (lR > 0) segs.push([tx+tw+off,ty, tx+tw+off+lR,ty], [tx+tw+off,ty+th, tx+tw+off+lR,ty+th]);   // right horizontals
    if (lB > 0) segs.push([tx+tw,ty-off-lB, tx+tw,ty-off]);                              // bottom-right vertical
    if (lT > 0) segs.push([tx+tw,ty+th+off, tx+tw,ty+th+off+lT]);                        // top-right vertical
  }
  if (style?.center) {
    const cx = tx + tw/2, cy = ty + th/2;
    if (lB > 0) segs.push([cx,ty-off-lB,   cx,ty-off]);          // bottom-center
    if (lT > 0) segs.push([cx,ty+th+off,    cx,ty+th+off+lT]);   // top-center
    if (L && lL > 0) segs.push([tx-off-lL,cy, tx-off,cy]);       // left-center
    if (R && lR > 0) segs.push([tx+tw+off,cy, tx+tw+off+lR,cy]); // right-center
  }
  if (style?.knockout) for (const [x1,y1,x2,y2] of segs)
    page.drawLine({ start:{x:x1,y:y1}, end:{x:x2,y:y2}, thickness: thickness+1.4, color: rgb(1,1,1) });
  for (const [x1,y1,x2,y2] of segs)
    page.drawLine({ start:{x:x1,y:y1}, end:{x:x2,y:y2}, thickness, color:c, ...(dashArray ? { dashArray } : {}) });
}

// Carry the document-level color context from a SOURCE pdf onto a REBUILT
// output pdf. Imposition that composes pages into a fresh document (embedPages)
// keeps each object's own ICC (so screen color is right) but drops the
// document-level markers a RIP/Fiery uses to convert RGB→CMYK — the OutputIntent
// (with its embedded profile) and the XMP metadata — making prints come out
// dark. This copies those across, deep-copying any referenced streams. Whatever
// profile the source embeds (e.g. Affinity's default sRGB IEC61966-2.1) is
// preserved. Best-effort: it must never break an export.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function carryColorContext(srcDoc: any, outDoc: any): Promise<void> {
  try {
    const { PDFName, PDFRef, PDFDict, PDFArray, PDFRawStream } = await import('pdf-lib');
    const scx = srcDoc.context, ocx = outDoc.context;
    const cache = new Map<unknown, unknown>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dupResolved = (v: any): any => {
      if (v instanceof PDFRawStream) {
        const d = ocx.obj({});
        for (const [k, val] of v.dict.entries()) d.set(k, dup(val));
        return ocx.register(PDFRawStream.of(d, v.contents));
      }
      if (v instanceof PDFDict) {
        const d = ocx.obj({});
        for (const [k, val] of v.entries()) d.set(k, dup(val));
        return d;
      }
      if (v instanceof PDFArray) {
        const a = ocx.obj([]);
        for (const el of v.asArray()) a.push(dup(el));
        return a;
      }
      return v; // primitives (names/numbers/strings/bools/null) are context-free
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dup = (v: any): any => {
      if (v instanceof PDFRef) {
        if (cache.has(v)) return cache.get(v);
        const copy = dupResolved(scx.lookup(v));
        cache.set(v, copy);
        return copy;
      }
      return dupResolved(v);
    };
    for (const key of ['Metadata', 'OutputIntents']) {
      const ref = srcDoc.catalog.get(PDFName.of(key));
      const resolved = ref ? scx.lookup(ref) : null;
      if (resolved) outDoc.catalog.set(PDFName.of(key), dup(ref));
    }
  } catch { /* never break an export over color metadata */ }
}

// ── Booklet / Saddle Stitch (2-up) ─────────────────────────────────────────

export interface BookletOptions {
  rtl: boolean;
  marginIn: number;
  gutterIn: number;
  creepIn: number;
  addMarks: boolean;
  markLenIn: number;
  markOffIn: number;
  centerMarks?: boolean;
  markWeightPt?: number;
  // 0/undefined = a single saddle-stitch. Otherwise fold into signatures of this
  // many SHEETS (×4 pages); each signature is imposed on its own and concatenated
  // — how perfect-bound and thick books are actually gathered.
  signatureSheets?: number;
  // ── Press-sheet controls (all optional; legacy behavior when omitted) ──
  sheetWIn?: number;        // explicit output sheet width; spread is derived from
  sheetHIn?: number;        //   the source pages when not given
  autoscale?: boolean;      // scale pages to fill the sheet cells (default true when sheet set)
  preserveAspect?: boolean; // keep the page aspect ratio while autoscaling (default true)
  marginTopIn?: number;     // top/bottom margin override (defaults to marginIn)
  fillLastSaddle?: boolean; // pad a short final signature with blanks (default true);
                            //   false shrinks the last signature to the fewest sheets
  creepOutward?: boolean;   // true (default) shifts inner-sheet content outward;
                            //   false compensates inward instead
  centerOutput?: boolean;   // center the 2-up block on the sheet instead of margin-anchoring
  fourColorBlack?: boolean; // draw marks in 100% C+M+Y+K (registration black)
  knockout?: boolean;       // white underlay beneath marks
  bleedIn?: number;         // fixed bleed: trim marks sit this far inside each page edge
  bleedFromDoc?: boolean;   // read the bleed inset from the source TrimBox instead
  rotatePages?: boolean;    // rotate output 90° (portrait orientation for office printers)
  // Industry-standard saddle stitch: butt the two page trims at the spine fold
  // and clip the inner (spine-side) bleed so it isn't carried into the fold.
  // Default on when a bleed is known; set false to keep the inner bleed.
  keepSpineBleed?: boolean;
  // Size the output sheet to the two-page spread (no paper margin) so the art
  // bleeds to all four sheet edges — for digital/Fiery output. Overrides the
  // sheet size and margins.
  fitSheetToSpread?: boolean;
}

export async function imposeBooklet(bytes: Uint8Array, opts: BookletOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, cmyk, degrees, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const N = srcPages.length;
  const { width: pw, height: ph } = srcPages[0]!.getSize();
  let mx = opts.marginIn*PT, my = (opts.marginTopIn ?? opts.marginIn)*PT;
  let gPt = opts.gutterIn*PT;
  const offPt = opts.markOffIn*PT, lenPt = opts.markLenIn*PT;

  // Bleed inset from the source (needed before sizing so fit-to-spread can use it).
  let bleedSrcPt = (opts.bleedIn ?? 0)*PT;
  if (opts.bleedFromDoc) {
    try {
      const tb = srcPages[0]!.getTrimBox(), mb = srcPages[0]!.getMediaBox();
      bleedSrcPt = Math.max(0, tb.x - mb.x);
    } catch { bleedSrcPt = 0; }
  }
  const willDropSpine = opts.keepSpineBleed !== true && bleedSrcPt > 0.01;

  // Placed page size: with an explicit sheet the pages scale into the two cells;
  // otherwise the spread wraps the source pages 1:1 (legacy behavior).
  let dw = pw, dh = ph, spreadW: number, spreadH: number;
  if (opts.fitSheetToSpread) {
    // Bleed to the sheet edge, no paper margin: the output sheet IS the two-page
    // spread. Pages sit at 1:1; when the spine bleed is dropped the sheet is 2×
    // the page minus the two inner bleeds so trims butt at the fold with the
    // outer/top/bottom bleed running off the sheet edges.
    dw = pw; dh = ph; mx = 0; my = 0; gPt = 0;
    spreadW = 2*pw - (willDropSpine ? 2*bleedSrcPt : 0);
    spreadH = ph;
  } else if (opts.sheetWIn && opts.sheetHIn) {
    spreadW = opts.sheetWIn*PT; spreadH = opts.sheetHIn*PT;
    const cellW = Math.max(1, (spreadW - mx*2 - gPt)/2), cellH = Math.max(1, spreadH - my*2);
    if (opts.autoscale !== false) {
      if (opts.preserveAspect !== false) { const s = Math.min(cellW/pw, cellH/ph); dw = pw*s; dh = ph*s; }
      else { dw = cellW; dh = cellH; }
    }
  } else { spreadW = mx*2 + pw*2 + gPt; spreadH = my*2 + ph; }
  const blockW = dw*2 + gPt;
  const centered = opts.centerOutput || opts.fitSheetToSpread;
  const x0 = centered ? (spreadW - blockW)/2 : mx;
  const yB = centered ? (spreadH - dh)/2 : spreadH - my - dh;
  const bPt = bleedSrcPt * (dw/pw);

  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const markStyle: MarkStyle = {
    center: !!opts.centerMarks, weight: opts.markWeightPt, knockout: opts.knockout,
    color: opts.fourColorBlack ? cmyk(1,1,1,1) : cmyk(0,0,0,1),
  };
  function emb(n: number) { return (n>=1&&n<=N)?embeds[n-1]!:null; }   // n = GLOBAL 1-indexed

  const sigPagesBase = opts.signatureSheets && opts.signatureSheets>0
    ? opts.signatureSheets*4
    : Math.ceil(Math.max(1,N)/4)*4;
  const creepDir = opts.creepOutward === false ? -1 : 1;

  let start = 1;
  while (start <= Math.max(1,N)) {
    const remaining = Math.max(1,N) - (start-1);
    const sigPages = (opts.signatureSheets && opts.signatureSheets>0 && opts.fillLastSaddle === false && remaining < sigPagesBase)
      ? Math.max(4, Math.ceil(remaining/4)*4)
      : sigPagesBase;
    const numSheets = sigPages/4;
    for (let s=0; s<numSheets; s++) {
      const creepPt = numSheets>1 ? (s/(numSheets-1))*opts.creepIn*PT*creepDir : 0;
      const xL = x0-creepPt, xR = x0+dw+gPt+creepPt;
      // local page numbers within this signature (1..sigPages)
      let aL:number,aR:number,bL:number,bR:number;
      if (!opts.rtl) { aL=sigPages-s*2; aR=s*2+1; bL=s*2+2; bR=sigPages-s*2-1; }
      else           { aL=s*2+1; aR=sigPages-s*2; bL=sigPages-s*2-1; bR=s*2+2; }
      const g=(loc:number)=>start-1+loc;   // local → global page number
      // Drop the spine bleed: butt the two page trims at the fold and clip each
      // page's inner (spine-side) bleed so it isn't carried across the fold.
      const dropSpine = opts.keepSpineBleed !== true && bPt > 0.01;
      const foldX = x0 + dw + gPt/2;                 // fixed fold (sheet center when centered)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const drawClipped = (pg:any, e:any, px:number, clipX:number, clipW:number) => {
        pg.pushOperators(pushGraphicsState(), rectangle(clipX, yB, clipW, dh), clip(), endPath());
        pg.drawPage(e, {x:px, y:yB, width:dw, height:dh});
        pg.pushOperators(popGraphicsState());
      };
      for (const [left,right] of [[aL,aR],[bL,bR]] as [number,number][]) {
        const pg = outDoc.addPage([spreadW,spreadH]);
        const eL=emb(g(left)), eR=emb(g(right));
        if (dropSpine) {
          const trimRightL = foldX - creepPt;        // left page trim-right (creep shifts outward)
          const trimLeftR  = foldX + creepPt;        // right page trim-left
          const xLd = trimRightL - dw + bPt;         // left media-left
          const xRd = trimLeftR - bPt;               // right media-left
          // Clip BOTH pages at the fold itself (not at their creep-shifted trim)
          // so they always meet with no gap — otherwise creep leaves a hairline
          // of white sheet at the spine on the inner sheets.
          if (eL) drawClipped(pg, eL, xLd, xLd, foldX - xLd);        // keep left+trim, clip at fold
          if (eR) drawClipped(pg, eR, xRd, foldX, (xRd+dw) - foldX); // keep trim+right, clip at fold
          if (opts.addMarks) {
            drawCropMarks(pg,rgb,xLd+bPt,yB+bPt,dw-2*bPt,dh-2*bPt,offPt,lenPt,{...markStyle, skipRight:true});
            drawCropMarks(pg,rgb,xRd+bPt,yB+bPt,dw-2*bPt,dh-2*bPt,offPt,lenPt,{...markStyle, skipLeft:true});
          }
        } else {
          if (eL) pg.drawPage(eL, {x:xL,y:yB,width:dw,height:dh});
          if (eR) pg.drawPage(eR, {x:xR,y:yB,width:dw,height:dh});
          if (opts.addMarks) {
            drawCropMarks(pg,rgb,xL+bPt,yB+bPt,dw-2*bPt,dh-2*bPt,offPt,lenPt,markStyle);
            drawCropMarks(pg,rgb,xR+bPt,yB+bPt,dw-2*bPt,dh-2*bPt,offPt,lenPt,markStyle);
          }
        }
      }
    }
    start += sigPages;
  }
  if (opts.rotatePages) for (const p of outDoc.getPages()) p.setRotation(degrees(90));
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Fiery Booklet (single-page output, spine bleed trimmed per page) ─────────
// For workflows where the RIP/DFE (e.g. an EFI Fiery) does the booklet
// imposition itself: keep the pages as SINGLE pages in reader order, but trim
// the bleed off the edge of each page that will sit at the spine when the RIP
// folds it. In a saddle-stitch booklet the odd pages are right-hand (recto →
// spine on the LEFT) and the even pages are left-hand (verso → spine on the
// RIGHT); RTL binding flips that. The other three edges keep full bleed.

export interface FieryBookletOptions {
  bleedIn?: number;        // fixed spine bleed to trim; used when bleedFromDoc is off
  bleedFromDoc?: boolean;  // read the bleed inset from the source TrimBox instead
  rtl?: boolean;           // right-to-left binding (e.g. manga)
  coverIsPage1?: boolean;  // true (default): page 1 is a recto (spine left for LTR)
  setTrimBox?: boolean;    // write a TrimBox on each output page (default true)
}

export async function fieryBooklet(bytes: Uint8Array, opts: FieryBookletOptions): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  // Edit the ORIGINAL document in place — do NOT rebuild into a fresh PDF.
  // Rebuilding (embedPages) discards the document-level color context Affinity
  // writes — the embedded ICC profile (sRGB IEC61966-2.1 by default), the
  // OutputIntent and XMP metadata — which a RIP/Fiery uses to convert RGB→CMYK.
  // Losing it makes the Fiery fall back to a darker default. Cropping the page
  // box keeps every object, profile and marker exactly as exported.
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const rtl = !!opts.rtl;
  const firstRecto = opts.coverIsPage1 !== false;

  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i]!;
    const mb = pg.getMediaBox();                    // { x, y, width, height }
    let bPt = (opts.bleedIn ?? 0) * PT;
    if (opts.bleedFromDoc) {
      try { const tb = pg.getTrimBox(); bPt = Math.max(0, tb.x - mb.x); } catch { bPt = 0; }
    }
    if (bPt <= 0.01) continue;

    // Recto (right-hand) pages are 1,3,5… when page 1 is a recto. Recto → spine
    // on the LEFT for LTR binding; verso → spine on the RIGHT. RTL flips it.
    const recto = firstRecto ? (i % 2 === 0) : (i % 2 === 1);
    const spineLeft = recto ? !rtl : rtl;

    // Crop the spine-side bleed off the page box. Content outside the media box
    // isn't printed, so the bleed is removed while everything else is untouched.
    const nx = spineLeft ? mb.x + bPt : mb.x;
    const nw = mb.width - bPt;
    pg.setMediaBox(nx, mb.y, nw, mb.height);
    pg.setCropBox(nx, mb.y, nw, mb.height);
    if (opts.setTrimBox !== false) {
      pg.setTrimBox(mb.x + bPt, mb.y + bPt, mb.width - 2 * bPt, mb.height - 2 * bPt);
    }
  }
  return doc.save();
}

// ── Serial / limited-edition number stamp ───────────────────────────────────
// Draws one line of text (e.g. "1/200") on a single page, anchored to the
// bottom-right of that page's visible box. Edits the page IN PLACE (appends to
// its content stream) so the document-level color context — embedded ICC,
// OutputIntent, XMP — is preserved exactly, same as fieryBooklet. Used by the
// Fiery Serial Booklet tool to number each copy of a limited run on page 1.

export interface SerialNumberOptions {
  text: string;
  page?: number;           // 1-based page to stamp (default 1)
  insetRightIn?: number;   // distance of the text's right edge from the page right (default 0.75")
  insetBottomIn?: number;  // baseline distance from the page bottom (default 0.75")
  fontSizePt?: number;     // default 12
  bold?: boolean;          // Helvetica-Bold when true (default true)
  colorR?: number; colorG?: number; colorB?: number;   // 0..1, default black
}

export async function stampSerialNumber(bytes: Uint8Array, opts: SerialNumberOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const idx = Math.min(pages.length, Math.max(1, Math.round(opts.page ?? 1))) - 1;
  const pg = pages[idx];
  if (!pg) return doc.save();
  // Use the visible page box (CropBox, falling back to MediaBox) so the number
  // sits inside the trimmed book, not out in any leftover bleed.
  let box: { x: number; y: number; width: number; height: number };
  try { box = pg.getCropBox(); } catch { const s = pg.getSize(); box = { x: 0, y: 0, width: s.width, height: s.height }; }
  const size = opts.fontSizePt ?? 12;
  const font = await doc.embedFont(opts.bold === false ? StandardFonts.Helvetica : StandardFonts.HelveticaBold);
  const w = font.widthOfTextAtSize(opts.text, size);
  const insetR = (opts.insetRightIn ?? 0.75) * PT, insetB = (opts.insetBottomIn ?? 0.75) * PT;
  const x = box.x + box.width - insetR - w;
  const y = box.y + insetB;
  pg.drawText(opts.text, { x, y, size, font, color: rgb(opts.colorR ?? 0, opts.colorG ?? 0, opts.colorB ?? 0) });
  return doc.save();
}

// Format a serial label, e.g. serialLabel('{n}/{total}', 3, 200) → "3/200".
export function serialLabel(template: string, n: number, total: number): string {
  return (template || '{n}/{total}').replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
}

// ── N-Up Book (multi-up signature imposition) ───────────────────────────────
// Folds multiple pages onto each side of a large press sheet so that, after
// folding + trimming, pages read sequentially. 2-up (folio) is exactly the
// saddle/perfect booklet above. 4-up (quarto) folds an 8-page signature onto a
// 2×2 grid per side, with the top row rotated 180° — the standard quarto scheme.

export interface NUpBookOptions {
  nUp: number;                 // 2 = folio, 4 = quarto (8+ falls back to folio saddle/perfect)
  sheetWIn: number; sheetHIn: number;
  marginIn: number; gutterIn: number;
  creepIn: number; rtl: boolean;
  signatureSheets: number;     // 0 = single saddle; N = perfect-bind signatures
  addMarks: boolean; markLenIn: number; markOffIn: number;
  centerMarks?: boolean; markWeightPt?: number;
}

export async function imposeNUpBook(bytes: Uint8Array, opts: NUpBookOptions): Promise<Uint8Array> {
  // Folio (2-up) is the saddle/perfect booklet already implemented + verified.
  if (opts.nUp <= 2) {
    return imposeBooklet(bytes, {
      rtl: opts.rtl, marginIn: opts.marginIn, gutterIn: opts.gutterIn, creepIn: opts.creepIn,
      addMarks: opts.addMarks, markLenIn: opts.markLenIn, markOffIn: opts.markOffIn,
      centerMarks: opts.centerMarks, markWeightPt: opts.markWeightPt, signatureSheets: opts.signatureSheets,
    });
  }
  // Quarto (4-up): 8-page signatures, 2×2 per side, top row rotated 180°.
  const { PDFDocument, rgb, degrees } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const N = srcPages.length;
  const shW = opts.sheetWIn*PT, shH = opts.sheetHIn*PT, m = opts.marginIn*PT, g = opts.gutterIn*PT;
  const cols = 2, rows = 2;
  const cellW = (shW-2*m-g)/cols, cellH = (shH-2*m-g)/rows;
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  const off = opts.markOffIn*PT, len = opts.markLenIn*PT;
  const sigPages = 8;
  const numSigs = Math.ceil(Math.max(1,N)/sigPages);
  // [page-in-signature (1..8), row (0=top), col (0=left), rotation]
  const FRONT: [number,number,number,number][] = [[5,0,0,180],[4,0,1,180],[8,1,0,0],[1,1,1,0]];
  const BACK:  [number,number,number,number][] = [[3,0,0,180],[6,0,1,180],[2,1,0,0],[7,1,1,0]];
  const colX = (c: number) => m + (opts.rtl ? cols-1-c : c) * (cellW+g);
  for (let sig=0; sig<numSigs; sig++) {
    for (const table of [FRONT, BACK]) {
      const page = outDoc.addPage([shW,shH]);
      for (const [p,r,c,rot] of table) {
        const gp = sig*sigPages + p;                 // 1-indexed global page
        const x = colX(c), yTop = shH - m - r*(cellH+g), yBot = yTop - cellH;
        const emb = (gp>=1 && gp<=N) ? embeds[gp-1] : null;
        if (emb) {
          if (rot === 180) page.drawPage(emb, { x: x+cellW, y: yTop, width: cellW, height: cellH, rotate: degrees(180) });
          else page.drawPage(emb, { x, y: yBot, width: cellW, height: cellH });
        }
        if (opts.addMarks) drawCropMarks(page, rgb, x, yBot, cellW, cellH, off, len, markStyle);
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Calendar (front/back pairing + rotate back cover) ───────────────────────
// Pairs source pages for wall/desk calendars. Full-sheet: one page per printed
// side, backs rotated 180° so a top-bound calendar reads right when flipped.
// Half-sheet: two source pages share a side (image on top, grid on the bottom),
// folded in the middle.

export interface CalendarOptions {
  halfSheet: boolean;
  rotateBack: boolean;
  addMarks: boolean; markLenIn: number; markOffIn: number; centerMarks?: boolean; markWeightPt?: number;
}

export async function imposeCalendar(bytes: Uint8Array, opts: CalendarOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, degrees } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = srcDoc.getPages();
  const N = pages.length;
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(pages);
  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  const off = opts.markOffIn * PT, len = opts.markLenIn * PT;
  if (!opts.halfSheet) {
    for (let i = 0; i < N; i++) {
      const { width: w, height: h } = pages[i]!.getSize();
      const pg = outDoc.addPage([w, h]);
      const isBack = i % 2 === 1;
      if (opts.rotateBack && isBack) pg.drawPage(embeds[i]!, { x: w, y: h, width: w, height: h, rotate: degrees(180) });
      else pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h });
      if (opts.addMarks) drawCropMarks(pg, rgb, 0, 0, w, h, off, len, markStyle);
    }
  } else {
    const { width: w, height: h } = pages[0]!.getSize();
    for (let k = 0; k * 2 < Math.max(1, N); k++) {
      const top = k * 2, bot = k * 2 + 1;
      const pg = outDoc.addPage([w, 2 * h]);
      if (top < N) pg.drawPage(embeds[top]!, { x: 0, y: h, width: w, height: h });          // upper half
      if (bot < N) {
        if (opts.rotateBack) pg.drawPage(embeds[bot]!, { x: w, y: h, width: w, height: h, rotate: degrees(180) }); // lower half, inverted for fold
        else pg.drawPage(embeds[bot]!, { x: 0, y: 0, width: w, height: h });
      }
      if (opts.addMarks) { drawCropMarks(pg, rgb, 0, h, w, h, off, len, markStyle); drawCropMarks(pg, rgb, 0, 0, w, h, off, len, markStyle); }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

import { markClearanceIn } from './fit/sheet-grid.ts';
// Must be imported before anything touches pdfjs — see the file for what
// breaks without it and why only a browser shows it.
import '../polyfills.ts';

// ── N-Up Grid / Step & Repeat ───────────────────────────────────────────────

export interface NUpOptions {
  /** The cell IS the product size (a card tool with a typed card size): a
   *  doc-bleed page whose TrimBox is not that size is scaled so its TRIM lands
   *  on the cell (per `fit`), bleed scaling with it — instead of the book rule
   *  of placing it 1:1. Off, the page is placed at its own size. */
  fitTrimToCell?: boolean;
  cols: number;
  rows: number;
  sheetWIn: number;
  sheetHIn: number;
  marginIn: number;
  gutterIn: number;
  repeatFirst: boolean;
  addMarks: boolean;
  markLenIn: number;
  markOffIn: number;
  // Optional: place each item at a fixed physical size (cards/labels). When set,
  // cols/rows are honored (clamped to what fits) and the grid is centered.
  cellWIn?: number;
  cellHIn?: number;
  // Auto-orient the cell to the artwork: if the source page is landscape but the
  // cell is portrait (or vice-versa), swap the cell's width/height so the art
  // isn't cropped to the wrong orientation. Default on for fixed-size cells.
  autoOrient?: boolean;
  /** Pieces butt together and share one cut — see SheetSpec.buttCut in ./fit. */
  buttCut?: boolean;
  /* Turn every ITEM 90° on the sheet. autoOrient swaps the CELL to match the
     art; this turns the ART instead, which is the only way to take a layout
     that fits more by rotating — CLAUDE.md: "If rotating an item 90° lets more
     fit, rotate it." Without it a 3.5 x 2" card can only ever go 10-up on
     Letter, when turned it goes 12-up. */
  rotateItems?: boolean;
  // Optional vertical gutter (defaults to gutterIn). Lets labels use a
  // horizontal gutter with zero vertical gap (e.g. Avery 5160).
  gutterYIn?: number;
  // Cut-and-stack ordering: pages are laid out so that cutting the sheets into
  // piles by cell position and stacking them yields sequential order.
  cutStack?: boolean;
  // Center marks at each edge midpoint + configurable mark weight/color.
  centerMarks?: boolean;
  markWeightPt?: number;
  // Bleed-aware marks: art fills the whole cell, but crop marks are drawn at the
  // trim, i.e. inset by this many inches on every side. 0 = marks at cell edge.
  bleedIn?: number;
  /* CROP each page to its own TrimBox before placing it, so the TRIM lands in
     the cell at 1:1 and the bleed is cut away.

     Without this a page exported at trim + bleed (a 6.625 x 10.25 comic page
     saved as 6.875 x 10.5) is treated as artwork in its entirety and CONTAINED
     into a trim-sized cell — which scales the whole thing to 96.4% and prints a
     book with every page 3.6% small. The bleed is not removed; the art is
     shrunk to make room for it. That is what this exists to stop.

     Falls back to the full page when a source carries no TrimBox, so a file
     without one is placed exactly as before rather than guessed at. */
  bleedFromDoc?: boolean;
  // Double-sided (duplex): source pages are interpreted as front,back,front,back…
  // Fronts land on odd output sheets; backs on even sheets with the column order
  // mirrored so a long-edge duplex flip lines the back up behind its front.
  duplex?: boolean;
  duplexFlip?: 'long' | 'short';
  // S-pattern (snake) fill: odd rows read right-to-left, so cutting horizontal
  // strips and stacking keeps order. Default (false) = Z-pattern (all rows L→R).
  snake?: boolean;
  // Right-to-left column order (RTL scripts / reversed strip stacking).
  rtl?: boolean;
  // How each source page fits its cell. 'cover' (default) preserves aspect,
  // scales to fill and crops overflow; 'contain' letterboxes; 'stretch' distorts.
  fit?: 'cover' | 'contain' | 'stretch';
  // Optional user adjustment from the crop/approve dialog: zoom multiplier and
  // 0..1 anchor (0.5,0.5 = centered) controlling which part shows after cropping.
  imageZoom?: number;
  imageOffsetX?: number;
  imageOffsetY?: number;
  // Per-source-page overrides of the above, keyed by 0-based source page index.
  // Set from the crop dialog's per-image flow; each falls back to the globals.
  perImage?: Record<number, { fit?: 'cover' | 'contain' | 'stretch'; imageZoom?: number; imageOffsetX?: number; imageOffsetY?: number }>;
}

// Orient a fixed cell to the artwork: swap width/height when the source and cell
// disagree on landscape/portrait. Returns the (possibly swapped) [w, h] inches.
export function orientCell(cellWIn: number, cellHIn: number, srcLandscape: boolean): [number, number] {
  const cellLandscape = cellWIn > cellHIn;
  return srcLandscape === cellLandscape ? [cellWIn, cellHIn] : [cellHIn, cellWIn];
}

// Compute the effective grid for an N-Up layout (shared by engine + preview).
export interface NUpGrid { cols: number; rows: number; cellWPt: number; cellHPt: number; leftGapPt: number; topGapPt: number; gxPt: number; gyPt: number; }
export function computeNUpGrid(opts: NUpOptions): NUpGrid {
  const shW=opts.sheetWIn*PT, shH=opts.sheetHIn*PT, mPt=opts.marginIn*PT;
  const gxPt=opts.gutterIn*PT, gyPt=(opts.gutterYIn ?? opts.gutterIn)*PT;
  const fixed = !!(opts.cellWIn && opts.cellHIn);
  if (fixed) {
    const cellW=opts.cellWIn!*PT, cellH=opts.cellHIn!*PT;
    // ALWAYS reserve room for the cut marks and bleed before deciding how many
    // fit — never assume. The margin/gutters grow to at least the mark reach
    // (markOff + markLen) and the bleed (2× in a shared gutter), so marks never
    // land in a neighbor's art and the count reflects real production spacing.
    /* ONE definition of mark clearance, shared with the per-tool calculators in
       ./fit — see markClearanceIn there for why the margin and the gutter are
       not the same number. This used to hold its own copy of that rule, and the
       copy was wrong: markOff + markLen reserved as the margin AND as every
       gutter. A 3 x 5" card then went 4-up on a 17 x 11 sheet that holds 10. */
    const clear = markClearanceIn({
      sheetWIn: opts.sheetWIn, sheetHIn: opts.sheetHIn,
      addMarks: opts.addMarks, markOffIn: opts.markOffIn, markLenIn: opts.markLenIn,
      buttCut: opts.buttCut,
    });
    const bleed = opts.bleedIn ?? 0;
    const effM = Math.max(opts.marginIn, clear.marginIn, bleed) * PT;
    const effGx = Math.max(opts.gutterIn, clear.gutterIn, 2 * bleed) * PT;
    const effGy = Math.max((opts.gutterYIn ?? opts.gutterIn), clear.gutterIn, 2 * bleed) * PT;
    const fitCols=Math.floor((shW-2*effM+effGx)/(cellW+effGx)+1e-6);
    const fitRows=Math.floor((shH-2*effM+effGy)/(cellH+effGy)+1e-6);
    /* Floor at ONE here, unlike the pure calculators in ./fit which report a
       truthful zero. The difference is what each is for: fit/ answers "how many
       fit", so inventing a column there would put items on a sheet that cannot
       hold them. This function PLACES art, and the placement path scales the
       piece into its cell — so one oversized card comes out shrunk to fit,
       which is what the operator wants to see, rather than a blank sheet. */
    // Honor the requested columns/rows — never silently fill the whole sheet.
    const cols=Math.max(1, Math.min(opts.cols || fitCols || 1, fitCols || 1));
    const rows=Math.max(1, Math.min(opts.rows || fitRows || 1, fitRows || 1));
    const blockW=cols*cellW+(cols-1)*effGx, blockH=rows*cellH+(rows-1)*effGy;
    return { cols, rows, cellWPt:cellW, cellHPt:cellH, leftGapPt:(shW-blockW)/2, topGapPt:(shH-blockH)/2, gxPt:effGx, gyPt:effGy };
  }
  const cols=Math.max(1,opts.cols), rows=Math.max(1,opts.rows);
  const cellW=(shW-mPt*2-gxPt*(cols-1))/cols;
  const cellH=(shH-mPt*2-gyPt*(rows-1))/rows;
  return { cols, rows, cellWPt:cellW, cellHPt:cellH, leftGapPt:mPt, topGapPt:mPt, gxPt, gyPt };
}

export async function imposeNUp(bytes: Uint8Array, opts: NUpOptions): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFArray, rgb, degrees, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const N = srcPages.length;
  const shW=opts.sheetWIn*PT, shH=opts.sheetHIn*PT;
  // Respect the artwork's orientation: if it's landscape but the fixed cell is
  // portrait (or vice-versa), swap the cell so the art isn't cropped sideways.
  let gridOpts = opts;
  if (opts.autoOrient !== false && opts.cellWIn && opts.cellHIn && srcPages.length) {
    const s0 = srcPages[0]!.getSize();
    const [cw, ch] = orientCell(opts.cellWIn, opts.cellHIn, s0.width > s0.height);
    if (cw !== opts.cellWIn) gridOpts = { ...opts, cellWIn: cw, cellHIn: ch };
  }
  const { cols, rows, cellWPt:cellW, cellHPt:cellH, leftGapPt, topGapPt, gxPt, gyPt } = computeNUpGrid(gridOpts);
  const perSheet=cols*rows;
  const duplex=!!opts.duplex;
  // In duplex mode the source is front,back,front,back… so one "item" = 2 pages.
  const totalItems=duplex?Math.ceil(N/2):N;
  const numSheets=opts.repeatFirst?1:Math.max(1,Math.ceil(totalItems/perSheet));
  const outDoc=await PDFDocument.create();
  /* DOC BLEED. Each page's bleed, as the inset of its TrimBox inside its
     MediaBox, per side. Null where a page states no usable TrimBox — that page
     is then placed exactly as before rather than guessed at. */
  type Bleed = { l: number; b: number; r: number; t: number; trimW: number; trimH: number };
  const bleedOf = (p: typeof srcPages[number]): Bleed | null => {
    try {
      const arr = p.node.lookup(PDFName.of('TrimBox'), PDFArray);
      if (!arr) return null;
      const [x0, y0, x1, y1] = arr.asArray().map((n: { toString(): string }) => Number(n.toString()));
      const m = p.getMediaBox();
      const trimW = (x1 ?? 0) - (x0 ?? 0), trimH = (y1 ?? 0) - (y0 ?? 0);
      if (!(trimW > 1 && trimH > 1)) return null;
      const l = (x0 ?? 0) - m.x, b = (y0 ?? 0) - m.y;
      const r = (m.x + m.width) - (x1 ?? 0), t = (m.y + m.height) - (y1 ?? 0);
      if (l < -0.5 || b < -0.5 || r < -0.5 || t < -0.5) return null;      // trim outside the page
      if (l + b + r + t < 0.5) return null;                               // no bleed to speak of
      return { l, b, r, t, trimW, trimH };
    } catch { return null; }
  };
  const bleeds = opts.bleedFromDoc ? srcPages.map(bleedOf) : null;

  /* Crop the SPINE side only. Every other side keeps its bleed so there is
     something to trim into — cropping all four would leave a full-bleed page
     with no allowance at all, and any drift on the guillotine shows white.

     Which side is the spine follows from the imposition rather than the page:
     duplex pairs a leaf as odd/even, so the FRONT of every sheet carries recto
     pages (spine left) and the BACK carries versos (spine right). RTL binding
     swaps that. */
  const spineLeftOnFront = !opts.rtl;
  const cropFor = (pi: number, isBack: boolean) => {
    const bd = bleeds?.[pi];
    if (!bd) return undefined;
    const m = srcPages[pi]!.getMediaBox();
    const spineLeft = isBack ? !spineLeftOnFront : spineLeftOnFront;
    return {
      left: m.x + (spineLeft ? bd.l : 0),
      bottom: m.y,
      right: m.x + m.width - (spineLeft ? 0 : bd.r),
      top: m.y + m.height,
    };
  };
  /* Two embeds per page when doc-bleed is on — one cropped for a front, one for
     a back — because the spine is on opposite sides of the two. */
  const embeds=await outDoc.embedPages(srcPages);
  const frontEmbeds = bleeds
    ? await outDoc.embedPages(srcPages, srcPages.map((_, i) => cropFor(i, false)))
    : null;
  const backEmbeds = bleeds
    ? await outDoc.embedPages(srcPages, srcPages.map((_, i) => cropFor(i, true)))
    : null;
  const off=opts.markOffIn*PT, len=opts.markLenIn*PT, bl=(opts.bleedIn??0)*PT;
  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  const shortEdge=opts.duplexFlip==='short';

  const itemAt=(si:number, cellIdx:number):number => {
    if (opts.repeatFirst) return 0;
    if (opts.cutStack) return cellIdx*numSheets+si;
    return si*perSheet+cellIdx;
  };
  // S-pattern reverses the reading order on odd rows (which page goes in a cell).
  const cellIndexOf=(r:number, c:number):number => r*cols + ((opts.snake && r%2===1) ? cols-1-c : c);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const place=(sheet:any, itemIdx:number, r:number, c:number, isBack:boolean) => {
    const pi=duplex ? itemIdx*2+(isBack?1:0) : itemIdx;
    if (pi>=N) return;
    const emb=embeds[pi]; if (!emb) return;
    let cc=c, rr=r;
    if (opts.rtl) cc=cols-1-cc;                                   // right-to-left columns
    if (isBack) { if (shortEdge) rr=rows-1-rr; else cc=cols-1-cc; } // duplex flip mirror
    const x=leftGapPt+cc*(cellW+gxPt), y=shH-topGapPt-cellH-rr*(cellH+gyPt);
    // Fit the source into the cell. 'cover' (default) preserves aspect, scales to
    // fill and crops the overflow; 'contain' letterboxes; 'stretch' distorts.
    const pf = opts.perImage?.[pi];                              // per-image override
    // Default 'contain' so the graphic keeps its aspect ratio and is never
    // cropped/stretched unless the user explicitly chooses Cover or Stretch.
    const fit = pf?.fit ?? opts.fit ?? 'contain';
    /* When the item is turned, its FOOTPRINT on the sheet is the source with
       width and height swapped — fit against that, or the art is scaled to the
       wrong box and sits in a corner of its cell with the sheet half empty. */
    const turn = !!opts.rotateItems;
    const sw = turn ? emb.height : emb.width, sh = turn ? emb.width : emb.height;
    // pdf-lib rotates about the bottom-left corner, so a 90° turn has to be
    // pushed back up by the drawn height to land where it was asked for.
    const draw = (dx: number, dy: number, dw: number, dh: number) => {
      if (!turn) { sheet.drawPage(emb, { x: dx, y: dy, width: dw, height: dh }); return; }
      sheet.drawPage(emb, { x: dx, y: dy + dh, width: dh, height: dw, rotate: degrees(-90) });
    };
    /* `placed` rather than an early return: the crop marks are drawn at the END
       of this function, and returning from here skipped them for every page —
       a whole book with no trim marks. Placement and marks are independent
       concerns and must not share an exit. */
    let placed = false;
    /* DOC BLEED placement: 1:1, TRIM aligned to the cell, bleed OVERPRINTING
       past it. Never scaled — a page exported at trim + bleed contained into a
       trim cell comes out ~96% and prints a whole book small, which is the bug
       this branch exists to stop. Never clipped either: the kept bleed has to
       run over the trim strip between pages, which is what it is for. */
    const bd = bleeds?.[pi];
    if (bd && !turn) {
      const spineLeft = isBack ? !spineLeftOnFront : spineLeftOnFront;
      const src = (isBack ? backEmbeds : frontEmbeds)?.[pi] ?? emb;
      /* CARD TOOLS (fitTrimToCell): the typed card size is the product, so a
         page whose trim is some other size is scaled until its TRIM is the
         cell — stretch maps it exactly, contain/cover keep its proportions
         (centered). The owner selected 2.5 x 3.5 and got the file's own trim
         instead ("it does not export the image at that size"). Books keep
         the 1:1 rule below. */
      let sx = 1, sy = 1;
      const cardTool = !!(opts.fitTrimToCell && opts.cellWIn && opts.cellHIn);
      if (cardTool) {
        const fx = cellW / bd.trimW, fy = cellH / bd.trimH;
        if (fit === 'stretch') { sx = fx; sy = fy; }
        else { sx = sy = fit === 'cover' ? Math.max(fx, fy) : Math.min(fx, fy); }
      }
      const cx = (cellW - bd.trimW * sx) / 2, cy = (cellH - bd.trimH * sy) / 2;
      if (cardTool) {
        /* A CARD has bleed on all four sides and no spine: the whole page is
           placed with its trim on the cell and its bleed running past the cell
           on every side — clipped to HALF the gutter between two cards (each
           card owns its half, so a cut that drifts shows the right card's own
           bleed, never the neighbour's) and to the margin on the outer edges.
           The booklet-style spine crop below took one side's bleed off every
           card (Art Print to TC cards came in with 1/8" all round and lost it
           on the left). */
        const reach = {
          l: cc === 0 ? leftGapPt : gxPt / 2, r: cc === cols - 1 ? leftGapPt : gxPt / 2,
          t: rr === 0 ? topGapPt : gyPt / 2, b: rr === rows - 1 ? topGapPt : gyPt / 2,
        };
        const kl = Math.min(bd.l * sx, Math.max(0, reach.l)), kr = Math.min(bd.r * sx, Math.max(0, reach.r));
        const kb = Math.min(bd.b * sy, Math.max(0, reach.b)), kt = Math.min(bd.t * sy, Math.max(0, reach.t));
        sheet.pushOperators(pushGraphicsState(), rectangle(x + cx - kl, y + cy - kb, bd.trimW * sx + kl + kr, bd.trimH * sy + kb + kt), clip(), endPath());
        sheet.drawPage(emb, { x: x + cx - bd.l * sx, y: y + cy - bd.b * sy, width: emb.width * sx, height: emb.height * sy });
        sheet.pushOperators(popGraphicsState());
        placed = true;
      } else {
        // Within the cropped art the trim starts at 0 on the spine side and after
        // the kept bleed on the other; line that trim up with the cell (centered
        // in it when a proportional scale leaves it short on one side).
        const dx = x + cx - (spineLeft ? 0 : bd.l) * sx;
        const dy = y + cy - bd.b * sy;
        sheet.drawPage(src, { x: dx, y: dy, width: src.width * sx, height: src.height * sy });
        placed = true;
      }
    }
    /* FIXED BLEED: the typed cell is the TRIM — the card as it is cut — and the
       page is drawn into the cell grown by the bleed on every side, so the
       bleed overhangs the cell into the gutter the grid reserved for it
       (2 x bleed between cells, bleed in the margin) and the crop marks sit
       ON the cell. The page used to be squeezed INTO the cell with the marks
       inset by the bleed, which cut a 2.5 x 3.5 card down to 2.25 x 3.25 the
       moment Fixed bleeds was picked ("the crop marks are forcing the card
       size smaller"). With doc bleed `bl` is 0 and the branch above places. */
    const ax = x - bl, ay = y - bl, aw = cellW + 2 * bl, ah = cellH + 2 * bl;
    if (placed) { /* nothing more to draw — marks still run below */ }
    else if (fit === 'stretch' || !sw || !sh) {
      draw(ax, ay, aw, ah);
    } else {
      const base = fit === 'contain' ? Math.min(aw / sw, ah / sh) : Math.max(aw / sw, ah / sh);
      const s = base * (pf?.imageZoom ?? opts.imageZoom ?? 1);
      const dw = sw * s, dh = sh * s;
      const ox = pf?.imageOffsetX ?? opts.imageOffsetX ?? 0.5, oy = pf?.imageOffsetY ?? opts.imageOffsetY ?? 0.5; // 0..1 anchor
      const dx = ax + (aw - dw) * ox, dy = ay + (ah - dh) * oy;
      if (dw > aw + 0.5 || dh > ah + 0.5) {
        // Clip to the bleed box so the cropped overflow can't bleed into neighbors.
        sheet.pushOperators(pushGraphicsState(), rectangle(ax, ay, aw, ah), clip(), endPath());
        draw(dx, dy, dw, dh);
        sheet.pushOperators(popGraphicsState());
      } else {
        draw(dx, dy, dw, dh);
      }
    }
    if (opts.addMarks) {
      // Clamp each mark to the room available before the neighbor cell so crop
      // marks never run across the gutter into an adjacent card's artwork. An
      // interior edge shares its gutter with the neighbor (half each); an outer
      // edge can use the full margin. The marks are on the CELL (the trim).
      const reach = {
        l: cc === 0 ? leftGapPt : gxPt / 2,
        r: cc === cols - 1 ? leftGapPt : gxPt / 2,
        t: rr === 0 ? topGapPt : gyPt / 2,
        b: rr === rows - 1 ? topGapPt : gyPt / 2,
      };
      drawCropMarks(sheet, rgb, x, y, cellW, cellH, off, len, { ...markStyle, reach });
    }
  };

  for (let si=0; si<numSheets; si++) {
    const front=outDoc.addPage([shW,shH]);
    for (let r=0; r<rows; r++) for (let c=0; c<cols; c++) place(front, itemAt(si,cellIndexOf(r,c)), r, c, false);
    if (duplex) {
      const back=outDoc.addPage([shW,shH]);
      for (let r=0; r<rows; r++) for (let c=0; c<cols; c++) place(back, itemAt(si,cellIndexOf(r,c)), r, c, true);
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Numbered Tickets (Tickets & Data) ───────────────────────────────────────
// Repeats page 1 across a grid, stamping a sequential number on each ticket.

export interface TicketOptions {
  cols: number;
  rows: number;
  sheetWIn: number;
  sheetHIn: number;
  marginIn: number;
  gutterIn: number;
  startNumber: number;
  count: number;
  prefix: string;
  pad: number;
  position: 'bottom-right'|'bottom-left'|'top-right'|'top-left'|'bottom-center'|'top-center';
  fontSizePt: number;
  addMarks: boolean;
  markLenIn: number;
  markOffIn: number;
  centerMarks?: boolean;
  markWeightPt?: number;
}

export async function imposeTickets(bytes: Uint8Array, opts: TicketOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, StandardFonts } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const srcPages=srcDoc.getPages();
  if (!srcPages.length) throw new Error('Empty PDF');
  const shW=opts.sheetWIn*PT, shH=opts.sheetHIn*PT, mPt=opts.marginIn*PT, gPt=opts.gutterIn*PT;
  const cols=Math.max(1,opts.cols), rows=Math.max(1,opts.rows);
  const cellW=(shW-mPt*2-gPt*(cols-1))/cols;
  const cellH=(shH-mPt*2-gPt*(rows-1))/rows;
  const perSheet=cols*rows;
  const numSheets=Math.max(1,Math.ceil(opts.count/perSheet));
  const outDoc=await PDFDocument.create();
  const [emb]=await outDoc.embedPages([srcPages[0]!]);
  const font=await outDoc.embedFont(StandardFonts.Helvetica);
  const off=opts.markOffIn*PT, len=opts.markLenIn*PT, inset=4;
  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  let ticket=0;
  for (let si=0; si<numSheets; si++) {
    const sheet=outDoc.addPage([shW,shH]);
    for (let r=0; r<rows; r++) {
      for (let c=0; c<cols; c++) {
        if (ticket>=opts.count) continue;
        const num=opts.startNumber+ticket; ticket++;
        const x=mPt+c*(cellW+gPt), y=shH-mPt-cellH-r*(cellH+gPt);
        if (emb) sheet.drawPage(emb,{x,y,width:cellW,height:cellH});
        const label=`${opts.prefix}${String(num).padStart(opts.pad,'0')}`;
        const tw=font.widthOfTextAtSize(label,opts.fontSizePt);
        const tx=opts.position.includes('right')?x+cellW-tw-inset:opts.position.includes('left')?x+inset:x+(cellW-tw)/2;
        const ty=opts.position.startsWith('top')?y+cellH-opts.fontSizePt-inset:y+inset;
        sheet.drawText(label,{x:tx,y:ty,font,size:opts.fontSizePt,color:rgb(0,0,0)});
        if (opts.addMarks) drawCropMarks(sheet,rgb,x,y,cellW,cellH,off,len,markStyle);
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Crop Marks Only ─────────────────────────────────────────────────────────

export interface CropMarksOptions {
  bleedIn: number;
  marginIn: number;
  markLenIn: number;
  markOffIn: number;
  centerMarks?: boolean;
  markWeightPt?: number;
  // Cutter-mark options (pdfpress "Cutter Marks"):
  cutType?: 'thru' | 'kiss' | 'crease' | 'perf';  // color/style of the lines
  knockout?: boolean;      // white halo behind marks (for dark stock)
  overshootIn?: number;    // extend each mark past the corner
  keyMark?: boolean;       // orientation key (filled square, bottom-left)
}

export async function addCropMarksOnly(bytes: Uint8Array, opts: CropMarksOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const srcPages=srcDoc.getPages();
  const outDoc=await PDFDocument.create();
  const embeds=await outDoc.embedPages(srcPages);
  // Cut type sets color + dash: thru=solid black, kiss=magenta, crease=blue
  // dashed, perf=red dashed.
  const ct = opts.cutType ?? 'thru';
  const color = ct === 'kiss' ? rgb(1, 0, 1) : ct === 'crease' ? rgb(0.15, 0.4, 0.9) : ct === 'perf' ? rgb(0.85, 0.11, 0.14) : rgb(0, 0, 0);
  const dash = ct === 'crease' ? [4, 3] : ct === 'perf' ? [2, 2] : undefined;
  const w0 = opts.markWeightPt ?? 0.5;
  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: w0, color, dash };
  const overshoot = (opts.overshootIn ?? 0) * PT;
  for (let i=0; i<embeds.length; i++) {
    const {width:pw,height:ph}=srcPages[i]!.getSize();
    const mPt=opts.marginIn*PT, bPt=opts.bleedIn*PT;
    const pg=outDoc.addPage([pw+mPt*2,ph+mPt*2]);
    pg.drawPage(embeds[i]!,{x:mPt,y:mPt,width:pw,height:ph});
    const tx=mPt+bPt, ty=mPt+bPt, tw=pw-bPt*2, th=ph-bPt*2, off=opts.markOffIn*PT, len=opts.markLenIn*PT+overshoot;
    if (opts.knockout) drawCropMarks(pg,rgb,tx,ty,tw,th,off,len,{ center: !!opts.centerMarks, weight: w0 + 1.5, color: rgb(1,1,1) });
    drawCropMarks(pg,rgb,tx,ty,tw,th,off,len,markStyle);
    if (opts.keyMark) pg.drawRectangle({ x: mPt - 2, y: mPt - 2, width: 4, height: 4, color });
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Merge PDFs ──────────────────────────────────────────────────────────────

export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const out=await PDFDocument.create();
  for (const bytes of files) {
    const src=await PDFDocument.load(bytes,{ignoreEncryption:true});
    const copied=await out.copyPages(src,src.getPageIndices());
    for (const pg of copied) out.addPage(pg);
  }
  return out.save();
}

// ── Page-range selector (shared) ────────────────────────────────────────────
// Parse a range expression into a 1-indexed set of pages to process. Supports:
//   all · 1-5 · 1,3,5 · odd · even · first · last · last-2 · "1-10 odd" · "2-20 even".
export function parsePageRange(expr: string, n: number): Set<number> {
  const s = (expr ?? '').trim().toLowerCase();
  if (!s || s === 'all') return new Set(Array.from({ length: n }, (_, i) => i + 1));
  const set = new Set<number>();
  for (let tok of s.split(',')) {
    tok = tok.trim(); if (!tok) continue;
    let m: RegExpMatchArray | null;
    if (tok === 'odd') { for (let i = 1; i <= n; i += 2) set.add(i); continue; }
    if (tok === 'even') { for (let i = 2; i <= n; i += 2) set.add(i); continue; }
    if (tok === 'first') { set.add(1); continue; }
    if (tok === 'last') { set.add(n); continue; }
    if ((m = tok.match(/^last-(\d+)$/))) { const p = n - parseInt(m[1]!); if (p >= 1) set.add(p); continue; }
    if ((m = tok.match(/^(\d+)\s*-\s*(\d+)\s+(odd|even)$/))) { const a = +m[1]!, b = +m[2]!; for (let i = a; i <= b; i++) if ((i % 2 === 1) === (m[3] === 'odd')) set.add(i); continue; }
    if ((m = tok.match(/^(\d+)\s*-\s*(\d+)$/))) { const a = +m[1]!, b = +m[2]!; for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(i); continue; }
    const p = parseInt(tok); if (!isNaN(p)) set.add(p);
  }
  return set;
}

// ── Rotate ──────────────────────────────────────────────────────────────────
// Multiples of 90 set the page /Rotate flag; arbitrary angles are baked in by
// re-drawing the page rotated about its center onto a grown bounding box.

export async function rotatePdf(bytes: Uint8Array, angleDeg: number, pages?: string): Promise<Uint8Array> {
  const { PDFDocument, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = srcDoc.getPageCount();
  const sel = parsePageRange(pages ?? 'all', n);
  const norm = ((angleDeg % 360) + 360) % 360;
  if (norm % 90 === 0) {
    for (const [i, pg] of srcDoc.getPages().entries()) if (sel.has(i + 1)) pg.setRotation(degrees((pg.getRotation().angle + norm) % 360));
    return srcDoc.save();
  }
  // Arbitrary angle: rebuild, growing the box to fit the rotated content.
  const srcPages = srcDoc.getPages();
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const rad = (norm * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = srcPages[i]!.getSize();
    if (!sel.has(i + 1)) { const pg = outDoc.addPage([w, h]); pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h }); continue; }
    const nw = Math.abs(w * cos) + Math.abs(h * sin), nh = Math.abs(w * sin) + Math.abs(h * cos);
    const pg = outDoc.addPage([nw, nh]);
    // translate to new center, rotate, translate back to old center
    const a = cos, b = sin, c = -sin, d = cos;
    const e = nw / 2 - (a * (w / 2) + c * (h / 2)), f = nh / 2 - (b * (w / 2) + d * (h / 2));
    pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f));
    pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h });
    pg.pushOperators(popGraphicsState());
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Flip / Mirror ───────────────────────────────────────────────────────────

export async function flipPdf(bytes: Uint8Array, direction: 'h'|'v', pages?: string): Promise<Uint8Array> {
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const srcPages=srcDoc.getPages();
  const sel=parsePageRange(pages ?? 'all', srcPages.length);
  const outDoc=await PDFDocument.create();
  const embeds=await outDoc.embedPages(srcPages);
  for (let i=0; i<embeds.length; i++) {
    const {width:w,height:h}=srcPages[i]!.getSize();
    const pg=outDoc.addPage([w,h]);
    if (sel.has(i+1)) {
      if (direction==='h') pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(-1,0,0,1,w,0));
      else pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(1,0,0,-1,0,h));
      pg.drawPage(embeds[i]!,{x:0,y:0,width:w,height:h});
      pg.pushOperators(popGraphicsState());
    } else {
      pg.drawPage(embeds[i]!,{x:0,y:0,width:w,height:h});
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Split PDF ───────────────────────────────────────────────────────────────
// ranges: comma-separated, e.g. "1-3, 4-6, 7"  (1-indexed)

export async function splitPdf(bytes: Uint8Array, ranges: string): Promise<Uint8Array[]> {
  const { PDFDocument } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const n=srcDoc.getPageCount();
  const results: Uint8Array[] = [];
  for (const part of ranges.split(',').map(s=>s.trim())) {
    const m=part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const start=parseInt(m[1]!)-1;
    const end=m[2]?parseInt(m[2]!)-1:start;
    const indices:number[]=[];
    for (let i=start; i<=end&&i<n; i++) indices.push(i);
    if (!indices.length) continue;
    const out=await PDFDocument.create();
    const pages=await out.copyPages(srcDoc,indices);
    for (const pg of pages) out.addPage(pg);
    results.push(await out.save());
  }
  return results;
}

// Chunk mode: split into files of `size` pages each (last may be shorter).
/* Split into named parts. `mode` 'each': one file per page; 'every': files of
   `size` pages; 'ranges': the typed page ranges. Each part carries the page
   numbers it holds so the file names say what is in them. */
export interface SplitPart { bytes: Uint8Array; first: number; last: number; }
export async function splitPdfParts(
  bytes: Uint8Array, mode: 'each' | 'every' | 'ranges', opts: { size?: number; ranges?: string } = {},
): Promise<SplitPart[]> {
  const { PDFDocument } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = srcDoc.getPageCount();
  const groups: number[][] = [];
  if (mode === 'ranges' && opts.ranges?.trim()) {
    for (const part of opts.ranges.split(',').map((s) => s.trim())) {
      const m = part.match(/^(\d+)(?:-(\d+))?$/);
      if (!m) continue;
      const start = parseInt(m[1]!) - 1, end = m[2] ? parseInt(m[2]!) - 1 : start;
      const idx: number[] = [];
      for (let i = Math.max(0, start); i <= end && i < n; i++) idx.push(i);
      if (idx.length) groups.push(idx);
    }
  } else {
    const step = mode === 'every' ? Math.max(1, Math.floor(opts.size ?? 1)) : 1;
    for (let start = 0; start < n; start += step) {
      const idx: number[] = [];
      for (let i = start; i < start + step && i < n; i++) idx.push(i);
      groups.push(idx);
    }
  }
  const results: SplitPart[] = [];
  for (const idx of groups) {
    const out = await PDFDocument.create();
    const pages = await out.copyPages(srcDoc, idx);
    for (const pg of pages) out.addPage(pg);
    results.push({ bytes: await out.save(), first: idx[0]! + 1, last: idx[idx.length - 1]! + 1 });
  }
  return results;
}
export async function splitPdfChunks(bytes: Uint8Array, size: number): Promise<Uint8Array[]> {
  const { PDFDocument } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = srcDoc.getPageCount();
  const step = Math.max(1, Math.floor(size));
  const results: Uint8Array[] = [];
  for (let start = 0; start < n; start += step) {
    const indices: number[] = [];
    for (let i = start; i < start + step && i < n; i++) indices.push(i);
    const out = await PDFDocument.create();
    const pages = await out.copyPages(srcDoc, indices);
    for (const pg of pages) out.addPage(pg);
    results.push(await out.save());
  }
  return results;
}

// ── Minimal ZIP writer (store, no compression) — dependency-free ────────────
// Bundles the split parts into a single .zip so they download as one archive.
function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}
export function makeZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (n: number) => new Uint8Array([n & 255, (n >> 8) & 255]);
  const u32 = (n: number) => new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), sz = f.data.length;
    const local = concatBytes([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(sz), u32(sz), u16(name.length), u16(0), name, f.data]);
    chunks.push(local);
    central.push(concatBytes([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(sz), u32(sz), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    offset += local.length;
  }
  const cd = concatBytes(central);
  const end = concatBytes([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0)]);
  return concatBytes([...chunks, cd, end]);
}
function concatBytes(arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total); let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}

// ── Overlay / Watermark ─────────────────────────────────────────────────────

export interface OverlayOptions {
  opacity: number;
  mode: 'center' | 'fill' | 'tile';
  tileRows?: number;
  tileCols?: number;
  // 9-point anchor for 'center' mode + padding (points) from the edges.
  anchor?: 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';
  paddingPt?: number;
  blend?: 'normal' | 'multiply';   // Multiply drops white areas (logos on color)
}

export async function overlayPdf(baseBytes: Uint8Array, stampBytes: Uint8Array, opts: OverlayOptions): Promise<Uint8Array> {
  const { PDFDocument, BlendMode } = await import('pdf-lib');
  const baseDoc=await PDFDocument.load(baseBytes,{ignoreEncryption:true});
  const stampDoc=await PDFDocument.load(stampBytes,{ignoreEncryption:true});
  const stampPages=stampDoc.getPages();
  const basePages=baseDoc.getPages();
  const blendMode = opts.blend === 'multiply' ? BlendMode.Multiply : undefined;
  for (let i=0; i<basePages.length; i++) {
    const pg=basePages[i]!;
    const {width:w,height:h}=pg.getSize();
    const stamp=stampPages[i%stampPages.length]!;
    const {width:sw,height:sh}=stamp.getSize();
    const [emb]=await baseDoc.embedPages([stamp]);
    if (!emb) continue;
    const bm = blendMode ? { blendMode } : {};
    if (opts.mode==='fill') {
      pg.drawPage(emb,{x:0,y:0,width:w,height:h,opacity:opts.opacity,...bm});
    } else if (opts.mode==='center') {
      const scale=Math.min(w/sw,h/sh)*0.85;
      const dw=sw*scale, dh=sh*scale, pad=opts.paddingPt ?? 0, a=opts.anchor ?? 'mc';
      const hx = a[1]==='l' ? pad : a[1]==='r' ? w-dw-pad : (w-dw)/2;
      const vy = a[0]==='b' ? pad : a[0]==='t' ? h-dh-pad : (h-dh)/2;
      pg.drawPage(emb,{x:hx,y:vy,width:dw,height:dh,opacity:opts.opacity,...bm});
    } else {
      // tile
      const tC=opts.tileCols??2, tR=opts.tileRows??2;
      const tw=w/tC, th=h/tR;
      for (let r=0; r<tR; r++) for (let c=0; c<tC; c++)
        pg.drawPage(emb,{x:c*tw,y:r*th,width:tw,height:th,opacity:opts.opacity,...bm});
    }
  }
  return baseDoc.save();
}

// ── Distortion Compensation (flexo / gravure cylinder pre-shrink) ───────────
// Pre-shrinks artwork so that after wrapping a printing cylinder (which stretches
// the plate circumferentially) the printed result comes out at the right size.
// factorPct < 100 shrinks; the standard factor = D / (D + 2·plateThickness).

export interface DistortOptions {
  factorPct: number;                       // e.g. 97.5
  direction: 'circ' | 'cross' | 'both';    // circumferential (height) / cross-web (width) / both
  pages?: string;
}

export async function distortPdf(bytes: Uint8Array, opts: DistortOptions): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', srcPages.length);
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const f = Math.max(0.5, Math.min(1.5, opts.factorPct / 100));
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = srcPages[i]!.getSize();
    const on = sel.has(i + 1);
    const fw = on && (opts.direction === 'cross' || opts.direction === 'both') ? f : 1;
    const fh = on && (opts.direction === 'circ' || opts.direction === 'both') ? f : 1;
    const nw = w * fw, nh = h * fh;
    const pg = outDoc.addPage([nw, nh]);
    pg.drawPage(embeds[i]!, { x: 0, y: 0, width: nw, height: nh });
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// Compensation factor from cylinder geometry (all mm). Returns a percentage.
export function distortFactorFromCylinder(cylinderDiaMm: number, plateThickMm: number): number {
  if (cylinderDiaMm <= 0) return 100;
  return (cylinderDiaMm / (cylinderDiaMm + 2 * plateThickMm)) * 100;
}

// ── Shuffle / Reorder Pages ─────────────────────────────────────────────────
// A small expression language (comma-separated at the top level):
//   3,1,2          reorder                 all             every page 1..n
//   1-5            ascending range          5-1 / last-1   descending (reverse)
//   odd  even      odd / even pages         first  last    page 1 / page n
//   4>  3<  2^     rotate 90cw / 90ccw / 180 (suffix, applies to the token)
//   B  X  _  0     insert a blank page
//   5*(1)          repeat the sub-expression 5 times
//   [odd,even]     interleave the sub-lists (a1,b1,a2,b2…)
//   group 3: 3 2 1 within each group of 3 source pages, reorder locally
// e.g. "1,2>,B,5-3", "[odd,even]", "3*(1-2)", "group 4: 4 3 2 1".

interface ShufInstr { page: number | null; rot: number }

// Split a string on top-level commas, respecting [] and () nesting.
function splitTopLevel(s: string): string[] {
  const parts: string[] = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

// Expand an expression into an ordered instruction list against an n-page doc.
export function expandShuffle(expr: string, n: number, rot = 0): ShufInstr[] {
  const out: ShufInstr[] = [];
  for (let tok of splitTopLevel(expr)) {
    tok = tok.trim(); if (!tok) continue;
    let r = rot;
    while (/[><^]$/.test(tok)) { const ch = tok.slice(-1); r = (r + (ch === '>' ? 90 : ch === '<' ? 270 : 180)) % 360; tok = tok.slice(0, -1).trim(); }
    const low = tok.toLowerCase();
    let m: RegExpMatchArray | null;
    // N*(sub) — repeat
    if ((m = tok.match(/^(\d+)\s*\*\s*\(([\s\S]*)\)$/))) {
      const times = parseInt(m[1]!), sub = expandShuffle(m[2]!, n, r);
      for (let k = 0; k < times; k++) out.push(...sub.map(x => ({ ...x })));
      continue;
    }
    // [a,b,...] — interleave
    if (tok.startsWith('[') && tok.endsWith(']')) {
      const lists = splitTopLevel(tok.slice(1, -1)).map(s => expandShuffle(s, n, r));
      const maxLen = Math.max(0, ...lists.map(l => l.length));
      for (let i = 0; i < maxLen; i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
      continue;
    }
    // group N: order — reorder within each group of N source pages
    if ((m = tok.match(/^group\s+(\d+)\s*:\s*([\s\S]+)$/i))) {
      const g = Math.max(1, parseInt(m[1]!));
      const order = m[2]!.trim().split(/[\s,]+/).map(x => parseInt(x)).filter(x => !isNaN(x));
      for (let base = 0; base < n; base += g) for (const loc of order) { const p = base + loc; if (p >= 1 && p <= n) out.push({ page: p, rot: r }); }
      continue;
    }
    if (low === 'all') { for (let i = 1; i <= n; i++) out.push({ page: i, rot: r }); continue; }
    if (low === 'odd') { for (let i = 1; i <= n; i += 2) out.push({ page: i, rot: r }); continue; }
    if (low === 'even') { for (let i = 2; i <= n; i += 2) out.push({ page: i, rot: r }); continue; }
    if (low === 'first') { out.push({ page: 1, rot: r }); continue; }
    if (low === 'last') { out.push({ page: n, rot: r }); continue; }
    if (low === 'reverse' || low === 'last-1' || low === 'last-first') { for (let i = n; i >= 1; i--) out.push({ page: i, rot: r }); continue; }
    if (/^[bxBX_]$/.test(tok) || tok === '0') { out.push({ page: null, rot: r }); continue; }
    // range a-b (endpoints may be numbers or first/last/n)
    if ((m = tok.match(/^(\d+|last|first|n)\s*-\s*(\d+|last|first|n)$/i))) {
      const res = (t: string) => { const tl = t.toLowerCase(); return tl === 'last' || tl === 'n' ? n : tl === 'first' ? 1 : parseInt(t); };
      const a = res(m[1]!), b = res(m[2]!);
      if (a <= b) for (let i = a; i <= b; i++) out.push({ page: i, rot: r });
      else for (let i = a; i >= b; i--) out.push({ page: i, rot: r });
      continue;
    }
    const p = parseInt(tok);
    if (!isNaN(p)) out.push({ page: p, rot: r });
  }
  return out;
}

export async function shufflePages(bytes: Uint8Array, orderStr: string): Promise<Uint8Array> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = srcDoc.getPageCount();
  const ref = srcDoc.getPage(0).getSize();
  const valid = expandShuffle(orderStr, n).filter(x => x.page === null || (x.page >= 1 && x.page <= n));
  if (!valid.length) throw new Error('No valid page numbers');
  const outDoc = await PDFDocument.create();
  for (const it of valid) {
    if (it.page === null) {
      const pg = outDoc.addPage([ref.width, ref.height]);
      if (it.rot) pg.setRotation(degrees(it.rot));
    } else {
      const [pg] = await outDoc.copyPages(srcDoc, [it.page - 1]);
      if (it.rot && pg) pg.setRotation(degrees((pg.getRotation().angle + it.rot) % 360));
      if (pg) outDoc.addPage(pg);
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Crop / Trim Box ─────────────────────────────────────────────────────────

export async function cropPdf(bytes: Uint8Array, opts: { top:number; right:number; bottom:number; left:number }, pages?: string): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const sel=parsePageRange(pages ?? 'all', doc.getPageCount());
  for (const [i,pg] of doc.getPages().entries()) {
    if (!sel.has(i+1)) continue;
    const {width:w,height:h}=pg.getSize();
    const lPt=opts.left*PT, rPt=opts.right*PT, tPt=opts.top*PT, bPt=opts.bottom*PT;
    pg.setCropBox(lPt, bPt, w-lPt-rPt, h-tPt-bPt);
    pg.setTrimBox(lPt, bPt, w-lPt-rPt, h-tPt-bPt);
  }
  return doc.save();
}

// ── Resize / Scale ──────────────────────────────────────────────────────────
// scale: multiply every page by a percentage. fit: drop each page onto a fixed
// target sheet, preserving aspect ratio (letterboxed + centered). stretch: force
// content to exactly fill the target sheet (aspect may change).

export interface ResizeOptions {
  mode: 'scale' | 'fit' | 'stretch';
  scalePct: number;    // 'scale' — 100 = unchanged
  targetWIn: number;   // 'fit' / 'stretch'
  targetHIn: number;
}

export async function resizePdf(bytes: Uint8Array, opts: ResizeOptions, pages?: string): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const srcPages=srcDoc.getPages();
  const sel=parsePageRange(pages ?? 'all', srcPages.length);
  const outDoc=await PDFDocument.create();
  const embeds=await outDoc.embedPages(srcPages);
  for (let i=0; i<embeds.length; i++) {
    const {width:w,height:h}=srcPages[i]!.getSize();
    if (!sel.has(i+1)) { const pg=outDoc.addPage([w,h]); pg.drawPage(embeds[i]!,{x:0,y:0,width:w,height:h}); continue; }
    if (opts.mode==='scale') {
      const f=Math.max(0.01,opts.scalePct/100);
      const nw=w*f, nh=h*f;
      const pg=outDoc.addPage([nw,nh]);
      pg.drawPage(embeds[i]!,{x:0,y:0,width:nw,height:nh});
    } else {
      const tw=opts.targetWIn*PT, th=opts.targetHIn*PT;
      const pg=outDoc.addPage([tw,th]);
      if (opts.mode==='stretch') {
        pg.drawPage(embeds[i]!,{x:0,y:0,width:tw,height:th});
      } else {
        const s=Math.min(tw/w,th/h), dw=w*s, dh=h*s;
        pg.drawPage(embeds[i]!,{x:(tw-dw)/2,y:(th-dh)/2,width:dw,height:dh});
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Page Numbering ──────────────────────────────────────────────────────────

export interface PageNumberOptions {
  position: 'bottom-center'|'bottom-right'|'bottom-left'|'top-center'|'top-right'|'top-left';
  startAt: number;
  prefix: string;
  suffix: string;
  fontSizePt: number;
  marginPt: number;
}

export async function addPageNumbers(bytes: Uint8Array, opts: PageNumberOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const font=await doc.embedFont(StandardFonts.Helvetica);
  for (const [i,pg] of doc.getPages().entries()) {
    const {width:w,height:h}=pg.getSize();
    const text=`${opts.prefix}${i+opts.startAt}${opts.suffix}`;
    const tw=font.widthOfTextAtSize(text,opts.fontSizePt);
    const m=opts.marginPt;
    const pos = opts.position;
    const x = pos.includes('right') ? w-tw-m : pos.includes('left') ? m : (w-tw)/2;
    const y = pos.startsWith('top') ? h-m-opts.fontSizePt : m;
    pg.drawText(text,{x,y,font,size:opts.fontSizePt,color:rgb(0,0,0)});
  }
  return doc.save();
}

// ── Color Bar ───────────────────────────────────────────────────────────────

const COLOR_BAR_SWATCHES = [
  {r:0,g:1,b:1},   // C
  {r:1,g:0,b:1},   // M
  {r:1,g:1,b:0},   // Y
  {r:0,g:0,b:0},   // K
  {r:1,g:0,b:0},   // R
  {r:0,g:1,b:0},   // G
  {r:0,g:0,b:1},   // B
  {r:1,g:1,b:1},   // W
  {r:.75,g:.75,b:.75},  // 25%
  {r:.5,g:.5,b:.5},     // 50%
  {r:.25,g:.25,b:.25},  // 75%
];

export interface ColorBarOpts {
  edge: 'bottom' | 'top' | 'left' | 'right';
  heightIn: number;
  shape?: 'square' | 'circle' | 'rect';
  spot?: boolean;    // add a registration/spot patch
  pages?: string;
}

export async function addColorBar(bytes: Uint8Array, opts: ColorBarOpts): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', srcPages.length);
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const barH = opts.heightIn * PT;
  const swatches = opts.spot ? [...COLOR_BAR_SWATCHES, { r: 0.6, g: 0.1, b: 0.5 }, { r: 0.1, g: 0.5, b: 0.4 }] : COLOR_BAR_SWATCHES;
  const shape = opts.shape ?? 'rect';
  const vertical = opts.edge === 'left' || opts.edge === 'right';
  for (let i = 0; i < embeds.length; i++) {
    const { width: pw, height: ph } = srcPages[i]!.getSize();
    if (!sel.has(i + 1)) { const pg = outDoc.addPage([pw, ph]); pg.drawPage(embeds[i]!, { x: 0, y: 0, width: pw, height: ph }); continue; }
    // Grow the page along the chosen edge; place content offset from the bar.
    const nw = vertical ? pw + barH : pw, nh = vertical ? ph : ph + barH;
    const cx = opts.edge === 'left' ? barH : 0, cy = opts.edge === 'bottom' ? barH : 0;
    const pg = outDoc.addPage([nw, nh]);
    pg.drawPage(embeds[i]!, { x: cx, y: cy, width: pw, height: ph });
    const n = swatches.length, along = vertical ? ph : pw, step = along / n;
    for (let j = 0; j < n; j++) {
      const s = swatches[j]!, col = rgb(s.r, s.g, s.b);
      const bx = opts.edge === 'left' ? 0 : opts.edge === 'right' ? pw : cx + j * step;
      const by = opts.edge === 'bottom' ? 0 : opts.edge === 'top' ? ph : cy + j * step;
      if (vertical) {
        if (shape === 'circle') pg.drawEllipse({ x: bx + barH / 2, y: by + step / 2, xScale: barH / 2 - 1, yScale: step / 2 - 1, color: col });
        else pg.drawRectangle({ x: bx, y: by, width: barH, height: shape === 'square' ? Math.min(step, barH) : step, color: col, borderWidth: 0 });
      } else {
        if (shape === 'circle') pg.drawEllipse({ x: bx + step / 2, y: by + barH / 2, xScale: step / 2 - 1, yScale: barH / 2 - 1, color: col });
        else pg.drawRectangle({ x: bx, y: by, width: shape === 'square' ? Math.min(step, barH) : step, height: barH, color: col, borderWidth: 0 });
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Tiled Poster ────────────────────────────────────────────────────────────

export async function imposeTiledPoster(bytes: Uint8Array, opts: {
  tilesAcross: number; tilesDown: number;
  sheetWIn: number; sheetHIn: number;
  overlapIn: number; addMarks: boolean;
  markLenIn: number; markOffIn: number;
  centerMarks?: boolean; markWeightPt?: number;
}): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const srcDoc=await PDFDocument.load(bytes,{ignoreEncryption:true});
  const srcPages=srcDoc.getPages();
  if (!srcPages.length) throw new Error('Empty PDF');
  const {width:cw,height:ch}=srcPages[0]!.getSize();
  const shW=opts.sheetWIn*PT, shH=opts.sheetHIn*PT;
  const overPt=opts.overlapIn*PT;
  // How much of the source content each tile covers (before overlap)
  const tileContentW=(cw+(opts.tilesAcross-1)*overPt)/opts.tilesAcross;
  const tileContentH=(ch+(opts.tilesDown-1)*overPt)/opts.tilesDown;
  // Scale: fit tile content to sheet
  const scale=Math.min(shW/tileContentW,shH/tileContentH);
  const outDoc=await PDFDocument.create();
  const [embed]=await outDoc.embedPages([srcPages[0]!]);
  if (!embed) return outDoc.save();
  const scaledW=cw*scale, scaledH=ch*scale;
  const stepW=tileContentW*scale, stepH=tileContentH*scale;
  for (let r=0; r<opts.tilesDown; r++) {
    for (let c=0; c<opts.tilesAcross; c++) {
      const pg=outDoc.addPage([shW,shH]);
      // Shift so the right portion of the scaled source appears on this tile
      const offsetX=c*stepW, offsetY=(opts.tilesDown-1-r)*stepH;
      pg.drawPage(embed,{x:-offsetX,y:-offsetY,width:scaledW,height:scaledH});
      if (opts.addMarks) {
        const off=opts.markOffIn*PT, len=opts.markLenIn*PT;
        drawCropMarks(pg,rgb,0,0,shW,shH,off,len,{ center: !!opts.centerMarks, weight: opts.markWeightPt });
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Generate Bleed ──────────────────────────────────────────────────────────
// Fabricate a bleed margin on artwork that has none by scaling the content to
// overflow the trim on every edge. Ideal for full-bleed art (photos, color
// backgrounds); the original trim is recorded in the TrimBox so downstream
// marks can find it.

export interface BleedOptions {
  bleedIn: number;
  mode?: 'scale' | 'solid' | 'mirror' | 'repeat';  // default 'scale'
  color?: { r: number; g: number; b: number };      // for 'solid'
  pages?: string;
}

export async function generateBleed(bytes: Uint8Array, opts: BleedOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', srcPages.length);
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const b = opts.bleedIn * PT, mode = opts.mode ?? 'scale';
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = srcPages[i]!.getSize();
    const emb = embeds[i]!;
    if (!sel.has(i + 1)) { const pg = outDoc.addPage([w, h]); pg.drawPage(emb, { x: 0, y: 0, width: w, height: h }); continue; }
    const pg = outDoc.addPage([w + 2 * b, h + 2 * b]);
    if (mode === 'scale') {
      pg.drawPage(emb, { x: 0, y: 0, width: w + 2 * b, height: h + 2 * b });
    } else if (mode === 'solid') {
      const col = opts.color ?? { r: 1, g: 1, b: 1 };
      pg.drawRectangle({ x: 0, y: 0, width: w + 2 * b, height: h + 2 * b, color: rgb(col.r, col.g, col.b) });
      pg.drawPage(emb, { x: b, y: b, width: w, height: h });
    } else if (mode === 'repeat') {
      // repeat: extend the edge outward with un-mirrored copies (8 around + center).
      for (const [ox, oy] of [[-w, 0], [w, 0], [0, -h], [0, h], [-w, -h], [w, -h], [-w, h], [w, h]] as [number, number][])
        pg.drawPage(emb, { x: b + ox, y: b + oy, width: w, height: h });
      pg.drawPage(emb, { x: b, y: b, width: w, height: h });
    } else {
      // mirror: reflect the page across each edge into the bleed, then the real
      // page on top. Order: corners, edges, center.
      const draw = (mx: number, my: number) => {
        pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(mx < 0 ? -1 : 1, 0, 0, my < 0 ? -1 : 1, mx, my));
        pg.drawPage(emb, { x: b, y: b, width: w, height: h });
        pg.pushOperators(popGraphicsState());
      };
      const L = 2 * b, R = 2 * (b + w), B = 2 * b, T = 2 * (b + h);
      draw(L, B); draw(R, B); draw(L, T); draw(R, T);   // corners
      draw(L, 0); draw(R, 0); draw(0, B); draw(0, T);   // edges
      pg.drawPage(emb, { x: b, y: b, width: w, height: h });
    }
    pg.setTrimBox(b, b, w, h);
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Variable-token substitution (header/footer/slug) ────────────────────────
function fmtDate(d: Date, fmt: string): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  return fmt.replace(/%Y/g, String(d.getFullYear())).replace(/%m/g, p2(d.getMonth() + 1)).replace(/%d/g, p2(d.getDate()))
    .replace(/%H/g, p2(d.getHours())).replace(/%M/g, p2(d.getMinutes()));
}
function applyTokens(text: string, ctx: { pageNum: number; pageCount: number; fileName?: string }): string {
  const now = new Date();
  return text
    .replace(/\[page-number(?::0*(\d+))?\]/g, (_m, pad) => pad ? String(ctx.pageNum).padStart(+pad, '0') : String(ctx.pageNum))
    .replace(/\[page-count\]/g, String(ctx.pageCount))
    .replace(/\[sheet-number\]/g, String(ctx.pageNum))
    .replace(/\[file-name\]/g, ctx.fileName ?? '')
    .replace(/\[timestamp(?::([^\]]+))?\]/g, (_m, f) => fmtDate(now, f || '%Y-%m-%d'));
}

// ── Header / Footer ─────────────────────────────────────────────────────────

export interface HeaderFooterOptions {
  header: string;
  footer: string;
  fontSizePt: number;
  marginPt: number;
  align: 'left' | 'center' | 'right';
  fileName?: string;          // for the [file-name] token
  alternate?: boolean;        // mirror left/right alignment on odd pages (book running heads)
  font?: 'helvetica' | 'times' | 'courier';
  rotationDeg?: 0 | 90 | 180 | 270;   // rotate the text (e.g. spine labels)
}

export async function addHeaderFooter(bytes: Uint8Array, opts: HeaderFooterOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const fontName = opts.font === 'times' ? StandardFonts.TimesRoman : opts.font === 'courier' ? StandardFonts.Courier : StandardFonts.Helvetica;
  const font = await doc.embedFont(fontName);
  const rot = opts.rotationDeg ?? 0;
  const pages = doc.getPages(), count = pages.length;
  for (const [i, pg] of pages.entries()) {
    const { width: w, height: h } = pg.getSize();
    // On alternate mode, even (0-indexed) pages keep the alignment, odd pages mirror it.
    const align = opts.alternate && i % 2 === 1 ? (opts.align === 'left' ? 'right' : opts.align === 'right' ? 'left' : 'center') : opts.align;
    const bands: [string, number][] = [[opts.header, h - opts.marginPt], [opts.footer, opts.marginPt]];
    for (const [raw, y] of bands) {
      if (!raw) continue;
      const text = applyTokens(raw, { pageNum: i + 1, pageCount: count, fileName: opts.fileName });
      const tw = font.widthOfTextAtSize(text, opts.fontSizePt);
      const x = align === 'right' ? w - opts.marginPt - tw : align === 'left' ? opts.marginPt : (w - tw) / 2;
      pg.drawText(text, { x, y, font, size: opts.fontSizePt, color: rgb(0.1, 0.1, 0.1), ...(rot ? { rotate: degrees(rot) } : {}) });
    }
  }
  return doc.save();
}

// ── Text Watermark (proof stamp) ────────────────────────────────────────────

export interface WatermarkOptions {
  text: string;
  opacity: number;
  angleDeg: number;
  fontSizePt: number;
  color?: { r: number; g: number; b: number };   // default mid-gray
  pages?: string;                                  // default all
}

export async function addTextWatermark(bytes: Uint8Array, opts: WatermarkOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const rad = (opts.angleDeg * Math.PI) / 180;
  const c = opts.color ?? { r: 0.5, g: 0.5, b: 0.5 };
  const pages = doc.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  for (let i = 0; i < pages.length; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    const tw = font.widthOfTextAtSize(opts.text || 'PROOF', opts.fontSizePt);
    // Position the baseline so the text's midpoint lands at the page center.
    const x = w / 2 - (tw / 2) * Math.cos(rad);
    const y = h / 2 - (tw / 2) * Math.sin(rad);
    pg.drawText(opts.text || 'PROOF', {
      x, y, font, size: opts.fontSizePt,
      color: rgb(c.r, c.g, c.b), opacity: opts.opacity, rotate: degrees(opts.angleDeg),
    });
  }
  return doc.save();
}

// ── Job Slug (job-info strip) ───────────────────────────────────────────────
// Adds a thin strip along one edge stamped with job metadata (name, date, etc.).

export interface JobSlugOptions {
  text: string;
  position: 'top' | 'bottom';
  fontSizePt: number;
  fileName?: string;   // for the [file-name] token
}

export async function addJobSlug(bytes: Uint8Array, opts: JobSlugOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const font = await outDoc.embedFont(StandardFonts.Helvetica);
  const strip = opts.fontSizePt + 8;
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = srcPages[i]!.getSize();
    const pg = outDoc.addPage([w, h + strip]);
    const contentY = opts.position === 'bottom' ? strip : 0;
    pg.drawPage(embeds[i]!, { x: 0, y: contentY, width: w, height: h });
    const ty = opts.position === 'bottom' ? (strip - opts.fontSizePt) / 2 + 1 : h + (strip - opts.fontSizePt) / 2 + 1;
    const label = applyTokens(opts.text || 'Job', { pageNum: i + 1, pageCount: embeds.length, fileName: opts.fileName });
    pg.drawText(label, { x: 6, y: ty, font, size: opts.fontSizePt, color: rgb(0.25, 0.25, 0.25) });
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Collating (spine) Marks ─────────────────────────────────────────────────
// Stepped black ticks down the spine edge, one per sheet, forming a descending
// staircase so mis-gathered signatures are obvious at a glance.

export interface CollatingOptions {
  edge: 'left' | 'right';
  startOffsetPt?: number;   // first mark's distance from the top (default 20)
  markWpt?: number;         // mark width  (default 9)
  markHpt?: number;         // mark height (default 14)
  smallMarks?: boolean;     // draw marks at half height
  pagesPerSig?: number;     // pages that make up one signature (default 16)
  sigsPerSet?: number;      // staircase length before it resets/wraps (default 12)
  stepPt?: number;          // vertical distance between successive marks (default = markH)
  color?: { r: number; g: number; b: number };   // primary mark color (default black)
  color2?: { r: number; g: number; b: number };  // contrasting color for the 2nd pass
  opacity?: number;         // default 1
  pages?: string;           // which pages to mark (default all)
}

// Collating (gathering) marks live on the spine of each *signature* — one mark
// per folded section, stepped progressively down the spine so a correctly
// gathered book block shows a clean diagonal staircase. When the staircase
// reaches `sigsPerSet` it resets to the top and the next pass is drawn in a
// contrasting color so the two cycles stay distinguishable.
export async function addCollatingMarks(bytes: Uint8Array, opts: CollatingOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const startOff = opts.startOffsetPt ?? 20;
  const mw = opts.markWpt ?? 9;
  const baseH = opts.markHpt ?? 14;
  const mh = opts.smallMarks ? baseH / 2 : baseH;
  const pps = Math.max(1, Math.round(opts.pagesPerSig ?? 16));
  const sps = Math.max(1, Math.round(opts.sigsPerSet ?? 12));
  const step = opts.stepPt ?? baseH;
  const c1 = opts.color ?? { r: 0, g: 0, b: 0 };
  const c2 = opts.color2 ?? c1;
  const op = opts.opacity ?? 1;
  const sel = parsePageRange(opts.pages ?? 'all', n);
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    const sig = Math.floor(i / pps);      // which signature this page belongs to
    const slot = sig % sps;               // position within the staircase
    const pass = Math.floor(sig / sps);   // wrap pass (0,1,2…)
    const col = pass % 2 === 0 ? c1 : c2;
    const y = h - startOff - mh - slot * step;
    const x = opts.edge === 'right' ? w - mw : 0;
    pg.drawRectangle({ x, y, width: mw, height: mh, color: rgb(col.r, col.g, col.b), opacity: op });
  }
  return doc.save();
}

// ── OMR (Optical Mark Recognition) marks ────────────────────────────────────
// A row of black bars along one sheet edge that automated bindery equipment
// reads to trigger fold / collate / cut / stack operations. A program number
// (0…2^bits-1) is encoded across the data bars — MSB first — either as
// present/absent (`binary`) or long/short (`barheight`), with an always-on
// leading sync bar. Geometry follows the pdfpress panel: `widthPt` is the long
// readable bar length (perpendicular to the feed / into the page), `heightPt`
// the thin dimension along the feed, `spacingPt` the pitch between bars.
export interface OmrOptions {
  edge: 'top' | 'bottom' | 'left' | 'right';
  encoding: 'binary' | 'barheight';
  program: number;          // 0 … 2^bitCount − 1
  bitCount: number;         // 4 | 8 | 12 | 16
  repeats?: number;         // repeat the whole pattern down the track (default 1)
  widthPt?: number;         // readable bar length ⟂ to feed (default 14.17 = 5 mm)
  heightPt?: number;        // thin dimension along feed  (default 2.83 = 1 mm)
  spacingPt?: number;       // pitch between bars (default = widthPt)
  startOffsetPt?: number;   // offset along the track from the leading corner (default 40)
  edgeOffsetPt?: number;    // inward offset from the paper edge (default 8.5 = 3 mm)
  sync?: boolean;           // leading always-on sync/clock bar (default true)
  color?: { r: number; g: number; b: number };
  opacity?: number;
  pages?: string;
}

export async function addOmrMarks(bytes: Uint8Array, opts: OmrOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const bitCount = Math.max(1, Math.round(opts.bitCount || 8));
  const maxVal = Math.pow(2, bitCount) - 1;
  const prog = Math.max(0, Math.min(maxVal, Math.round(opts.program || 0)));
  const bits: number[] = [];
  for (let b = bitCount - 1; b >= 0; b--) bits.push((prog >> b) & 1);   // MSB first
  const repeats = Math.max(1, Math.round(opts.repeats ?? 1));
  const length = opts.widthPt ?? 14.17;   // long readable dimension (panel "Width")
  const thick = opts.heightPt ?? 2.83;    // thin dimension along feed (panel "Height")
  const pitch = opts.spacingPt ?? length;
  const startOff = opts.startOffsetPt ?? 40;
  const edgeOff = opts.edgeOffsetPt ?? 8.5;
  const sync = opts.sync !== false;
  const c = opts.color ?? { r: 0, g: 0, b: 0 };
  const op = opts.opacity ?? 1;
  const horiz = opts.edge === 'top' || opts.edge === 'bottom';
  const sel = parsePageRange(opts.pages ?? 'all', n);

  // slot list: optional sync (always full), then the data bits, ×repeats
  const slots: { on: boolean; full: boolean }[] = [];
  for (let r = 0; r < repeats; r++) {
    if (sync) slots.push({ on: true, full: true });
    for (const bit of bits) {
      if (opts.encoding === 'barheight') slots.push({ on: true, full: bit === 1 });
      else slots.push({ on: bit === 1, full: true });
    }
  }

  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    slots.forEach((s, k) => {
      if (!s.on) return;
      const len = s.full ? length : length * 0.45;   // readable extent (short for a 0 bar)
      const pos = startOff + k * pitch;               // position along the track
      let x: number, y: number, rw: number, rh: number;
      if (horiz) {                                    // top / bottom → track along X
        rw = thick; rh = len;
        x = pos;
        y = opts.edge === 'bottom' ? edgeOff : h - edgeOff - len;
      } else {                                        // left / right → track along Y
        rw = len; rh = thick;
        y = pos;
        x = opts.edge === 'left' ? edgeOff : w - edgeOff - len;
      }
      pg.drawRectangle({ x, y, width: rw, height: rh, color: rgb(c.r, c.g, c.b), opacity: op });
    });
  }
  return doc.save();
}

// ── Gathering marks ─────────────────────────────────────────────────────────
// The gripper-edge cousin of collating marks: one mark per *section*, stepped
// horizontally along the leading (gripper) edge instead of down the spine.
// After cutting and stacking, a correct gather shows a clean staircase across
// the stack edge. Marks sit an `edgeOffset` in from the gripper edge to clear
// the press gripper zone (10–15 mm), and reset with a contrasting color once
// the staircase reaches `sectionsPerSet`.
export interface GatheringOptions {
  edge: 'top' | 'bottom';       // gripper (leading) edge
  startOffsetPt?: number;       // first mark's distance from the left (default 18)
  edgeOffsetPt?: number;        // inward from the gripper edge (default 8)
  markWpt?: number;             // default 6
  markHpt?: number;             // default 6
  pagesPerSection?: number;     // pages that make up one section (default 16)
  sectionsPerSet?: number;      // staircase length before it resets (default 12)
  stepPt?: number;              // horizontal distance between marks (default 8)
  color?: { r: number; g: number; b: number };
  color2?: { r: number; g: number; b: number };  // contrasting color for the 2nd pass
  opacity?: number;
  pages?: string;
}

export async function addGatheringMarks(bytes: Uint8Array, opts: GatheringOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const startOff = opts.startOffsetPt ?? 18;
  const edgeOff = opts.edgeOffsetPt ?? 8;
  const mw = opts.markWpt ?? 6;
  const mh = opts.markHpt ?? 6;
  const pps = Math.max(1, Math.round(opts.pagesPerSection ?? 16));
  const sps = Math.max(1, Math.round(opts.sectionsPerSet ?? 12));
  const step = opts.stepPt ?? 8;
  const c1 = opts.color ?? { r: 0, g: 0, b: 0 };
  const c2 = opts.color2 ?? c1;
  const op = opts.opacity ?? 1;
  const sel = parsePageRange(opts.pages ?? 'all', n);
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { height: h } = pg.getSize();
    const sec = Math.floor(i / pps);      // which section this page belongs to
    const slot = sec % sps;               // position within the staircase
    const pass = Math.floor(sec / sps);   // wrap pass (0,1,2…)
    const col = pass % 2 === 0 ? c1 : c2;
    const x = startOff + slot * step;
    const y = opts.edge === 'top' ? h - edgeOff - mh : edgeOff;
    pg.drawRectangle({ x, y, width: mw, height: mh, color: rgb(col.r, col.g, col.b), opacity: op });
  }
  return doc.save();
}

// ── Folding marks ───────────────────────────────────────────────────────────
// Dashed tick guides in the trim margin at each fold position so the finisher
// knows where to fold. Supports the common brochure schemes plus a custom
// position list. Ticks are drawn at the ends of each fold line (top/bottom for
// vertical folds, left/right for horizontal); `fullLine` draws a light guide
// clear across the sheet instead.
export interface FoldMarksOptions {
  scheme: 'half' | 'letter' | 'zfold' | 'gate' | 'doubleparallel' | 'roll' | 'accordion' | 'custom';
  orientation: 'vertical' | 'horizontal';   // vertical folds divide the width
  panels?: number;            // accordion / roll panel count (default 4)
  positions?: string;         // custom: "33,66" (%) · "0.33,0.66" · "1/3,2/3"
  edge: 'top' | 'bottom' | 'both';           // which end(s) of the fold line get a tick
  markLenPt?: number;         // tick length from the edge (default 18)
  offsetPt?: number;          // gap between the paper edge and the tick (default 0)
  style: 'dashed' | 'solid' | 'dotted';
  weightPt?: number;          // line weight (default 0.75)
  fullLine?: boolean;         // guide line across the whole sheet instead of ticks
  color?: { r: number; g: number; b: number };
  pages?: string;
}

// Fold-line positions as fractions of the fold axis (0..1). `axisPt` is only
// needed for the roll fold, whose panels shrink so each tucks inside the last.
function foldFractions(opts: FoldMarksOptions, axisPt: number): number[] {
  const n = Math.max(2, Math.round(opts.panels ?? 4));
  const even = (k: number) => Array.from({ length: k - 1 }, (_, i) => (i + 1) / k);
  switch (opts.scheme) {
    case 'half': return [0.5];
    case 'letter': return [1 / 3, 2 / 3];
    case 'zfold': return [1 / 3, 2 / 3];
    case 'gate': return [0.25, 0.75];
    case 'doubleparallel': return [0.25, 0.5, 0.75];
    case 'accordion': return even(n);
    case 'roll': {
      // panels decrease outward→inner by a 1/16" (4.5 pt) tuck allowance
      const base = axisPt / n, d = 4.5;
      const widths = Array.from({ length: n }, (_, i) => base + ((n - 1 - i) - (n - 1) / 2) * d);
      const fr: number[] = []; let cum = 0;
      for (let i = 0; i < n - 1; i++) { cum += widths[i]!; fr.push(cum / axisPt); }
      return fr;
    }
    case 'custom':
      return (opts.positions ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => {
        if (s.includes('/')) { const [a, b] = s.split('/').map(Number); return (a ?? 0) / (b ?? 1); }
        const v = parseFloat(s); return isNaN(v) ? -1 : v > 1 ? v / 100 : v;   // >1 ⇒ percent
      }).filter(v => v > 0 && v < 1).sort((a, b) => a - b);
    default: return [0.5];
  }
}

export async function addFoldMarks(bytes: Uint8Array, opts: FoldMarksOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, LineCapStyle } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const len = opts.markLenPt ?? 18;
  const off = opts.offsetPt ?? 0;
  const wgt = opts.weightPt ?? 0.75;
  const c = opts.color ?? { r: 0, g: 0, b: 0 };
  const col = rgb(c.r, c.g, c.b);
  const dash = opts.style === 'dashed' ? [4, 3] : opts.style === 'dotted' ? [wgt, wgt * 2.5] : undefined;
  const cap = opts.style === 'dotted' ? LineCapStyle.Round : LineCapStyle.Butt;
  const wantLo = opts.edge === 'bottom' || opts.edge === 'both';   // bottom / left end
  const wantHi = opts.edge === 'top' || opts.edge === 'both';      // top / right end
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const vertical = opts.orientation === 'vertical';

  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    const axis = vertical ? w : h;
    const draw = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      pg.drawLine({ start: a, end: b, thickness: wgt, color: col, ...(dash ? { dashArray: dash } : {}), lineCap: cap });
    for (const f of foldFractions(opts, axis)) {
      const p = f * axis;
      if (vertical) {                                  // fold line runs top↕bottom at x=p
        if (opts.fullLine) { draw({ x: p, y: off }, { x: p, y: h - off }); continue; }
        if (wantHi) draw({ x: p, y: h - off }, { x: p, y: h - off - len });   // top tick
        if (wantLo) draw({ x: p, y: off }, { x: p, y: off + len });            // bottom tick
      } else {                                         // fold line runs left↔right at y=p
        if (opts.fullLine) { draw({ x: off, y: p }, { x: w - off, y: p }); continue; }
        if (wantHi) draw({ x: w - off, y: p }, { x: w - off - len, y: p });   // right tick
        if (wantLo) draw({ x: off, y: p }, { x: off + len, y: p });            // left tick
      }
    }
  }
  return doc.save();
}

// ── Lay marks ───────────────────────────────────────────────────────────────
// Press-sheet alignment guides for the operator: front lay at the gripper
// (leading) edge showing the feed direction, and side lay on the guide side
// for lateral registration. Marks sit an `offsetPt` in from each corner in the
// trim waste, drawn as an arrow (points into the sheet / feed direction), a
// plain line tick, or a crosshair.
export interface LayMarksOptions {
  markType: 'arrow' | 'line' | 'cross';
  edges: 'gripper' | 'sideguide' | 'both';
  gripperEdge?: 'top' | 'bottom';     // leading edge (default bottom)
  sideGuideSide: 'left' | 'right';    // operator / drive side
  sizePt?: number;          // mark size (default 14.17 = 5 mm)
  thicknessPt?: number;     // line weight (default 0.5)
  offsetPt?: number;        // inset from each corner (default 14.17)
  color?: { r: number; g: number; b: number };
  pages?: string;
}

export async function addLayMarks(bytes: Uint8Array, opts: LayMarksOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const size = opts.sizePt ?? 14.17;
  const t = opts.thicknessPt ?? 0.5;
  const o = opts.offsetPt ?? 14.17;
  const c = opts.color ?? { r: 0, g: 0, b: 0 };
  const col = rgb(c.r, c.g, c.b);
  const wantGrip = opts.edges === 'gripper' || opts.edges === 'both';
  const wantSide = opts.edges === 'sideguide' || opts.edges === 'both';
  const gripBottom = (opts.gripperEdge ?? 'bottom') === 'bottom';
  const sel = parsePageRange(opts.pages ?? 'all', n);

  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      pg.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: t, color: col });
    // one mark: anchor (x,y) with into-sheet direction (dx,dy)
    const mark = (x: number, y: number, dx: number, dy: number) => {
      if (opts.markType === 'cross') { line(x - size / 2, y, x + size / 2, y); line(x, y - size / 2, x, y + size / 2); return; }
      const tx = x + dx * size, ty = y + dy * size;
      line(x, y, tx, ty);                                   // shaft (line + arrow)
      if (opts.markType === 'arrow') {
        const hl = size * 0.4, px = -dy, py = dx;           // perpendicular for the head
        line(tx, ty, tx - dx * hl + px * hl * 0.6, ty - dy * hl + py * hl * 0.6);
        line(tx, ty, tx - dx * hl - px * hl * 0.6, ty - dy * hl - py * hl * 0.6);
      }
    };
    if (wantGrip) {                                          // two front-lay marks on the gripper edge
      const gy = gripBottom ? o : h - o, gdy = gripBottom ? 1 : -1;
      mark(o, gy, 0, gdy); mark(w - o, gy, 0, gdy);
    }
    if (wantSide) {                                          // two side-lay marks on the guide side
      const sx = opts.sideGuideSide === 'left' ? o : w - o, sdx = opts.sideGuideSide === 'left' ? 1 : -1;
      mark(sx, o, sdx, 0); mark(sx, h - o, sdx, 0);
    }
  }
  return doc.save();
}

// ── Preflight (inspection, non-destructive) ─────────────────────────────────

export interface PreflightReport {
  pages: number;
  uniformSize: boolean;
  widthIn: number;
  heightIn: number;
  boxes: { media: string; trim: string; bleed: string; crop: string };
  fonts: { name: string; embedded: boolean }[];
  colorSpaces: string[];       // e.g. DeviceRGB, DeviceCMYK, DeviceGray, ICCBased, Separation
  images: number;
  minImagePx: number | null;   // smallest image's shorter pixel edge
  annotations: number;
  embeddedFiles: number;
  hasJavaScript: boolean;
  hasLayers: boolean;
  warnings: string[];
}

export async function preflight(bytes: Uint8Array): Promise<PreflightReport> {
  const { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFArray } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const warnings: string[] = [];
  if (!pages.length) warnings.push('Document has no pages.');
  const first = pages[0]?.getSize() ?? { width: 0, height: 0 };
  const uniformSize = pages.every(p => { const s = p.getSize(); return Math.abs(s.width - first.width) < 1 && Math.abs(s.height - first.height) < 1; });
  if (!uniformSize) warnings.push('Pages are not all the same size — imposition may misalign.');
  if (first.width / PT < 1 || first.height / PT < 1) warnings.push('Page size looks unusually small.');
  const boxStr = (b: { width: number; height: number }) => `${(b.width / PT).toFixed(2)}×${(b.height / PT).toFixed(2)} in`;
  const p0 = pages[0];
  const boxes = p0
    ? { media: boxStr(p0.getMediaBox()), trim: boxStr(p0.getTrimBox()), bleed: boxStr(p0.getBleedBox()), crop: boxStr(p0.getCropBox()) }
    : { media: '—', trim: '—', bleed: '—', crop: '—' };

  // Deep introspection over the whole object graph.
  const fonts: { name: string; embedded: boolean }[] = [];
  const fontSeen = new Set<string>();
  const colorSpaces = new Set<string>();
  let images = 0, minImagePx: number | null = null, annotations = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nm = (v: any) => (v instanceof PDFName ? v.asString().replace(/^\//, '') : '');
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (!dict) continue;
    const type = nm(dict.get(PDFName.of('Type')));
    const sub = nm(dict.get(PDFName.of('Subtype')));
    if (type === 'Font') {
      const base = nm(dict.get(PDFName.of('BaseFont'))) || '(unnamed)';
      const fd = dict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      const embedded = !!fd && (!!fd.get(PDFName.of('FontFile')) || !!fd.get(PDFName.of('FontFile2')) || !!fd.get(PDFName.of('FontFile3')));
      if (!fontSeen.has(base)) { fontSeen.add(base); fonts.push({ name: base.replace(/^[A-Z]{6}\+/, ''), embedded }); }
    }
    if (sub === 'Image') {
      images++;
      const w = Number((dict.get(PDFName.of('Width')) as any)?.asNumber?.() ?? 0);
      const h = Number((dict.get(PDFName.of('Height')) as any)?.asNumber?.() ?? 0);
      const edge = Math.min(w, h);
      if (edge > 0 && (minImagePx === null || edge < minImagePx)) minImagePx = edge;
      const cs = dict.get(PDFName.of('ColorSpace'));
      if (cs instanceof PDFName) colorSpaces.add(nm(cs));
      else if (cs instanceof PDFArray && cs.get(0) instanceof PDFName) colorSpaces.add(nm(cs.get(0)));
    }
    // Resources /ColorSpace dictionaries
    const res = dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? (type === '' && sub === '' ? dict.lookupMaybe(PDFName.of('ColorSpace'), PDFDict) : undefined);
    const csd = res?.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
    if (csd) for (const [, v] of csd.entries()) { const r = doc.context.lookupMaybe(v, PDFArray); if (r && r.get(0) instanceof PDFName) colorSpaces.add(nm(r.get(0))); }
  }
  // Count only annotations actually referenced by a page (what will print).
  for (const pg of pages) { const a = pg.node.lookupMaybe(PDFName.of('Annots'), PDFArray); if (a) annotations += a.size(); }

  const cat = doc.catalog;
  const names = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  const embeddedFiles = (() => { const ef = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict); const arr = ef?.lookupMaybe(PDFName.of('Names'), PDFArray); return arr ? Math.floor(arr.size() / 2) : 0; })();
  const hasJavaScript = !!names?.get(PDFName.of('JavaScript')) || !!cat.get(PDFName.of('OpenAction'));
  const hasLayers = !!cat.get(PDFName.of('OCProperties'));

  if (fonts.some(f => !f.embedded)) warnings.push(`Non-embedded font(s): ${fonts.filter(f => !f.embedded).map(f => f.name).join(', ')} — may substitute on the RIP.`);
  if (colorSpaces.has('DeviceRGB')) warnings.push('RGB content present — convert to CMYK for offset/press output.');
  if (minImagePx !== null && minImagePx < 150) warnings.push(`Low-resolution image detected (${minImagePx}px on the short edge).`);
  if (hasJavaScript) warnings.push('Document contains JavaScript — strip it for press delivery.');
  if (embeddedFiles > 0) warnings.push(`${embeddedFiles} embedded file(s) — remove before press.`);

  return {
    pages: pages.length, uniformSize,
    widthIn: Math.round((first.width / PT) * 1000) / 1000,
    heightIn: Math.round((first.height / PT) * 1000) / 1000,
    boxes, fonts, colorSpaces: [...colorSpaces], images, minImagePx, annotations, embeddedFiles, hasJavaScript, hasLayers, warnings,
  };
}

// Doable prepress cleanup (the client-side subset of a Ghostscript pass):
// rebuild + drop embedded files, layers (OCG), annotations, JavaScript, metadata.
export interface PreflightCleanOptions {
  deleteEmbeddedFiles?: boolean;
  flattenLayers?: boolean;
  removeAnnotations?: boolean;
  removeJavaScript?: boolean;
  stripMetadata?: boolean;
  pages?: string;
}
export async function preflightClean(bytes: Uint8Array, opts: PreflightCleanOptions): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFDict } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, src.getPageIndices());
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  pages.forEach((p, i) => {
    out.addPage(p);
    if (!sel.has(i + 1)) return;
    if (opts.removeAnnotations) p.node.delete(PDFName.of('Annots'));
    if (opts.removeJavaScript) p.node.delete(PDFName.of('AA'));
  });
  const cat = out.catalog;
  if (opts.flattenLayers) cat.delete(PDFName.of('OCProperties'));
  const nd = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (nd) {
    if (opts.deleteEmbeddedFiles) nd.delete(PDFName.of('EmbeddedFiles'));
    if (opts.removeJavaScript) nd.delete(PDFName.of('JavaScript'));
  }
  if (opts.removeJavaScript) cat.delete(PDFName.of('OpenAction'));
  if (opts.stripMetadata) { out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setKeywords([]); out.setProducer(''); out.setCreator(''); try { cat.delete(PDFName.of('Metadata')); } catch { /* none */ } }
  return out.save({ useObjectStreams: true });
}

// ── Gang-sheet production plan (sheet counts incl. makeready + spoilage) ─────
export interface GangPlan {
  itemsPerSheet: number;
  setsPerSheet: number;
  runSheets: number;
  makereadySheets: number;
  spoilageSheets: number;
  totalSheets: number;
}
export function computeGangPlan(distinctItems: number, itemsPerSheet: number, quantity: number, makeready = 0, spoilagePct = 0): GangPlan {
  const di = Math.max(1, Math.floor(distinctItems));
  const ips = Math.max(1, Math.floor(itemsPerSheet));
  const setsPerSheet = Math.max(1, Math.floor(ips / di));
  const runSheets = Math.max(1, Math.ceil(Math.max(1, quantity) / setsPerSheet));
  const makereadySheets = Math.max(0, Math.round(makeready));
  const spoilageSheets = Math.ceil(runSheets * Math.max(0, spoilagePct) / 100);
  return { itemsPerSheet: ips, setsPerSheet, runSheets, makereadySheets, spoilageSheets, totalSheets: runSheets + makereadySheets + spoilageSheets };
}

// ── Edit PDF (page-level editing operations) ────────────────────────────────
export type EditOp =
  | { type: 'text'; page: number; xPt: number; yPt: number; text: string; sizePt?: number; color?: { r: number; g: number; b: number }; font?: 'helvetica' | 'times' | 'courier' }
  | { type: 'box'; page: number; xPt: number; yPt: number; wPt: number; hPt: number; fill?: boolean; color?: { r: number; g: number; b: number }; opacity?: number }
  | { type: 'redact'; page: number; xPt: number; yPt: number; wPt: number; hPt: number }
  | { type: 'line'; page: number; x1: number; y1: number; x2: number; y2: number; thicknessPt?: number; color?: { r: number; g: number; b: number } }
  | { type: 'rotate'; page: number; angleDeg: number }
  | { type: 'delete'; pages: string };

export async function editPdf(bytes: Uint8Array, ops: EditOp[]): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const fonts = {
    helvetica: await doc.embedFont(StandardFonts.Helvetica),
    times: await doc.embedFont(StandardFonts.TimesRoman),
    courier: await doc.embedFont(StandardFonts.Courier),
  };
  // draw / rotate ops first (page indices still valid), deletes last
  for (const op of ops) {
    if (op.type === 'delete') continue;
    const pg = doc.getPage(op.page - 1);
    if (!pg) continue;
    if (op.type === 'text') pg.drawText(op.text || '', { x: op.xPt, y: op.yPt, size: op.sizePt ?? 12, font: fonts[op.font ?? 'helvetica'], color: rgb(op.color?.r ?? 0, op.color?.g ?? 0, op.color?.b ?? 0) });
    else if (op.type === 'box') { const c = op.color ?? { r: 0, g: 0, b: 0 }; pg.drawRectangle({ x: op.xPt, y: op.yPt, width: op.wPt, height: op.hPt, ...(op.fill === false ? { borderColor: rgb(c.r, c.g, c.b), borderWidth: 1 } : { color: rgb(c.r, c.g, c.b) }), opacity: op.opacity ?? 1 }); }
    else if (op.type === 'redact') pg.drawRectangle({ x: op.xPt, y: op.yPt, width: op.wPt, height: op.hPt, color: rgb(0, 0, 0) });
    else if (op.type === 'line') pg.drawLine({ start: { x: op.x1, y: op.y1 }, end: { x: op.x2, y: op.y2 }, thickness: op.thicknessPt ?? 1, color: rgb(op.color?.r ?? 0, op.color?.g ?? 0, op.color?.b ?? 0) });
    else if (op.type === 'rotate') pg.setRotation(degrees((((pg.getRotation().angle + op.angleDeg) % 360) + 360) % 360));
  }
  const n = doc.getPageCount();
  const toRemove = new Set<number>();
  for (const op of ops) if (op.type === 'delete') for (const p of parsePageRange(op.pages, n)) toRemove.add(p - 1);
  [...toRemove].sort((a, b) => b - a).forEach(i => { if (doc.getPageCount() > 1) doc.removePage(i); });
  return doc.save();
}

// ── JDF / CIP4 export (Product-intent job ticket) ───────────────────────────
export interface JdfOptions {
  jobName: string;
  jobId?: string;
  productType?: string;       // e.g. Book, Brochure, BusinessCard, Flyer
  quantity: number;
  widthPt: number;            // finished trim size
  heightPt: number;
  pages?: number;
  sides?: 'OneSided' | 'TwoSidedFlipY' | 'TwoSidedFlipX';
  mediaWidthPt?: number;      // press-sheet / media size
  mediaHeightPt?: number;
  mediaType?: string;         // Paper, Board…
  binding?: 'None' | 'SaddleStitch' | 'PerfectBound' | 'CaseBound' | 'WireO' | 'Coil';
}

const xesc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f2 = (v: number) => v.toFixed(2);

// A well-formed CIP4 JDF 1.4 Product node with layout / media / binding intents.
// Intent-level (not a full imposition RunList) — captures the job spec a MIS /
// CIP4 tool reads to schedule the job.
export function exportJdf(opts: JdfOptions): Uint8Array {
  const id = opts.jobId || ('J' + Math.abs(hashStr(opts.jobName)).toString(36).toUpperCase());
  const name = xesc(opts.jobName || 'Untitled Job');
  const prod = xesc(opts.productType || 'Unknown');
  const sides = opts.sides || 'TwoSidedFlipY';
  const bind = opts.binding && opts.binding !== 'None' ? `\n      <BindingIntent Class="Intent" Status="Available">\n        <BindingType DataType="EnumerationSpan" Preferred="${opts.binding}"/>\n      </BindingIntent>` : '';
  const mediaW = opts.mediaWidthPt ?? opts.widthPt, mediaH = opts.mediaHeightPt ?? opts.heightPt;
  const xml =
`<?xml version="1.0" encoding="UTF-8"?>
<JDF xmlns="http://www.CIP4.org/JDFSchema_1_1" ID="${id}" Type="Product" JobID="${id}"
     Status="Waiting" Version="1.4" DescriptiveName="${name}" JobPartID="root"
     Agent="Printing Comics Imposition Toolkit" AgentVersion="1.2">
  <ResourcePool>
    <LayoutIntent ID="LI1" Class="Intent" Status="Available">
      <Dimensions DataType="ShapeSpan" Preferred="${f2(opts.widthPt)} ${f2(opts.heightPt)}"/>
      <Sides DataType="EnumerationSpan" Preferred="${sides}"/>
      <Pages DataType="IntegerSpan" Preferred="${opts.pages ?? 1}"/>
    </LayoutIntent>
    <MediaIntent ID="MI1" Class="Intent" Status="Available">
      <Dimensions DataType="ShapeSpan" Preferred="${f2(mediaW)} ${f2(mediaH)}"/>
      <MediaType DataType="EnumerationSpan" Preferred="${xesc(opts.mediaType || 'Paper')}"/>
    </MediaIntent>${bind}
    <ProductionIntent ID="PI1" Class="Intent" Status="Available">
      <PrintProcess DataType="NameSpan" Preferred="Digital"/>
    </ProductionIntent>
    <Component ID="COMP1" Class="Quantity" Status="Unavailable" ComponentType="FinalProduct"
               DescriptiveName="${name}" Amount="${Math.max(1, Math.round(opts.quantity))}"/>
  </ResourcePool>
  <ResourceLinkPool>
    <LayoutIntentLink rRef="LI1" Usage="Input"/>
    <MediaIntentLink rRef="MI1" Usage="Input"/>${opts.binding && opts.binding !== 'None' ? '\n    <BindingIntentLink rRef="BI1" Usage="Input"/>' : ''}
    <ComponentLink rRef="COMP1" Usage="Output" Amount="${Math.max(1, Math.round(opts.quantity))}"/>
  </ResourceLinkPool>
  <Comment Name="ProductType">${prod}</Comment>
</JDF>
`;
  return new TextEncoder().encode(xml);
}
function hashStr(s: string): number { let h = 0; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; } return h; }

// ── PDF Tools / Optimizer (optimize · decrypt · repair) ─────────────────────
// pdf-lib can rebuild + write object streams (smaller), and strip encryption on
// re-save. It cannot *write* encryption or true linearisation — those are
// surfaced honestly in the UI as unavailable client-side.
export interface OptimizeOptions {
  objectStreams?: boolean;   // pack objects into streams (smaller output)
  removeUnused?: boolean;    // rebuild into a fresh doc (drops orphaned objects)
  pages?: string;            // (kept for parity; optimize is whole-document)
}
export async function optimizePdf(bytes: Uint8Array, opts: OptimizeOptions = {}): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (opts.removeUnused !== false) {
    const out = await PDFDocument.create();
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const p of pages) out.addPage(p);
    return out.save({ useObjectStreams: opts.objectStreams !== false });
  }
  return src.save({ useObjectStreams: opts.objectStreams !== false });
}
// Strip encryption / password protection by loading (bypassing) and re-saving.
export async function decryptPdf(bytes: Uint8Array): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.save();
}

// ── Layers (Optional Content Groups) ────────────────────────────────────────
// Read the PDF's named OCG layers and force each one visible / hidden via the
// default configuration's /ON and /OFF arrays.
export interface PdfLayer { name: string; forcedOn: boolean; forcedOff: boolean; }

export async function readLayers(bytes: Uint8Array): Promise<PdfLayer[]> {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const ocp = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  if (!ocp) return [];
  const ocgs = ocp.lookupMaybe(PDFName.of('OCGs'), PDFArray);
  if (!ocgs) return [];
  const d = ocp.lookupMaybe(PDFName.of('D'), PDFDict);
  const refsIn = (key: string) => { const a = d?.lookupMaybe(PDFName.of(key), PDFArray); const set = new Set<string>(); if (a) for (let i = 0; i < a.size(); i++) { const r = a.get(i); set.add(r.toString()); } return set; };
  const onSet = refsIn('ON'), offSet = refsIn('OFF');
  const out: PdfLayer[] = [];
  for (let i = 0; i < ocgs.size(); i++) {
    const ref = ocgs.get(i);
    const g = doc.context.lookupMaybe(ref, PDFDict);
    if (!g) continue;
    const nmObj = g.get(PDFName.of('Name'));
    const name = nmObj instanceof PDFString || nmObj instanceof PDFHexString ? nmObj.decodeText() : '(unnamed)';
    out.push({ name, forcedOn: onSet.has(ref.toString()), forcedOff: offSet.has(ref.toString()) });
  }
  return out;
}

export interface LayerState { name: string; state: 'on' | 'off' | 'default'; }
export async function setLayers(bytes: Uint8Array, states: LayerState[]): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const ctx = doc.context;
  const ocp = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  if (!ocp) return doc.save();
  const ocgs = ocp.lookupMaybe(PDFName.of('OCGs'), PDFArray);
  let d = ocp.lookupMaybe(PDFName.of('D'), PDFDict);
  if (!d) { d = ctx.obj({}); ocp.set(PDFName.of('D'), d); }
  const ensureArr = (key: string) => { let a = d!.lookupMaybe(PDFName.of(key), PDFArray); if (!a) { a = ctx.obj([]); d!.set(PDFName.of(key), a); } return a; };
  const onArr = ensureArr('ON'), offArr = ensureArr('OFF');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drop = (arr: any, refStr: string) => { for (let i = arr.size() - 1; i >= 0; i--) if (arr.get(i).toString() === refStr) arr.remove(i); };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nameToRef = new Map<string, any>();
  if (ocgs) for (let i = 0; i < ocgs.size(); i++) { const ref = ocgs.get(i); const g = ctx.lookupMaybe(ref, PDFDict); const nmObj = g?.get(PDFName.of('Name')); const nm = nmObj instanceof PDFString || nmObj instanceof PDFHexString ? nmObj.decodeText() : ''; if (nm) nameToRef.set(nm, ref); }
  for (const st of states) {
    const ref = nameToRef.get(st.name); if (!ref) continue;
    const rs = ref.toString();
    drop(onArr, rs); drop(offArr, rs);
    if (st.state === 'on') onArr.push(ref);
    else if (st.state === 'off') offArr.push(ref);
  }
  return doc.save();
}

// ── Custom Impose (Expert Grid): manual per-cell placement ──────────────────
export interface CustomCell { page: number | null; rotation?: 0 | 90 | 180 | 270; }
export interface CustomImposeOptions {
  cols: number; rows: number;
  sheetWIn: number; sheetHIn: number;
  sheets: (CustomCell | null)[][];   // sheets[s] = flat array of cols*rows cells (row-major, top-left first)
  gutterIn?: number; marginIn?: number;
  addMarks?: boolean;
}

export async function imposeCustomGrid(bytes: Uint8Array, opts: CustomImposeOptions): Promise<Uint8Array> {
  const { PDFDocument, degrees, rgb } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcCount = src.getPageCount();
  const out = await PDFDocument.create();
  const embeds = await out.embedPages(src.getPages());
  const cols = Math.max(1, Math.floor(opts.cols)), rows = Math.max(1, Math.floor(opts.rows));
  const SW = opts.sheetWIn * PT, SH = opts.sheetHIn * PT;
  const margin = (opts.marginIn ?? 0.25) * PT, gutter = (opts.gutterIn ?? 0) * PT;
  const cw = (SW - 2 * margin - (cols - 1) * gutter) / cols;
  const ch = (SH - 2 * margin - (rows - 1) * gutter) / rows;
  for (const sheet of opts.sheets) {
    const pg = out.addPage([SW, SH]);
    for (let idx = 0; idx < cols * rows; idx++) {
      const cell = sheet[idx];
      if (!cell || cell.page == null || cell.page < 1 || cell.page > srcCount) continue;
      const c = idx % cols, r = Math.floor(idx / cols);
      const cx = margin + c * (cw + gutter), cy = SH - margin - (r + 1) * ch - r * gutter;   // row 0 = top
      const emb = embeds[cell.page - 1]!;
      const rot = ((cell.rotation ?? 0) % 360) as 0 | 90 | 180 | 270;
      // fit the (possibly rotated) source into the cell, centered
      const sw = emb.width, sh = emb.height;
      const rotated = rot === 90 || rot === 270;
      const fitW = rotated ? sh : sw, fitH = rotated ? sw : sh;
      const scale = Math.min(cw / fitW, ch / fitH);
      const dw = fitW * scale, dh = fitH * scale;
      const ox = cx + (cw - dw) / 2, oy = cy + (ch - dh) / 2;
      // drawPage rotates about its origin; offset so the rotated box lands at (ox,oy)
      let px = ox, py = oy;
      if (rot === 90) { px = ox + dw; }
      else if (rot === 180) { px = ox + dw; py = oy + dh; }
      else if (rot === 270) { py = oy + dh; }
      pg.drawPage(emb, { x: px, y: py, xScale: scale, yScale: scale, rotate: degrees(rot) });
      if (opts.addMarks) {
        const m = 6, blk = rgb(0, 0, 0);
        for (const [mx, my, dx, dy] of [[cx, cy, -1, -1], [cx + cw, cy, 1, -1], [cx, cy + ch, -1, 1], [cx + cw, cy + ch, 1, 1]] as [number, number, number, number][]) {
          pg.drawLine({ start: { x: mx, y: my }, end: { x: mx + dx * m, y: my }, thickness: 0.5, color: blk });
          pg.drawLine({ start: { x: mx, y: my }, end: { x: mx, y: my + dy * m }, thickness: 0.5, color: blk });
        }
      }
    }
  }
  return out.save();
}

// ── Dieline generator (folding carton + presentation folder) ────────────────
// Draws a real box net: cut lines (solid), fold/crease lines (dashed), glue
// tabs and flaps, sized from dimensions. Output is a single flat sheet ready to
// print, cut and fold. No source PDF required.

export interface DielineOptions {
  kind: 'ste' | 'folder';   // straight-tuck-end carton | presentation folder
  widthIn: number;          // front panel width (W)
  heightIn: number;         // panel height (H)
  depthIn: number;          // side depth (D)
  glueIn: number;           // glue-flap width
  marginIn: number;         // sheet margin around the net
}

export async function makeDieline(opts: DielineOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const CUT = rgb(0.85, 0.11, 0.14);     // solid = cut / trim
  const CREASE = rgb(0.15, 0.4, 0.9);    // dashed = fold / crease
  const GLUE = rgb(0.6, 0.6, 0.62);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const W = opts.widthIn * PT, H = opts.heightIn * PT, D = opts.depthIn * PT;
  const g = opts.glueIn * PT, m = opts.marginIn * PT;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let page: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cut = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 1, color: CUT });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const crease = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.75, color: CREASE, dashArray: [4, 3] });
  const poly = (pts: [number, number][]) => { for (let i = 0; i < pts.length - 1; i++) cut(pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1]); };

  function legend(pw: number) {
    page.drawLine({ start: { x: m, y: 18 }, end: { x: m + 22, y: 18 }, thickness: 1, color: CUT });
    page.drawText('Cut', { x: m + 28, y: 15, font, size: 8, color: rgb(0.3, 0.3, 0.3) });
    page.drawLine({ start: { x: m + 70, y: 18 }, end: { x: m + 92, y: 18 }, thickness: 0.75, color: CREASE, dashArray: [4, 3] });
    page.drawText('Fold / crease', { x: m + 98, y: 15, font, size: 8, color: rgb(0.3, 0.3, 0.3) });
    page.drawText(`${opts.widthIn}×${opts.heightIn}×${opts.depthIn}"`, { x: pw - m - 70, y: 15, font, size: 8, color: rgb(0.3, 0.3, 0.3) });
  }

  if (opts.kind === 'ste') {
    // Straight-tuck-end carton: [glue | front | side | back | side], tuck flaps
    // on the front (top+bottom), dust flaps on the sides.
    const tuckH = D * 0.82, dustH = D * 0.72;
    const netW = g + 2 * W + 2 * D, netH = H + 2 * tuckH;
    const pw = netW + 2 * m, ph = netH + 2 * m;
    page = doc.addPage([pw, ph]);
    const ox = m, oy = m;
    const yB = oy + tuckH, yT = yB + H;
    const x0 = ox, x1 = x0 + g, x2 = x1 + W, x3 = x2 + D, x4 = x3 + W, x5 = x4 + D;
    const ins = Math.min(W, D) * 0.14;

    // Vertical creases between panels
    for (const x of [x1, x2, x3, x4]) crease(x, yB, x, yT);
    // Body outer verticals (cut)
    cut(x0, yB, x0, yT); cut(x5, yB, x5, yT);
    // Body top & bottom edges: crease under flaps (front, sides), cut elsewhere (glue, back)
    for (const [xa, xb, isFlap] of [[x0, x1, false], [x1, x2, true], [x2, x3, true], [x3, x4, false], [x4, x5, true]] as [number, number, boolean][]) {
      (isFlap ? crease : cut)(xa, yT, xb, yT);
      (isFlap ? crease : cut)(xa, yB, xb, yB);
    }
    // Front tuck flaps (top + bottom) — trapezoid
    poly([[x1, yT], [x1 + ins, yT + tuckH], [x2 - ins, yT + tuckH], [x2, yT]]);
    poly([[x1, yB], [x1 + ins, yB - tuckH], [x2 - ins, yB - tuckH], [x2, yB]]);
    // Side dust flaps (top + bottom on both sides)
    for (const [xa, xb] of [[x2, x3], [x4, x5]] as [number, number][]) {
      poly([[xa, yT], [xa + ins, yT + dustH], [xb - ins, yT + dustH], [xb, yT]]);
      poly([[xa, yB], [xa + ins, yB - dustH], [xb - ins, yB - dustH], [xb, yB]]);
    }
    // Glue flap (left, tapered) + hatch
    poly([[x1, yB], [x0 + g * 0.35, yB + g * 0.2], [x0 + g * 0.35, yT - g * 0.2], [x1, yT]]);
    for (let yy = yB + 6; yy < yT - 6; yy += 7) page.drawLine({ start: { x: x0 + g * 0.4, y: yy }, end: { x: x1 - 3, y: yy + 4 }, thickness: 0.4, color: GLUE });
    page.drawText('GLUE', { x: x0 + g * 0.42, y: (yB + yT) / 2, font, size: 7, color: GLUE, rotate: degrees(90) });
    legend(pw);
  } else {
    // Presentation folder: back + front panels (spine crease), bottom pocket
    // flaps that fold up, with side glue tabs.
    const pocket = H * 0.38, tab = D > 0 ? Math.max(D, 24) : 24;
    const netW = 2 * W + tab, netH = H + pocket;
    const pw = netW + 2 * m, ph = netH + 2 * m;
    page = doc.addPage([pw, ph]);
    const ox = m, oy = m;
    const yB = oy + pocket, yT = yB + H;
    const xL = ox, xM = ox + W, xR = ox + 2 * W, xTab = xR + tab;

    // Outer verticals
    cut(xL, yB, xL, yT);                 // left edge
    // Spine crease between back|front
    crease(xM, yB, xM, yT);
    // Right side glue tab crease + cut
    crease(xR, yB, xR, yT);
    poly([[xR, yB], [xTab, yB + tab * 0.4], [xTab, yT - tab * 0.4], [xR, yT]]);
    // Top edge (cut across both panels)
    cut(xL, yT, xR, yT);
    // Body bottom edge = crease where pockets fold up
    crease(xL, yB, xR, yB);
    // Pocket flaps (fold up) below both panels
    for (const [xa, xb] of [[xL, xM], [xM, xR]] as [number, number][]) {
      poly([[xa, yB], [xa, yB - pocket], [xb, yB - pocket], [xb, yB]]);
      // pocket side glue tabs
      crease(xa, yB - pocket, xa, yB); crease(xb, yB - pocket, xb, yB);
    }
    page.drawText('Fold up + glue pockets', { x: xL + 6, y: oy + 4, font, size: 7, color: GLUE });
    legend(pw);
  }

  return doc.save();
}

// ── CSV data-merge (variable data) ──────────────────────────────────────────
// Parse a CSV and impose one personalized cell per record — names, codes,
// vouchers, badges — n-up across sheets, with an optional running number.

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

export interface DataMergeOptions {
  cols: number;
  rows: number;
  sheetWIn: number;
  sheetHIn: number;
  marginIn: number;
  gutterIn: number;
  fontSizePt: number;
  showBorder: boolean;
  autoNumber: boolean;
  startNumber: number;
  numberPrefix: string;
  numberPad: number;
  addMarks: boolean;
  markLenIn: number;
  markOffIn: number;
  centerMarks?: boolean;
  markWeightPt?: number;
  qrColumn: string;   // header name to encode as a barcode ('' = none)
  qrSizePt: number;
  symbology?: 'qr' | 'code128' | 'ean13';   // default 'qr'
}

export interface DataMergeResult { pdf: Uint8Array; records: number; columns: string[]; }

// Draw a scannable QR code (via qrcode-generator) at (x,y) with side `size`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawQrCode(page: any, rgb: any, qrcode: any, text: string, x: number, y: number, size: number) {
  const qr = qrcode(0, 'M');
  qr.addData(text || ' ');
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 2, total = n + quiet * 2, cell = size / total;
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  const black = rgb(0, 0, 0);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    const mx = x + (quiet + c) * cell;
    const my = y + size - (quiet + r + 1) * cell;
    page.drawRectangle({ x: mx, y: my, width: cell + 0.3, height: cell + 0.3, color: black });
  }
}

// ── Linear barcodes: Code 128 (B) + EAN-13 ──────────────────────────────────
const C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];

// Draw a bar pattern (string of module widths, first is a bar) into [x,x+w].
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawBars(page: any, rgb: any, pattern: string, x: number, y: number, w: number, h: number) {
  const total = pattern.split('').reduce((a, d) => a + +d, 0);
  const mod = w / total; let cx = x; let bar = true;
  const black = rgb(0, 0, 0);
  page.drawRectangle({ x, y, width: w, height: h, color: rgb(1, 1, 1) });
  for (const d of pattern) { const ww = +d * mod; if (bar) page.drawRectangle({ x: cx, y, width: ww, height: h, color: black }); cx += ww; bar = !bar; }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawCode128(page: any, rgb: any, text: string, x: number, y: number, w: number, h: number) {
  const data = (text || ' ').replace(/[^\x20-\x7e]/g, '');
  const vals = [104]; // Start B
  for (const ch of data) vals.push(ch.charCodeAt(0) - 32);
  let sum = 104; for (let i = 1; i < vals.length; i++) sum += vals[i]! * i;
  vals.push(sum % 103); vals.push(106); // checksum + stop
  const pattern = vals.map(v => C128[v]!).join('');
  drawBars(page, rgb, pattern, x, y, w, h);
}
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawEan13(page: any, rgb: any, text: string, x: number, y: number, w: number, h: number) {
  let d = (text || '').replace(/\D/g, '').slice(0, 13);
  while (d.length < 12) d = '0' + d;
  if (d.length === 12) { // append check digit
    let s = 0; for (let i = 0; i < 12; i++) s += (+d[i]!) * (i % 2 ? 3 : 1);
    d += String((10 - (s % 10)) % 10);
  }
  const first = +d[0]!, parity = EAN_PARITY[first]!;
  let bits = '101'; // start guard
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[+d[i]!];
  bits += '01010'; // center guard
  for (let i = 7; i <= 12; i++) bits += EAN_R[+d[i]!];
  bits += '101'; // end guard
  const mod = w / bits.length; const black = rgb(0, 0, 0);
  page.drawRectangle({ x, y, width: w, height: h, color: rgb(1, 1, 1) });
  for (let i = 0; i < bits.length; i++) if (bits[i] === '1') page.drawRectangle({ x: x + i * mod, y, width: mod + 0.2, height: h, color: black });
}
// Unified barcode dispatcher. qrcode is only needed for the 'qr' symbology.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawBarcode(page: any, rgb: any, qrcode: any, symbology: string, text: string, x: number, y: number, w: number, h: number) {
  if (symbology === 'code128') drawCode128(page, rgb, text, x, y, w, h);
  else if (symbology === 'ean13') drawEan13(page, rgb, text, x, y, w, h);
  else if (symbology === 'datamatrix') { const dm = encodeDataMatrix(text); const cell = Math.min(w, h) / (dm.size + 4); drawModuleGrid(page, rgb, dm.matrix, x, y, cell, 2); }
  else drawQrCode(page, rgb, qrcode, text, x, y, Math.min(w, h));
}

// ── DataMatrix (ECC200) ─────────────────────────────────────────────────────
// GF(256) with primitive polynomial 0x12d, Reed-Solomon (first consecutive
// root α¹), ASCII encodation and the ISO/IEC 16022 Annex F module placement.
// Square symbols 10×10 … 26×26 (single data region).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x12d; } for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!; })();
const gfMul = (a: number, b: number) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;

// Reed-Solomon check words for DataMatrix (generator roots α¹…α^nc).
function dmReedSolomon(data: number[], nc: number): number[] {
  const gen = new Array(nc + 1).fill(0); gen[0] = 1;
  for (let i = 1; i <= nc; i++) { gen[i] = 1; for (let j = i - 1; j > 0; j--) gen[j] = gen[j - 1] ^ gfMul(gen[j]!, GF_EXP[i]!); gen[0] = gfMul(gen[0]!, GF_EXP[i]!); }
  const ecc = new Array(nc).fill(0);
  for (const d of data) {
    const k = d ^ ecc[0];
    for (let j = 0; j < nc - 1; j++) ecc[j] = ecc[j + 1]! ^ gfMul(k, gen[nc - 1 - j]!);
    ecc[nc - 1] = gfMul(k, gen[0]!);
  }
  return ecc;
}

// ASCII encodation (digit pairs → 130+, byte → +1, extended → upper-shift).
function dmEncodeAscii(text: string): number[] {
  const b = Array.from(text, c => c.charCodeAt(0) & 0xff);
  const cw: number[] = [];
  for (let i = 0; i < b.length;) {
    const c = b[i]!;
    if (c >= 48 && c <= 57 && i + 1 < b.length && b[i + 1]! >= 48 && b[i + 1]! <= 57) { cw.push((c - 48) * 10 + (b[i + 1]! - 48) + 130); i += 2; }
    else if (c < 128) { cw.push(c + 1); i++; }
    else { cw.push(235); cw.push(c - 128 + 1); i++; }
  }
  return cw;
}

const DM_SIZES = [[10, 3, 5], [12, 5, 7], [14, 8, 10], [16, 12, 12], [18, 18, 14], [20, 22, 18], [22, 30, 20], [24, 36, 24], [26, 44, 28]];

// ISO 16022 Annex F placement: fill an nrow×ncol mapping matrix with the bit
// index (codeword*8 + bit) at each cell.
function dmPlacement(nrow: number, ncol: number): Int32Array {
  const arr = new Int32Array(nrow * ncol).fill(-1);
  const mod = (r: number, c: number, chr: number, bit: number) => {
    if (r < 0) { r += nrow; c += 4 - ((nrow + 4) % 8); }
    if (c < 0) { c += ncol; r += 4 - ((ncol + 4) % 8); }
    arr[r * ncol + c] = chr * 8 + bit;
  };
  const utah = (r: number, c: number, chr: number) => { mod(r - 2, c - 2, chr, 0); mod(r - 2, c - 1, chr, 1); mod(r - 1, c - 2, chr, 2); mod(r - 1, c - 1, chr, 3); mod(r - 1, c, chr, 4); mod(r, c - 2, chr, 5); mod(r, c - 1, chr, 6); mod(r, c, chr, 7); };
  const c1 = (chr: number) => { mod(nrow - 1, 0, chr, 0); mod(nrow - 1, 1, chr, 1); mod(nrow - 1, 2, chr, 2); mod(0, ncol - 2, chr, 3); mod(0, ncol - 1, chr, 4); mod(1, ncol - 1, chr, 5); mod(2, ncol - 1, chr, 6); mod(3, ncol - 1, chr, 7); };
  const c2 = (chr: number) => { mod(nrow - 3, 0, chr, 0); mod(nrow - 2, 0, chr, 1); mod(nrow - 1, 0, chr, 2); mod(0, ncol - 4, chr, 3); mod(0, ncol - 3, chr, 4); mod(0, ncol - 2, chr, 5); mod(0, ncol - 1, chr, 6); mod(1, ncol - 1, chr, 7); };
  const c3 = (chr: number) => { mod(nrow - 3, 0, chr, 0); mod(nrow - 2, 0, chr, 1); mod(nrow - 1, 0, chr, 2); mod(0, ncol - 2, chr, 3); mod(0, ncol - 1, chr, 4); mod(1, ncol - 1, chr, 5); mod(2, ncol - 1, chr, 6); mod(3, ncol - 1, chr, 7); };
  const c4 = (chr: number) => { mod(nrow - 1, 0, chr, 0); mod(nrow - 1, ncol - 1, chr, 1); mod(0, ncol - 3, chr, 2); mod(0, ncol - 2, chr, 3); mod(0, ncol - 1, chr, 4); mod(1, ncol - 3, chr, 5); mod(1, ncol - 2, chr, 6); mod(1, ncol - 1, chr, 7); };
  let chr = 0, r = 4, c = 0;
  do {
    if (r === nrow && c === 0) c1(chr++);
    else if (r === nrow - 2 && c === 0 && ncol % 4) c2(chr++);
    else if (r === nrow - 2 && c === 0 && ncol % 8 === 4) c3(chr++);
    else if (r === nrow + 4 && c === 2 && ncol % 8 === 0) c4(chr++);
    do { if (r < nrow && c >= 0 && arr[r * ncol + c] === -1) utah(r, c, chr++); r -= 2; c += 2; } while (r >= 0 && c < ncol);
    r += 1; c += 3;
    do { if (r >= 0 && c < ncol && arr[r * ncol + c] === -1) utah(r, c, chr++); r += 2; c -= 2; } while (r < nrow && c >= 0);
    r += 3; c += 1;
  } while (r < nrow || c < ncol);
  if (arr[(nrow - 1) * ncol + ncol - 1] === -1) { arr[(nrow - 1) * ncol + ncol - 1] = arr[(nrow - 2) * ncol + ncol - 2] = -2; } // fixed corner (dark)
  return arr;
}

export interface DataMatrixResult { size: number; matrix: boolean[][]; codewords: number[]; ecc: number[]; }

export function encodeDataMatrix(text: string): DataMatrixResult {
  let data = dmEncodeAscii(text || ' ');
  const spec = DM_SIZES.find(s => data.length <= s[1]!);
  if (!spec) throw new Error('DataMatrix: data too long (max 44 codewords / 26×26)');
  const [D, cap, nc] = spec as [number, number, number];
  if (data.length < cap) {                                  // pad: EOM then randomised 253-state
    data.push(129);
    while (data.length < cap) { const pos = data.length + 1; let v = ((149 * pos) % 253) + 1 + 129; if (v > 254) v -= 254; data.push(v); }
  }
  const all = data.concat(dmReedSolomon(data, nc));
  const nrow = D - 2, ncol = D - 2;
  const place = dmPlacement(nrow, ncol);
  // build full D×D bitmap: finder border + mapped interior
  const m: boolean[][] = Array.from({ length: D }, () => new Array(D).fill(false));
  for (let row = 0; row < D; row++) for (let col = 0; col < D; col++) {
    if (col === 0) m[row]![col] = true;                     // left solid
    else if (row === D - 1) m[row]![col] = true;            // bottom solid
    else if (row === 0) m[row]![col] = (col % 2 === 0);     // top timing
    else if (col === D - 1) m[row]![col] = ((D - 1 - row) % 2 === 0); // right timing
    else { const idx = place[(row - 1) * ncol + (col - 1)]!; m[row]![col] = idx === -2 ? true : idx >= 0 && ((all[Math.floor(idx / 8)]! >> (7 - (idx % 8))) & 1) === 1; }
  }
  return { size: D, matrix: m, codewords: data, ecc: all.slice(data.length) };
}

// Draw a boolean module grid (QR / DataMatrix) with `quiet` modules of margin.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawModuleGrid(page: any, rgb: any, matrix: boolean[][], x: number, y: number, cell: number, quiet: number) {
  const n = matrix.length, total = n + quiet * 2, size = total * cell;
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  const black = rgb(0, 0, 0);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!matrix[r]![c]) continue;
    page.drawRectangle({ x: x + (quiet + c) * cell, y: y + size - (quiet + r + 1) * cell, width: cell + 0.3, height: cell + 0.3, color: black });
  }
}

export async function imposeDataMerge(csvText: string, opts: DataMergeOptions): Promise<DataMergeResult> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const table = parseCSV(csvText);
  if (table.length < 2) throw new Error('CSV needs a header row and at least one record.');
  const headers = table[0]!.map(h => h.trim());
  const records = table.slice(1);
  const shW = opts.sheetWIn * PT, shH = opts.sheetHIn * PT, mPt = opts.marginIn * PT, gPt = opts.gutterIn * PT;
  const cols = Math.max(1, opts.cols), rows = Math.max(1, opts.rows);
  const cellW = (shW - 2 * mPt - gPt * (cols - 1)) / cols;
  const cellH = (shH - 2 * mPt - gPt * (rows - 1)) / rows;
  const perSheet = cols * rows;
  const numSheets = Math.max(1, Math.ceil(records.length / perSheet));
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const off = opts.markOffIn * PT, len = opts.markLenIn * PT;
  const qrIdx = opts.qrColumn ? headers.indexOf(opts.qrColumn) : -1;
  const sym = opts.symbology ?? 'qr';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let qrcode: any = null;
  if (qrIdx >= 0 && sym === 'qr') { const mod = await import('qrcode-generator'); qrcode = (mod as unknown as { default?: unknown }).default ?? mod; }
  let idx = 0;
  for (let si = 0; si < numSheets; si++) {
    const pg = doc.addPage([shW, shH]);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (idx >= records.length) continue;
      const rec = records[idx]!; const num = opts.startNumber + idx; idx++;
      const x = mPt + c * (cellW + gPt), y = shH - mPt - cellH - r * (cellH + gPt);
      if (opts.showBorder) pg.drawRectangle({ x, y, width: cellW, height: cellH, borderColor: rgb(0.8, 0.8, 0.82), borderWidth: 0.5 });
      const qrOn = qrIdx >= 0 && (sym !== 'qr' || !!qrcode);
      const qrSize = qrOn ? Math.max(28, Math.min(opts.qrSizePt, cellH - 16, cellW * 0.5)) : 0;
      const maxChars = qrOn ? 20 : 34;
      let ty = y + cellH - opts.fontSizePt - 8;
      for (let f = 0; f < headers.length && f < 6; f++) {
        const val = (rec[f] ?? '').trim();
        if (!val) continue;
        const size = f === 0 ? opts.fontSizePt + 2 : opts.fontSizePt;
        pg.drawText(val.length > maxChars ? val.slice(0, maxChars - 1) + '…' : val, { x: x + 8, y: ty, font: f === 0 ? bold : font, size, color: rgb(0.1, 0.1, 0.1) });
        ty -= size + 4;
        if (ty < y + 14) break;
      }
      if (qrOn) {
        const val = (rec[qrIdx] ?? '').trim();
        if (sym === 'qr') drawBarcode(pg, rgb, qrcode, 'qr', val, x + cellW - qrSize - 8, y + (cellH - qrSize) / 2, qrSize, qrSize);
        else { const bw = Math.min(cellW - 16, qrSize * 2.2), bh = qrSize * 0.6; drawBarcode(pg, rgb, null, sym, val, x + cellW - bw - 8, y + (cellH - bh) / 2, bw, bh); }
      }
      if (opts.autoNumber) {
        const label = `${opts.numberPrefix}${String(num).padStart(opts.numberPad, '0')}`;
        const tw = font.widthOfTextAtSize(label, opts.fontSizePt);
        pg.drawText(label, { x: qrOn ? x + 8 : x + cellW - tw - 8, y: y + 8, font, size: opts.fontSizePt, color: rgb(0.42, 0.42, 0.45) });
      }
      if (opts.addMarks) drawCropMarks(pg, rgb, x, y, cellW, cellH, off, len, { center: !!opts.centerMarks, weight: opts.markWeightPt });
    }
  }
  return { pdf: await doc.save(), records: records.length, columns: headers };
}

// ── Zine (4 panels per side, 2 sides = 8-page booklet from 2 sheets) ────────
// Same as saddle stitch; the "zine" label and preset distinguish the use case.

// ── Registration Marks ──────────────────────────────────────────────────────
// Standalone press registration targets (crosshair or bullseye) at the corners
// and edge midpoints — used to align color separations on press.

export interface RegMarkOptions { marginIn: number; sizeIn: number; style: 'target' | 'crosshair'; }

export async function addRegistrationMarks(bytes: Uint8Array, opts: RegMarkOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const black = rgb(0, 0, 0);
  for (const pg of doc.getPages()) {
    const { width: w, height: h } = pg.getSize();
    const m = opts.marginIn * PT, r = (opts.sizeIn * PT) / 2;
    const spots: [number, number][] = [
      [m, m], [w - m, m], [m, h - m], [w - m, h - m],
      [w / 2, m], [w / 2, h - m], [m, h / 2], [w - m, h / 2],
    ];
    for (const [cx, cy] of spots) {
      pg.drawLine({ start: { x: cx - r * 1.5, y: cy }, end: { x: cx + r * 1.5, y: cy }, thickness: 0.5, color: black });
      pg.drawLine({ start: { x: cx, y: cy - r * 1.5 }, end: { x: cx, y: cy + r * 1.5 }, thickness: 0.5, color: black });
      if (opts.style === 'target') {
        pg.drawEllipse({ x: cx, y: cy, xScale: r, yScale: r, borderColor: black, borderWidth: 0.5 });
        pg.drawEllipse({ x: cx, y: cy, xScale: r * 0.5, yScale: r * 0.5, borderColor: black, borderWidth: 0.5 });
      }
    }
  }
  return doc.save();
}

// ── Insert Pages ────────────────────────────────────────────────────────────
// Insert blank pages (page-1 size) either before a given page, or after every
// N pages (e.g. to interleave slip-sheets).

export interface InsertOptions { mode: 'at' | 'everyN'; position: number; everyN: number; count: number; }

export async function insertPages(bytes: Uint8Array, opts: InsertOptions): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = src.getPageCount();
  const { width, height } = src.getPage(0).getSize();
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, src.getPageIndices());
  const blanks = Math.max(1, opts.count);
  const addBlanks = () => { for (let b = 0; b < blanks; b++) out.addPage([width, height]); };
  if (opts.mode === 'everyN') {
    const N = Math.max(1, opts.everyN);
    for (let i = 0; i < n; i++) { out.addPage(copied[i]!); if ((i + 1) % N === 0 && i < n - 1) addBlanks(); }
  } else {
    const pos = Math.min(Math.max(1, opts.position), n + 1); // insert before this 1-indexed page
    for (let i = 0; i < n; i++) { if (i === pos - 1) addBlanks(); out.addPage(copied[i]!); }
    if (pos - 1 >= n) addBlanks();
  }
  return out.save();
}

// ── Mix / Interleave two PDFs ───────────────────────────────────────────────
// Weave pages from two documents: A1,B1,A2,B2… Ideal for combining single-sided
// front & back scans into one duplex-ordered file. reverseB flips the back stack.

export async function mixPdfs(aBytes: Uint8Array, bBytes: Uint8Array, reverseB = false): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const A = await PDFDocument.load(aBytes, { ignoreEncryption: true });
  const B = await PDFDocument.load(bBytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const ca = await out.copyPages(A, A.getPageIndices());
  let cb = await out.copyPages(B, B.getPageIndices());
  if (reverseB) cb = cb.reverse();
  const max = Math.max(ca.length, cb.length);
  for (let i = 0; i < max; i++) { if (i < ca.length) out.addPage(ca[i]!); if (i < cb.length) out.addPage(cb[i]!); }
  return out.save();
}

// ── Nudge ───────────────────────────────────────────────────────────────────
// Shift every page's content by a small offset and/or rotate it about its center
// — a press fudge for plate mis-registration or trim drift.

export interface NudgeOptions { dxIn: number; dyIn: number; rotateDeg: number; pages?: string; }

export async function nudgePdf(bytes: Uint8Array, opts: NudgeOptions): Promise<Uint8Array> {
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = src.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  const out = await PDFDocument.create();
  const embeds = await out.embedPages(pages);
  const dx = opts.dxIn * PT, dy = opts.dyIn * PT, rad = (opts.rotateDeg * Math.PI) / 180;
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = pages[i]!.getSize();
    const pg = out.addPage([w, h]);
    if (!sel.has(i + 1)) { pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h }); continue; }
    const cos = Math.cos(rad), sin = Math.sin(rad), cx = w / 2, cy = h / 2;
    // Combined matrix: translate(cx+dx,cy+dy) · rotate · translate(-cx,-cy)
    const a = cos, b = sin, c = -sin, d = cos;
    const e = cx + dx - (a * cx + c * cy), f = cy + dy - (b * cx + d * cy);
    pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f));
    pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h });
    pg.pushOperators(popGraphicsState());
  }
  return out.save();
}

// ── PDF Repair / Normalize ──────────────────────────────────────────────────
// Rebuild the document from scratch — drops broken incremental-update cruft and
// dead objects, and re-writes a clean cross-reference table.

export interface RepairOptions {
  reserialize?: boolean;       // always effectively on (rebuild from scratch)
  stripMetadata?: boolean;     // clear title / author / dates + XMP
  removeAnnotations?: boolean; // flatten out /Annots
  removeJavaScript?: boolean;  // drop page-level actions (doc-level JS is dropped by the rebuild)
  pages?: string;              // scope annotation / action removal (default all)
}

export async function repairPdf(bytes: Uint8Array, opts: RepairOptions = {}): Promise<Uint8Array> {
  const { PDFDocument, PDFName } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();                 // fresh doc → drops dead objects, doc-level JS, source metadata
  const pages = await out.copyPages(src, src.getPageIndices());
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  pages.forEach((p, i) => {
    out.addPage(p);
    if (!sel.has(i + 1)) return;
    if (opts.removeAnnotations) p.node.delete(PDFName.of('Annots'));
    if (opts.removeJavaScript) p.node.delete(PDFName.of('AA'));   // page additional-actions
  });
  if (opts.stripMetadata) {
    out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setKeywords([]); out.setProducer(''); out.setCreator('');
    try { out.catalog.delete(PDFName.of('Metadata')); } catch { /* no XMP present */ }
  }
  return out.save({ useObjectStreams: true });
}

// ── Color Effects (rasterize + filter) ─────────────────────────────────────
// Renders targeted pages to a bitmap and applies brightness / contrast /
// saturation and creative effects, then re-embeds them. Browser-only (needs a
// canvas); non-targeted pages are copied through unchanged.
export interface ColorEffectsOptions {
  brightness?: number;   // 0–200, 100 = unchanged
  contrast?: number;     // 0–200
  saturation?: number;   // 0–200, 0 = grayscale
  grayscale?: number;    // 0–100 %
  warmTone?: number;     // 0–100 % (sepia cast)
  invert?: number;       // 0–100 %
  hueRotate?: number;    // 0–360°
  dpi?: number;          // rasterize resolution (150 / 300 / 600)
  pages?: string;
}

// Pure CSS-filter string for the effect stack (also unit-testable).
export function colorEffectsFilter(o: ColorEffectsOptions): string {
  const p: string[] = [];
  p.push(`brightness(${(o.brightness ?? 100) / 100})`);
  p.push(`contrast(${(o.contrast ?? 100) / 100})`);
  p.push(`saturate(${(o.saturation ?? 100) / 100})`);
  if (o.grayscale) p.push(`grayscale(${o.grayscale / 100})`);
  if (o.warmTone) p.push(`sepia(${o.warmTone / 100})`);
  if (o.invert) p.push(`invert(${o.invert / 100})`);
  if (o.hueRotate) p.push(`hue-rotate(${o.hueRotate}deg)`);
  return p.join(' ');
}

// Is this effect stack a no-op (identity)? Used to skip needless rasterization.
export function colorEffectsIsIdentity(o: ColorEffectsOptions): boolean {
  return (o.brightness ?? 100) === 100 && (o.contrast ?? 100) === 100 && (o.saturation ?? 100) === 100 &&
    !o.grayscale && !o.warmTone && !o.invert && !o.hueRotate;
}

export async function applyColorEffects(bytes: Uint8Array, opts: ColorEffectsOptions): Promise<Uint8Array> {
  if (typeof document === 'undefined') throw new Error('Color Effects needs a browser (canvas rasterization).');
  const { PDFDocument } = await import('pdf-lib');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = src.getPageCount();
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const dpi = opts.dpi ?? 300;
  const filter = colorEffectsFilter(opts);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out = await PDFDocument.create();
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) { const [cp] = await out.copyPages(src, [i]); out.addPage(cp!); continue; }
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: dpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    // re-draw through a filtered context
    const fcanvas = document.createElement('canvas');
    fcanvas.width = canvas.width; fcanvas.height = canvas.height;
    const fctx = fcanvas.getContext('2d')!;
    fctx.filter = filter || 'none';
    fctx.drawImage(canvas, 0, 0);
    const dataUrl = fcanvas.toDataURL('image/png');
    const bin = atob(dataUrl.split(',')[1]!);
    const arr = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
    const emb = await out.embedPng(arr);
    const { width: pw, height: ph } = src.getPage(i).getSize();
    const pg = out.addPage([pw, ph]);
    pg.drawImage(emb, { x: 0, y: 0, width: pw, height: ph });
  }
  return out.save();
}

// ── Color Management (RGB → CMYK gamut simulation + gamut warning) ──────────
// A genuine gamut-aware conversion done client-side: rasterize, map each pixel
// RGB → CMYK → RGB (standard GCR model) so the output shows the CMYK-reproducible
// color, and optionally flag out-of-gamut pixels. Note: precise device ICC
// profiles (FOGRA39, GRACoL…) require a full color-management module; this uses
// a standard SWOP-like CMYK model — accurate enough for gamut checking and
// RGB→CMYK normalization, and honest about not being a device-exact transform.
export function rgbToCmyk(r: number, g: number, b: number): [number, number, number, number] {
  const k = 1 - Math.max(r, g, b);
  if (k >= 1 - 1e-6) return [0, 0, 0, 1];
  return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
}
// Simulated *printed* appearance of a CMYK coverage on white coated stock, via
// an 8-primary Neugebauer mix of non-ideal inks (so the gamut is genuinely
// smaller than sRGB — saturated greens/blues/reds fall outside it). K ink
// darkens the result. This is what makes gamut checking + conversion meaningful.
const NEUG: [number, number, number][] = [
  [1, 1, 1],          // white
  [0.00, 0.68, 0.94], // C
  [0.90, 0.10, 0.54], // M
  [0.99, 0.95, 0.13], // Y
  [0.16, 0.10, 0.45], // C+M  (blue)
  [0.00, 0.62, 0.30], // C+Y  (green)
  [0.92, 0.16, 0.18], // M+Y  (red)
  [0.20, 0.18, 0.16], // C+M+Y (near-black)
];
export function cmykToRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  const w = [
    (1 - c) * (1 - m) * (1 - y), c * (1 - m) * (1 - y), (1 - c) * m * (1 - y), (1 - c) * (1 - m) * y,
    c * m * (1 - y), c * (1 - m) * y, (1 - c) * m * y, c * m * y,
  ];
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < 8; i++) { r += w[i]! * NEUG[i]![0]; g += w[i]! * NEUG[i]![1]; b += w[i]! * NEUG[i]![2]; }
  const kf = 1 - 0.9 * k;   // black-ink darkening
  return [r * kf, g * kf, b * kf];
}
// RGB → CMYK → RGB round-trip = the CMYK-reproducible approximation of a color.
export function cmykRoundTrip(r: number, g: number, b: number): [number, number, number] {
  const [c, m, y, k] = rgbToCmyk(r, g, b);
  return cmykToRgb(c, m, y, k);
}
// A color is "out of CMYK gamut" when the round-trip can't get close to it
// (saturated RGB primaries/secondaries drift the most).
export function isOutOfCmykGamut(r: number, g: number, b: number, thresh = 0.12): boolean {
  const [r2, g2, b2] = cmykRoundTrip(r, g, b);
  return Math.max(Math.abs(r - r2), Math.abs(g - g2), Math.abs(b - b2)) > thresh;
}
// Map one pixel per the rendering intent. Perceptual gently desaturates first
// (proportional compression); relative/absolute clip via the plain round-trip;
// saturation boosts chroma before converting.
export function mapPixelCmyk(r: number, g: number, b: number, intent: string): [number, number, number] {
  let R = r, G = g, B = b;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (intent === 'perceptual') { const f = 0.9; R = lum + (r - lum) * f; G = lum + (g - lum) * f; B = lum + (b - lum) * f; }
  else if (intent === 'saturation') { const f = 1.1; R = Math.min(1, Math.max(0, lum + (r - lum) * f)); G = Math.min(1, Math.max(0, lum + (g - lum) * f)); B = Math.min(1, Math.max(0, lum + (b - lum) * f)); }
  return cmykRoundTrip(R, G, B);
}

// Assign a destination ICC profile to the PDF as a PDF/X `/OutputIntent` — the
// real, lossless "embed the profile" operation a RIP reads (no rasterization).
// `/N` (colorant count) is read from the ICC header's color-space signature.
export async function assignOutputIntent(baseBytes: Uint8Array, iccBytes: Uint8Array, conditionName: string): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
  const doc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
  const ctx = doc.context;
  const cs = String.fromCharCode(...iccBytes.slice(16, 20));       // 'RGB ' | 'CMYK' | 'GRAY'
  const N = cs.startsWith('CMYK') ? 4 : cs.startsWith('GRAY') ? 1 : 3;
  const iccRef = ctx.register(ctx.stream(iccBytes, { N }));
  const oi = ctx.obj({
    Type: 'OutputIntent', S: 'GTS_PDFX',
    OutputConditionIdentifier: PDFString.of(conditionName || 'Custom'),
    Info: PDFString.of(conditionName || 'Custom'),
    DestOutputProfile: iccRef,
  });
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([ctx.register(oi)]));
  return doc.save();
}

export interface ColorManageOptions {
  sourceProfile?: string;     // informational (sRGB / CMYK)
  destProfile?: string;       // informational (FOGRA39 / GRACoL / SWOP …)
  intent?: 'perceptual' | 'relative' | 'saturation' | 'absolute';
  dpi?: number;
  convert?: boolean;          // rasterize + RGB→CMYK gamut conversion
  gamutWarning?: boolean;     // paint out-of-gamut pixels a warning color
  warningColor?: { r: number; g: number; b: number };  // default bright green
  pages?: string;
}

export async function applyColorManagement(bytes: Uint8Array, opts: ColorManageOptions): Promise<Uint8Array> {
  if (typeof document === 'undefined') throw new Error('Color Management needs a browser (canvas rasterization).');
  const { PDFDocument } = await import('pdf-lib');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = src.getPageCount();
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const dpi = opts.dpi ?? 300;
  const intent = opts.intent ?? 'perceptual';
  const warn = opts.warningColor ?? { r: 0, g: 1, b: 0 };
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out = await PDFDocument.create();
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) { const [cp] = await out.copyPages(src, [i]); out.addPage(cp!); continue; }
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: dpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) {
      const r = d[p]! / 255, g = d[p + 1]! / 255, b = d[p + 2]! / 255;
      if (opts.gamutWarning && isOutOfCmykGamut(r, g, b)) { d[p] = warn.r * 255; d[p + 1] = warn.g * 255; d[p + 2] = warn.b * 255; continue; }
      const [nr, ng, nb] = mapPixelCmyk(r, g, b, intent);
      d[p] = Math.round(nr * 255); d[p + 1] = Math.round(ng * 255); d[p + 2] = Math.round(nb * 255);
    }
    ctx.putImageData(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const bin = atob(dataUrl.split(',')[1]!);
    const arr = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
    const emb = await out.embedPng(arr);
    const { width: pw, height: ph } = src.getPage(i).getSize();
    out.addPage([pw, ph]).drawImage(emb, { x: 0, y: 0, width: pw, height: ph });
  }
  return out.save();
}

// ── Backdrop ────────────────────────────────────────────────────────────────
// Paint a solid color behind every page's content — turns transparent /
// borderless art onto a colored stock, or flattens knockouts to a base.

export interface BackdropOptions { r: number; g: number; b: number; }

export async function addBackdrop(bytes: Uint8Array, opts: BackdropOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = src.getPages();
  const out = await PDFDocument.create();
  const embeds = await out.embedPages(pages);
  for (let i = 0; i < embeds.length; i++) {
    const { width: w, height: h } = pages[i]!.getSize();
    const pg = out.addPage([w, h]);
    pg.drawRectangle({ x: 0, y: 0, width: w, height: h, color: rgb(opts.r, opts.g, opts.b) });
    pg.drawPage(embeds[i]!, { x: 0, y: 0, width: w, height: h });
  }
  return out.save();
}

// ── Backdrop file (place an uploaded PDF / image behind the content) ─────────
export interface BackdropFileOptions {
  offsetXPt?: number;   // + right
  offsetYPt?: number;   // + down
  scalePct?: number;    // default 100
  opacity?: number;     // 0..1, default 1
  repeat?: boolean;     // all pages (true) vs page 1 only (false); default true
  pages?: string;
}

export async function addBackdropFile(baseBytes: Uint8Array, backdropBytes: Uint8Array, opts: BackdropFileOptions): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
  const pages = src.getPages();
  const out = await PDFDocument.create();
  const srcEmbeds = await out.embedPages(pages);
  // Embed the backdrop as a PDF page or an image, exposing a common placer.
  const sig = String.fromCharCode(...backdropBytes.slice(0, 4));
  let bw0: number, bh0: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let place: (pg: any, x: number, y: number, w: number, h: number, op: number) => void;
  if (sig === '%PDF') {
    const [bd] = await out.embedPdf(backdropBytes, [0]);
    bw0 = bd!.width; bh0 = bd!.height;
    place = (pg, x, y, w, h, op) => pg.drawPage(bd!, { x, y, width: w, height: h, opacity: op });
  } else {
    const isPng = backdropBytes[0] === 0x89 && backdropBytes[1] === 0x50;
    const img = isPng ? await out.embedPng(backdropBytes) : await out.embedJpg(backdropBytes);
    bw0 = img.width; bh0 = img.height;
    place = (pg, x, y, w, h, op) => pg.drawImage(img, { x, y, width: w, height: h, opacity: op });
  }
  const scale = (opts.scalePct ?? 100) / 100;
  const op = opts.opacity ?? 1;
  const bw = bw0 * scale, bh = bh0 * scale;
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  for (let i = 0; i < pages.length; i++) {
    const { width: w, height: h } = pages[i]!.getSize();
    const pg = out.addPage([w, h]);
    const applies = opts.repeat === false ? i === 0 : sel.has(i + 1);
    if (applies) place(pg, opts.offsetXPt ?? 0, h - bh - (opts.offsetYPt ?? 0), bw, bh, op);   // top-aligned; +Y offset = down
    pg.drawPage(srcEmbeds[i]!, { x: 0, y: 0, width: w, height: h });
  }
  return out.save();
}

// ── QR / Barcode stamp (standalone) ─────────────────────────────────────────
// Stamp a scannable QR encoding a fixed string (URL, vCard, code) on every page.

export interface QrStampOptions {
  text: string; sizePt: number; position: 'br' | 'bl' | 'tr' | 'tl' | 'center'; marginPt: number;
  symbology?: 'qr' | 'code128' | 'ean13';   // default 'qr'
}

export async function addQrStamp(bytes: Uint8Array, opts: QrStampOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const sym = opts.symbology ?? 'qr';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let qrcode: any = null;
  if (sym === 'qr') { const mod = await import('qrcode-generator'); qrcode = (mod as unknown as { default?: any }).default ?? mod; }
  const s = opts.sizePt, m = opts.marginPt;
  // Linear barcodes are ~2.5× wider than tall; QR is square.
  const bw = sym === 'qr' ? s : s * 2.4, bh = s;
  for (const pg of doc.getPages()) {
    const { width: w, height: h } = pg.getSize();
    const x = opts.position === 'center' ? (w - bw) / 2 : opts.position.includes('l') ? m : w - bw - m;
    const y = opts.position === 'center' ? (h - bh) / 2 : opts.position.includes('t') ? h - bh - m : m;
    drawBarcode(pg, rgb, qrcode, sym, opts.text || ' ', x, y, bw, bh);
  }
  return doc.save();
}

// ── Full barcode stamp (QR / Code 128 / DataMatrix / EAN-13) ────────────────
// Bit string for Code 128 B (module widths expanded to 1/0 runs).
function code128Bits(text: string): string {
  const data = (text || ' ').replace(/[^\x20-\x7e]/g, '');
  const vals = [104];
  for (const ch of data) vals.push(ch.charCodeAt(0) - 32);
  let sum = 104; for (let i = 1; i < vals.length; i++) sum += vals[i]! * i;
  vals.push(sum % 103, 106);
  let bits = ''; for (const v of vals) { let bar = true; for (const d of C128[v]!) { bits += (bar ? '1' : '0').repeat(+d); bar = !bar; } }
  return bits;
}
function ean13Bits(text: string): string {
  let d = (text || '').replace(/\D/g, '').slice(0, 13);
  while (d.length < 12) d = '0' + d;
  if (d.length === 12) { let s = 0; for (let i = 0; i < 12; i++) s += (+d[i]!) * (i % 2 ? 3 : 1); d += String((10 - (s % 10)) % 10); }
  const parity = EAN_PARITY[+d[0]!]!;
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[+d[i]!];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += EAN_R[+d[i]!];
  return bits + '101';
}

type XYWH = { x: number; y: number; w: number; h: number };
// Rotate an axis-aligned local rect (bottom-left origin) inside a W×H box by
// 0/90/180/270°; the result stays axis-aligned.
function rotateRect(deg: number, W: number, H: number, lx: number, ly: number, w: number, h: number): XYWH {
  switch (((deg % 360) + 360) % 360) {
    case 90: return { x: H - (ly + h), y: lx, w: h, h: w };
    case 180: return { x: W - (lx + w), y: H - (ly + h), w, h };
    case 270: return { x: ly, y: W - (lx + w), w: h, h: w };
    default: return { x: lx, y: ly, w, h };
  }
}

export interface BarcodeStampOptions {
  text: string;
  symbology: 'qr' | 'code128' | 'datamatrix' | 'ean13';
  scale?: number;             // module size in points (default 3)
  quietZone?: number;         // quiet modules around the symbol (default 4)
  barHeightMm?: number;       // linear bar height (default 15)
  position: 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';
  marginPt?: number;          // inset from the anchored edge (default 18)
  xOffsetPt?: number;         // + right
  yOffsetPt?: number;         // + down
  rotationDeg?: 0 | 90 | 180 | 270;
  barColor?: { r: number; g: number; b: number };
  bgColor?: { r: number; g: number; b: number };
  transparent?: boolean;      // skip the background fill
  showText?: boolean;         // human-readable value under linear codes
  pages?: string;
}

export async function addBarcodeStamp(bytes: Uint8Array, opts: BarcodeStampOptions): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const scale = opts.scale ?? 3;
  const q = opts.quietZone ?? 4;
  const rot = opts.rotationDeg ?? 0;
  const bar = opts.barColor ?? { r: 0, g: 0, b: 0 };
  const bg = opts.bgColor ?? { r: 1, g: 1, b: 1 };
  const barCol = rgb(bar.r, bar.g, bar.b), bgCol = rgb(bg.r, bg.g, bg.b);
  const is2D = opts.symbology === 'qr' || opts.symbology === 'datamatrix';
  const sel = parsePageRange(opts.pages ?? 'all', doc.getPageCount());
  const margin = opts.marginPt ?? 18;

  // Build local (unrotated, bottom-left origin) module rects + footprint + text.
  const cells: XYWH[] = [];
  let W = 0, H = 0, label = '';
  if (is2D) {
    let grid: boolean[][];
    if (opts.symbology === 'datamatrix') grid = encodeDataMatrix(opts.text || ' ').matrix;
    else { const mod = await import('qrcode-generator'); const qrcode = (mod as unknown as { default?: any }).default ?? mod; const qr = qrcode(0, 'M'); qr.addData(opts.text || ' '); qr.make(); const n = qr.getModuleCount(); grid = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c))); }
    const n = grid.length, tot = n + 2 * q;
    W = H = tot * scale;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r]![c]) cells.push({ x: (q + c) * scale, y: H - (q + r + 1) * scale, w: scale + 0.3, h: scale + 0.3 });
  } else {
    const bits = opts.symbology === 'ean13' ? ean13Bits(opts.text) : code128Bits(opts.text);
    label = opts.symbology === 'ean13' ? (opts.text || '').replace(/\D/g, '').slice(0, 13) : (opts.text || '');
    const barH = (opts.barHeightMm ?? 15) * 2.83465;
    const textGap = opts.showText ? 11 : 0;
    W = (bits.length + 2 * q) * scale; H = barH + textGap;
    for (let i = 0; i < bits.length; i++) if (bits[i] === '1') cells.push({ x: (q + i) * scale, y: textGap, w: scale + 0.15, h: barH });
  }
  // footprint after rotation
  const swap = rot === 90 || rot === 270;
  const fw = swap ? H : W, fh = swap ? W : H;

  for (let p = 0; p < doc.getPageCount(); p++) {
    if (!sel.has(p + 1)) continue;
    const pg = doc.getPage(p);
    const { width: pw, height: ph } = pg.getSize();
    const hz = opts.position[1], vt = opts.position[0];
    let ax = hz === 'l' ? margin : hz === 'c' ? (pw - fw) / 2 : pw - fw - margin;
    let ay = vt === 't' ? ph - fh - margin : vt === 'm' ? (ph - fh) / 2 : margin;
    ax += opts.xOffsetPt ?? 0; ay -= opts.yOffsetPt ?? 0;
    if (!opts.transparent) pg.drawRectangle({ x: ax, y: ay, width: fw, height: fh, color: bgCol });
    for (const c of cells) { const r = rotateRect(rot, W, H, c.x, c.y, c.w, c.h); pg.drawRectangle({ x: ax + r.x, y: ay + r.y, width: r.w, height: r.h, color: barCol }); }
    if (opts.showText && !is2D && rot === 0 && label) {
      const ts = 8, tw = font.widthOfTextAtSize(label, ts);
      pg.drawText(label, { x: ax + (fw - tw) / 2, y: ay + 1, font, size: ts, color: barCol });
    }
  }
  return doc.save();
}

// ── Dimensions ──────────────────────────────────────────────────────────────
// Annotate each page with its trim size (inches + points) along the bottom and
// left edges — a quick check tool before imposing.

export async function addDimensions(bytes: Uint8Array): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const col = rgb(0.85, 0.11, 0.14);
  const blue = rgb(0.15, 0.4, 0.85);
  const dim = (bw: number, bh: number) => `${(bw / PT).toFixed(2)}in - ${Math.round(bw)} pt`;
  for (const pg of doc.getPages()) {
    const { width: w, height: h } = pg.getSize();
    const trim = pg.getTrimBox();
    const bleed = pg.getBleedBox();
    const wl = dim(trim.width, trim.height);
    const hl = `${(trim.height / PT).toFixed(2)}in - ${Math.round(trim.height)} pt`;
    pg.drawText(wl, { x: (w - font.widthOfTextAtSize(wl, 8)) / 2, y: 5, font, size: 8, color: col });
    pg.drawText(hl, { x: 11, y: h / 2 - font.widthOfTextAtSize(hl, 8) / 2, font, size: 8, color: col, rotate: degrees(90) });
    // Label the bleed size too, when it differs from the trim.
    const hasBleed = Math.abs(bleed.width - trim.width) > 1 || Math.abs(bleed.height - trim.height) > 1;
    if (hasBleed) {
      const bl = `bleed ${(bleed.width / PT).toFixed(2)}×${(bleed.height / PT).toFixed(2)}in`;
      pg.drawText(bl, { x: (w - font.widthOfTextAtSize(bl, 7)) / 2, y: h - 12, font, size: 7, color: blue });
    }
  }
  return doc.save();
}

// ── Spot-color helpers (Separation channels for RIPs / cutters) ────────────
// Registers a `/Separation` color space named `spotName` on the document (the
// name is what a RIP or digital cutter reads) with a DeviceRGB alternate for
// on-screen preview, wires it into the page's resources, and returns the
// resource key to reference in the content stream. Cached per document.
export type SepCache = Map<string, import('pdf-lib').PDFRef>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ensureSeparation(PL: any, doc: any, page: any, spotName: string, preview: { r: number; g: number; b: number }, cache: SepCache): string {
  const { PDFName, PDFDict } = PL;
  const ctx = doc.context;
  let csRef = cache.get(spotName);
  if (!csRef) {
    const fnRef = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [preview.r, preview.g, preview.b], N: 1 }));
    csRef = ctx.register(ctx.obj([PDFName.of('Separation'), PDFName.of(spotName), PDFName.of('DeviceRGB'), fnRef]));
    cache.set(spotName, csRef!);
  }
  const resName = ('Spot' + spotName.replace(/[^A-Za-z0-9]/g, '')) || 'SpotCS';
  page.node.normalize();
  let resources = page.node.Resources();
  if (!resources) { resources = ctx.obj({}); page.node.set(PDFName.of('Resources'), resources); }
  let csDict = resources.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
  if (!csDict) { csDict = ctx.obj({}); resources.set(PDFName.of('ColorSpace'), csDict); }
  csDict.set(PDFName.of(resName), csRef);
  return resName;
}

// Append (or prepend) a raw content stream to a page without disturbing the
// existing content — used to lay spot-color separations behind or in front.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function addContentStream(PL: any, ctx: any, page: any, str: string, prepend: boolean): void {
  const { PDFName, PDFArray } = PL;
  const streamRef = ctx.register(ctx.stream(str));
  page.node.normalize();
  const key = PDFName.of('Contents');
  const cur = page.node.Contents();
  if (cur instanceof PDFArray) { if (prepend) cur.insert(0, streamRef); else cur.push(streamRef); }
  else if (cur) { const ref = page.node.get(key); const arr = ctx.obj(prepend ? [streamRef, ref] : [ref, streamRef]); page.node.set(key, arr); }
  else { page.node.set(key, streamRef); }
}

const F = (v: number) => v.toFixed(3);
// Vector path (no paint op) for a shape inside box (x,y,w,h).
function shapePathOps(shape: 'rectangle' | 'rounded' | 'ellipse', x: number, y: number, w: number, h: number, radius: number): string {
  if (shape === 'ellipse') {
    const cx = x + w / 2, cy = y + h / 2, rx = w / 2, ry = h / 2, kx = 0.5523 * rx, ky = 0.5523 * ry;
    return [
      `${F(cx + rx)} ${F(cy)} m`,
      `${F(cx + rx)} ${F(cy + ky)} ${F(cx + kx)} ${F(cy + ry)} ${F(cx)} ${F(cy + ry)} c`,
      `${F(cx - kx)} ${F(cy + ry)} ${F(cx - rx)} ${F(cy + ky)} ${F(cx - rx)} ${F(cy)} c`,
      `${F(cx - rx)} ${F(cy - ky)} ${F(cx - kx)} ${F(cy - ry)} ${F(cx)} ${F(cy - ry)} c`,
      `${F(cx + kx)} ${F(cy - ry)} ${F(cx + rx)} ${F(cy - ky)} ${F(cx + rx)} ${F(cy)} c`,
      'h',
    ].join('\n');
  }
  if (shape === 'rounded') {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2)), k = 0.5523 * r;
    if (r <= 0) return `${F(x)} ${F(y)} ${F(w)} ${F(h)} re`;
    return [
      `${F(x + r)} ${F(y)} m`,
      `${F(x + w - r)} ${F(y)} l`,
      `${F(x + w - r + k)} ${F(y)} ${F(x + w)} ${F(y + r - k)} ${F(x + w)} ${F(y + r)} c`,
      `${F(x + w)} ${F(y + h - r)} l`,
      `${F(x + w)} ${F(y + h - r + k)} ${F(x + w - r + k)} ${F(y + h)} ${F(x + w - r)} ${F(y + h)} c`,
      `${F(x + r)} ${F(y + h)} l`,
      `${F(x + r - k)} ${F(y + h)} ${F(x)} ${F(y + h - r + k)} ${F(x)} ${F(y + h - r)} c`,
      `${F(x)} ${F(y + r)} l`,
      `${F(x)} ${F(y + r - k)} ${F(x + r - k)} ${F(y)} ${F(x + r)} ${F(y)} c`,
      'h',
    ].join('\n');
  }
  return `${F(x)} ${F(y)} ${F(w)} ${F(h)} re`;
}
const circleOps = (cx: number, cy: number, r: number) => {
  const k = 0.5523 * r;
  return [
    `${F(cx + r)} ${F(cy)} m`,
    `${F(cx + r)} ${F(cy + k)} ${F(cx + k)} ${F(cy + r)} ${F(cx)} ${F(cy + r)} c`,
    `${F(cx - k)} ${F(cy + r)} ${F(cx - r)} ${F(cy + k)} ${F(cx - r)} ${F(cy)} c`,
    `${F(cx - r)} ${F(cy - k)} ${F(cx - k)} ${F(cy - r)} ${F(cx)} ${F(cy - r)} c`,
    `${F(cx + k)} ${F(cy - r)} ${F(cx + r)} ${F(cy - k)} ${F(cx + r)} ${F(cy)} c`,
  ].join('\n');
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function boxOf(page: any, target: string, customWpt?: number, customHpt?: number): { x: number; y: number; w: number; h: number } {
  if (target === 'custom') {
    const mb = page.getMediaBox();
    const cw = customWpt ?? 216, ch = customHpt ?? 144;
    return { x: mb.x + (mb.width - cw) / 2, y: mb.y + (mb.height - ch) / 2, w: cw, h: ch };
  }
  const b = target === 'bleed' ? page.getBleedBox() : target === 'media' || target === 'flood' ? page.getMediaBox() : page.getTrimBox();
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

// ── Die lines / Cut contour (spot-color toolpath) ──────────────────────────
export interface CutContourOptions {
  shape: 'rectangle' | 'rounded' | 'ellipse';
  target: 'trim' | 'bleed' | 'media' | 'custom';
  customWpt?: number; customHpt?: number;
  spotName: string;              // e.g. 'CutContour', 'KissCut', 'Crease', 'Perf', 'ThruCut', 'DieCut'
  thicknessPt?: number;          // default 0.25
  dashed?: boolean;
  dashLenPt?: number;            // default 6
  dashGapPt?: number;            // default 3
  cornerRadiusPt?: number;       // rounded only, default 8.5
  xOffsetPt?: number;            // + = right
  yOffsetPt?: number;            // + = down
  previewColor?: { r: number; g: number; b: number };
  pages?: string;
}

export async function addCutContour(bytes: Uint8Array, opts: CutContourOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument } = PL;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const preview = opts.previewColor ?? { r: 0.925, g: 0, b: 0.55 };   // magenta preview
  const th = opts.thicknessPt ?? 0.25;
  const cache: SepCache = new Map();
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const page = pages[i]!;
    const resName = ensureSeparation(PL, doc, page, opts.spotName, preview, cache);
    const b = boxOf(page, opts.target, opts.customWpt, opts.customHpt);
    const x = b.x + (opts.xOffsetPt ?? 0), y = b.y - (opts.yOffsetPt ?? 0);
    const path = shapePathOps(opts.shape, x, y, b.w, b.h, opts.cornerRadiusPt ?? 8.5);
    const dash = opts.dashed ? `[${opts.dashLenPt ?? 6} ${opts.dashGapPt ?? 3}] 0 d\n` : '';
    addContentStream(PL, doc.context, page, `\nq\n/${resName} CS\n1 SCN\n${th} w\n1 J 1 j\n${dash}${path}\nS\nQ\n`, false);
  }
  return doc.save();
}

// ── White ink / spot varnish (flood or targeted spot-color fill) ───────────
export interface WhiteVarnishOptions {
  spotName: string;              // 'White' or 'Varnish' (or custom)
  coverage: 'flood' | 'trim' | 'bleed' | 'custom';
  customWpt?: number; customHpt?: number;
  tint?: number;                 // 0..1 (default 1)
  under?: boolean;               // white under-base (behind art) vs varnish (on top)
  xOffsetPt?: number; yOffsetPt?: number;
  previewColor?: { r: number; g: number; b: number };
  pages?: string;
}

export async function addWhiteVarnish(bytes: Uint8Array, opts: WhiteVarnishOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument } = PL;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const preview = opts.previewColor ?? { r: 0.85, g: 0.86, b: 0.92 };
  const tint = opts.tint ?? 1;
  const cache: SepCache = new Map();
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const page = pages[i]!;
    const resName = ensureSeparation(PL, doc, page, opts.spotName, preview, cache);
    const b = boxOf(page, opts.coverage, opts.customWpt, opts.customHpt);
    const x = b.x + (opts.xOffsetPt ?? 0), y = b.y - (opts.yOffsetPt ?? 0);
    addContentStream(PL, doc.context, page, `\nq\n/${resName} cs\n${F(tint)} scn\n${F(x)} ${F(y)} ${F(b.w)} ${F(b.h)} re\nf\nQ\n`, !!opts.under);
  }
  return doc.save();
}

// ── Divinity Box (fixed 300×575 mm flat, panels A–D + white/varnish spots) ──
// The full flat box layout: full-width panels stacked top→bottom with 5 mm
// HARD no-print breaks between them. Panel E is a no-print glue tab. Each printable panel takes its own uploaded artwork. Because the box
// is printed on black stock, a white under-base (spot "W1") goes behind every
// panel, with an optional gloss varnish (spot "V1") over the print as a sealant.

// Sheet (owner spec, 2026-09-30): 306 × 575 mm INCLUDING 3 mm bleed on the
// LEFT and RIGHT only (trim 300 × 575; no top/bottom bleed anywhere). Artwork
// spans the full 306 so the side trim cuts through ink.
const DBOX_TRIM_W_MM = 300, DBOX_BLEED_MM = 3;
const DBOX_SHEET_W_MM = DBOX_TRIM_W_MM + 2 * DBOX_BLEED_MM, DBOX_SHEET_H_MM = 575;
// A 2 mm no-art OFFSET at the top, then panels 45 / 210 / 45 / 208 / 45 with
// 5 mm HARD BREAKS between them — NO ART in the offset or a break, ever.
// Breaks: 47-52, 262-267, 312-317, 525-530 (mm from the top, top = 0); the
// fold ticks sit on their centers.
const DBOX_TOP_OFFSET_MM = 2;
const DBOX_BREAK_MM = 5;
const DBOX_FOLDS_MM = [49.5, 264.5, 314.5, 527.5];
// CHOKE: the white under-base is pulled IN this many pixels from every art edge
// so slight press misregistration never shows a white halo past the printed art
// on the black box. (A "choke" = underprint shrunk relative to the art it sits
// under; the opposite is a "spread".) DO NOT remove — required for clean edges.
const DBOX_WHITE_CHOKE_PX = 3;
// Spot plates (W1/V1) mirror the artwork's alpha EXACTLY — no thresholds, no
// contour tracing, no reprocessing ("treat it like any other image"). Opaque
// art = solid 100% ink; edges keep the image's own anti-aliasing; transparent
// = no ink. Re-thresholding the alpha stair-steps soft/upscaled edges.
// Ink amount on press is the RIP's job (density/Percent/layers), not the file's.

// BLACK KNOCKOUT (owner): the box substrate IS black, so artwork that is
// already black needs no ink — knocking it out saves white and color, and the
// substrate's own black reads deeper than black printed over a white base.
// A RAMP, never a hard threshold: fully knocked out at/below DBOX_KO_FULL
// luminance, untouched at/above DBOX_KO_NONE, scaled smoothly between, so
// anti-aliased edges and shadow gradients never stair-step (CLAUDE.md rule 6).
const DBOX_KO_FULL = 10;   // ≈4% luminance — treat as the substrate's black
const DBOX_KO_NONE = 34;   // ≈13% — at/above this the art prints normally

// Which pixels belong to a LARGE SWATH of black — a big open black expanse,
// NOT the blacks on a character, a prop, a shadow or any other bounded element.
// Near-black pixels are grouped into connected regions on a coarse grid and a
// region only counts if it covers at least `minAreaFrac` of the panel; small or
// bounded black areas are left alone entirely.
//
// Returns per-pixel KEEP strength (255 = print normally, 0 = knock out), so the
// swath's own edges still ramp softly instead of stair-stepping.
// `protect` (0..255 subject coverage, e.g. from MobileSAM) is never knocked out.
//
// `light: true` runs the same thing on WHITE instead of black — for a panel
// whose art sits on a white background that should read as transparent
// (owner). Luminance is simply mirrored (255 − lum), so a big open white
// expanse is knocked out with the same ramp and the same large-swath rule,
// and a white highlight on the subject, or any small bounded white area, is
// left to print.
export function blackSwathKeepMask(
  rgba: Uint8ClampedArray | Uint8Array, w: number, h: number,
  opts?: { minAreaFrac?: number; full?: number; none?: number; protect?: Uint8Array | null; step?: number; light?: boolean; smoothPx?: number },
): Uint8Array {
  const full = opts?.full ?? DBOX_KO_FULL, none = opts?.none ?? DBOX_KO_NONE;
  const minAreaFrac = opts?.minAreaFrac ?? 0.02;          // ≥2% of the panel
  const protect = opts?.protect ?? null;
  const light = opts?.light === true;
  const lumOf = (i: number) => {
    const l = 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
    return light ? 255 - l : l;
  };
  // The ramp reads a LOCALLY SMOOTHED luminance, never the raw pixel. A photo's
  // black background carries ±5-10 levels of grain and JPEG noise; the ramp
  // spans only 24 levels (full→none), so read per pixel it multiplies that
  // noise ten-fold into the alpha — and alpha is what the color, W1 and V1
  // all print from. The result on press was a speckled, banded image
  // ("grainy and liney"). Averaging the luminance over ~0.7 mm (radius
  // `smoothPx`, default 1/300 of the panel's short side: 8 px at 300 dpi)
  // takes the grain out while the swath's own edge stays a soft ramp. Near
  // the subject the smoothed luminance RISES (bright neighbors), so the few
  // swath pixels along its edge print rather than knock out — a hair of the
  // black stays, which is the safe side; the subject never loses ink.
  const smoothPx = Math.max(0, Math.round(opts?.smoothPx ?? (Math.min(w, h) / 300)));
  const keep = new Uint8Array(w * h).fill(255);
  // Coarse analysis grid — "large swath" doesn't need per-pixel connectivity,
  // and this keeps the labeling cheap on a 9-megapixel panel.
  const step = Math.max(1, opts?.step ?? (Math.round(Math.min(w, h) / 512) || 1));
  const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
  const dark = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(w - 1, gx * step + (step >> 1)), y = Math.min(h - 1, gy * step + (step >> 1));
      const i = (y * w + x) * 4;
      if (rgba[i + 3]! <= 4) continue;                     // already transparent
      if (protect && protect[y * w + x]! >= 128) continue; // subject — hands off
      if (lumOf(i) < none) dark[gy * gw + gx] = 1;
    }
  }
  // Label connected dark regions (4-connectivity, iterative flood fill).
  const label = new Int32Array(gw * gh).fill(-1);
  const stack = new Int32Array(gw * gh);
  const areas: number[] = [];
  for (let start = 0; start < dark.length; start++) {
    if (!dark[start] || label[start] >= 0) continue;
    const id = areas.length;
    let sp = 0, area = 0;
    stack[sp++] = start; label[start] = id;
    while (sp > 0) {
      const c = stack[--sp]!; area++;
      const cx = c % gw, cy = (c / gw) | 0;
      if (cx > 0 && dark[c - 1] && label[c - 1] < 0) { label[c - 1] = id; stack[sp++] = c - 1; }
      if (cx < gw - 1 && dark[c + 1] && label[c + 1] < 0) { label[c + 1] = id; stack[sp++] = c + 1; }
      if (cy > 0 && dark[c - gw] && label[c - gw] < 0) { label[c - gw] = id; stack[sp++] = c - gw; }
      if (cy < gh - 1 && dark[c + gw] && label[c + gw] < 0) { label[c + gw] = id; stack[sp++] = c + gw; }
    }
    areas.push(area);
  }
  const minCells = (minAreaFrac * w * h) / (step * step);
  const big = areas.map((a) => a >= minCells);
  if (!big.some(Boolean)) return keep;                     // no swath — nothing to do
  // Smoothed luminance plane (separable box mean, radius smoothPx, windows
  // clamped at the panel edge). Transparent pixels contribute nothing.
  const lumPlane = new Uint8Array(w * h);
  for (let idx = 0, i = 0; idx < w * h; idx++, i += 4) lumPlane[idx] = rgba[i + 3]! <= 4 ? 255 : Math.round(lumOf(i));
  const smooth = smoothPx > 0 ? boxMeanPlane(lumPlane, w, h, smoothPx) : lumPlane;
  // Apply the luminance ramp, but only inside a big region.
  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, (y / step) | 0);
    for (let x = 0; x < w; x++) {
      const gi = gy * gw + Math.min(gw - 1, (x / step) | 0);
      const id = label[gi]!;
      if (id < 0 || !big[id]) continue;
      const idx = y * w + x, i = idx * 4;
      if (rgba[i + 3]! <= 4) continue;
      if (protect && protect[idx]! >= 128) continue;
      const lum = smooth[idx]!;
      if (lum >= none) continue;
      const k = lum <= full ? 0 : (lum - full) / (none - full);
      const scaled = Math.round(k * 255);
      if (scaled < keep[idx]!) keep[idx] = scaled;
    }
  }
  return keep;
}

// Alpha after knockout for one pixel. Exported so the ramp is unit-testable.
export function blackKnockoutAlpha(
  r: number, g: number, b: number, a: number, full = DBOX_KO_FULL, none = DBOX_KO_NONE,
): number {
  if (a <= 0) return 0;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;      // Rec.601 luminance
  if (lum >= none) return a;                           // light enough — print it
  if (lum <= full) return 0;                           // substrate black — no ink
  return Math.round(a * ((lum - full) / (none - full)));
}

// Mean of a single-channel 8-bit plane over a (2r+1)² window (separable box
// filter, running sums, window clamped at the edges so the border is the mean
// of what is there). Used to read the knockout ramp off smoothed luminance.
export function boxMeanPlane(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0, cnt = 0;
    for (let k = 0; k <= Math.min(w - 1, r); k++) { sum += src[row + k]!; cnt++; }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const add = x + r + 1, drop = x - r;
      if (add < w) { sum += src[row + add]!; cnt++; }
      if (drop >= 0) { sum -= src[row + drop]!; cnt--; }
    }
  }
  const out = new Uint8Array(w * h);
  const colSum = new Float64Array(w), colCnt = new Int32Array(w);
  for (let k = 0; k <= Math.min(h - 1, r); k++) for (let x = 0; x < w; x++) { colSum[x] += tmp[k * w + x]!; colCnt[x]++; }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) out[row + x] = Math.round(colSum[x]! / colCnt[x]!);
    const add = y + r + 1, drop = y - r;
    if (add < h) for (let x = 0; x < w; x++) { colSum[x] += tmp[add * w + x]!; colCnt[x]++; }
    if (drop >= 0) for (let x = 0; x < w; x++) { colSum[x] -= tmp[drop * w + x]!; colCnt[x]--; }
  }
  return out;
}

// Erode a single-channel 8-bit plane by `r` px (separable min filter). Any pixel
// within `r` of a zero pixel — OR within `r` of the plane edge — drops to 0, so
// bright (255 = full ink) regions shrink inward by `r`. This is the choke.
export function chokePlane(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src;
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let mn = (x - r < 0 || x + r > w - 1) ? 0 : 255;   // edge of sheet counts as empty
      const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
      for (let k = lo; k <= hi && mn > 0; k++) { const v = src[row + k]!; if (v < mn) mn = v; }
      tmp[row + x] = mn;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let mn = (y - r < 0 || y + r > h - 1) ? 0 : 255;
      const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
      for (let k = lo; k <= hi && mn > 0; k++) { const v = tmp[k * w + x]!; if (v < mn) mn = v; }
      out[y * w + x] = mn;
    }
  }
  return out;
}
// key, label, top offset from the sheet top (mm), print height (mm). Widths
// span the FULL 306 mm sheet so art bleeds 3 mm past the side trims; no
// top/bottom bleed. Panel E (bottom flap) is no-print and never drawn.
// W1/V1 mirror each panel's artwork alpha (see spot-plate rules above).
//
// SECTIONS (owner spec, 2026-09-30, supersedes the 572 mm sheet and its bleed
// into the fold zones): top offset 0-2 (no art), A 2-47, B 52-262, C 267-312,
// D 317-525, E 530-575 (no-print). The art is EXACTLY the section — the top
// offset and the 5 mm breaks between sections are hard and carry NO ART:
// every panel is clipped to its own rectangle on the vector PDF and rendered
// into a panel-sized canvas on the raster outputs, so nothing can land in a
// break. Left/right bleed remains 3 mm via the full 306 mm width.
export const DIVINITY_BOX_PANELS = [
  { key: 'a', label: 'A', topMm: DBOX_TOP_OFFSET_MM, hMm: 45,  wMm: DBOX_SHEET_W_MM },
  { key: 'b', label: 'B', topMm: 52,  hMm: 210, wMm: DBOX_SHEET_W_MM },
  { key: 'c', label: 'C', topMm: 267, hMm: 45,  wMm: DBOX_SHEET_W_MM },
  { key: 'd', label: 'D', topMm: 317, hMm: 208, wMm: DBOX_SHEET_W_MM },
] as const;
// The no-print breaks between the panels (mm from the top), for the checks.
// Every printable panel is followed by one (the last sits between D and E).
export const DIVINITY_BOX_BREAKS_MM = DIVINITY_BOX_PANELS.map((p) => ({
  topMm: p.topMm + p.hMm, hMm: DBOX_BREAK_MM,
}));
export const DIVINITY_BOX_SHEET_MM = { wMm: DBOX_SHEET_W_MM, hMm: DBOX_SHEET_H_MM, topOffsetMm: DBOX_TOP_OFFSET_MM } as const;

// FOLDED workflow (owner, 2026-12-27): the box is no longer printed as a flat
// — the flat blank's surface was never consistent and a head was lost to it.
// The boxes are folded up, ready to ship, and printed ONE PANEL AT A TIME in
// the 3D-printed jig (docs/jigs/divinity-box-jig). Neither 45 mm side is
// printed any more (owner: "we will not be printing face C at all, we will
// print a sheet of stickers for that") — both get crystal stickers — and E
// is the glue tab. The two big faces are RENAMED for the jig:
//   A = the old B (306 × 210), B = the old D (306 × 208).
// The storage slots keep their old keys (b, d) so a saved job's art stays
// attached. Each panel is its own file: a panel-sized page in the PDF and a
// panel-sized TIFF, composited by the SAME compositor as the flat (rules 1–6,
// 8–10 unchanged), with the 3 mm side bleed kept unless `sideBleed` is off.
export const DIVINITY_BOX_FOLDED_PANELS = [
  { key: 'b', label: 'A', hMm: 210 },
  { key: 'd', label: 'B', hMm: 208 },
] as const;
export type DivinityBoxPanelKey = 'a' | 'b' | 'c' | 'd';
interface DboxLayout {
  wMm: number; hMm: number;
  panels: readonly { key: DivinityBoxPanelKey; label: string; topMm: number; hMm: number; wMm: number }[];
}
/** The canvas and panel rectangles a box job composes into: the whole flat,
 *  or ONE folded panel (`panel`) on a page of its own size. */
export function divinityBoxLayout(opts: Pick<DivinityBoxOptions, 'layout' | 'sideBleed'>, panel?: DivinityBoxPanelKey): DboxLayout {
  if ((opts.layout ?? 'flat') === 'flat' && !panel) {
    return { wMm: DBOX_SHEET_W_MM, hMm: DBOX_SHEET_H_MM, panels: DIVINITY_BOX_PANELS };
  }
  const wMm = opts.sideBleed === false ? DBOX_TRIM_W_MM : DBOX_SHEET_W_MM;
  const fp = DIVINITY_BOX_FOLDED_PANELS.find((p) => p.key === panel) ?? DIVINITY_BOX_FOLDED_PANELS[0];
  return { wMm, hMm: fp.hMm, panels: [{ key: fp.key, label: fp.label, topMm: 0, hMm: fp.hMm, wMm }] };
}

export interface DivinityBoxArt { bytes: Uint8Array; page?: number }
export interface DivinityBoxOptions {
  a?: DivinityBoxArt | null; b?: DivinityBoxArt | null; c?: DivinityBoxArt | null; d?: DivinityBoxArt | null;
  fit?: 'cover' | 'contain' | 'stretch';   // how each panel's art fills its panel (default cover)
  whiteUnder?: boolean;    // spot "W1" white under-base behind each panel (default true — black box)
  // Knock LARGE swaths of black out of the plate so the box's own black shows
  // through and no white/color is wasted there (default ON). Only big open
  // black expanses qualify — never the blacks on the subject or in bounded
  // background elements.
  knockoutBlack?: boolean;
  knockoutMinAreaFrac?: number;   // how big a black region must be (default 0.02 = 2% of the panel)
  protectSubject?: boolean;       // use MobileSAM to shield the subject (default ON when models are installed)
  /** Per panel: the art sits on a WHITE background that should read as
   *  transparent. A large open white expanse is knocked out the same way a
   *  black one is (same ramp, same large-swath rule, subject protected), so
   *  no white, no varnish and no color land there and the black box shows. */
  whiteBg?: Partial<Record<'a' | 'b' | 'c' | 'd', boolean>>;
  varnish?: boolean;       // spot "V1" gloss varnish wherever the art prints, unchoked (default false)
  foldMarks?: boolean;     // fold ticks in the no-print gaps (default true)
  /** Resolution of the W1/V1 plates in the LAYOUT PDF (default 150). The TIFF
   *  and the proof take their own `dpi`. */
  spotDpi?: number;
  /** Build the W1/V1 plates into the layout PDF. Default true. The editor
   *  passes false for its live PREVIEW: the plates need the full compositor
   *  (pdf.js renders, the knockout, the subject segmentation), which is far
   *  too slow to run on every keystroke and invisible in the preview anyway —
   *  white under the art on white paper. Export always builds them. */
  spotPlates?: boolean;
  /** 'folded' (the shop's workflow since 2026-12-27): one page / one TIFF per
   *  printed panel — A (old B, 210), B (old D, 208) — for the box printed
   *  folded in the jig; the sides take stickers. 'flat': the legacy flat. */
  layout?: 'flat' | 'folded';
  /** Folded only: keep the 3 mm bleed left and right (306 wide, default) or
   *  cut the panel to its 300 trim. */
  sideBleed?: boolean;
}

export async function imposeDivinityBox(opts: DivinityBoxOptions): Promise<Uint8Array> {
  if ((opts.layout ?? 'flat') === 'folded') return imposeDivinityBoxFolded(opts);
  return imposeDivinityBoxFlat(opts);
}

/* FOLDED: one page per printed panel, each page exactly the panel (306 or
   300 × its height), art clipped to it, W1/V1 as real plates from the same
   compositor run on that panel alone. Panels with no art are left out; a job
   with no art at all gets one blank A page so there is something to show. */
async function imposeDivinityBoxFolded(opts: DivinityBoxOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument } = PL;
  const MM = PT / 25.4;
  const fit = opts.fit ?? 'cover';
  const out = await PDFDocument.create();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let colorSrc: any = null;
  const keys = DIVINITY_BOX_FOLDED_PANELS.filter((p) => opts[p.key]?.bytes).map((p) => p.key);
  if (!keys.length) keys.push(DIVINITY_BOX_FOLDED_PANELS[0].key);
  for (const key of keys) {
    const L = divinityBoxLayout(opts, key);
    const pageW = L.wMm * MM, pageH = L.hMm * MM;
    const pg = out.addPage([pageW, pageH]);
    const art = opts[key];
    let drawn = false;
    if (art?.bytes) {
      try {
        const src = await PDFDocument.load(art.bytes.slice(), { ignoreEncryption: true });
        const pages = src.getPages();
        if (pages.length) {
          const idx = Math.min(pages.length, Math.max(1, Math.round(art.page ?? 1))) - 1;
          const p = pages[idx]!;
          const [emb] = await out.embedPages([p]);
          const sz = p.getSize();
          if (!colorSrc) colorSrc = src;
          let dw = pageW, dh = pageH, dx = 0, dy = 0;
          if (fit !== 'stretch' && sz.width && sz.height) {
            const sc = fit === 'cover' ? Math.max(pageW / sz.width, pageH / sz.height) : Math.min(pageW / sz.width, pageH / sz.height);
            dw = sz.width * sc; dh = sz.height * sc; dx = (pageW - dw) / 2; dy = (pageH - dh) / 2;
          }
          pg.pushOperators(PL.pushGraphicsState(), PL.rectangle(0, 0, pageW, pageH), PL.clip(), PL.endPath());
          pg.drawPage(emb!, { x: dx, y: dy, width: dw, height: dh });
          pg.pushOperators(PL.popGraphicsState());
          drawn = true;
        }
      } catch { /* unreadable art: blank panel page */ }
    }
    if (drawn && opts.spotPlates !== false && (opts.whiteUnder !== false || opts.varnish)) {
      let plate: Awaited<ReturnType<typeof composeDivinityBox>> | null = null;
      try { plate = await composeDivinityBoxPanel(opts, opts.spotDpi ?? 150, key); } catch { plate = null; }
      if (plate) {
        const cache: SepCache = new Map();
        if (opts.whiteUnder !== false) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 4, 'W1', { r: 1, g: 1, b: 1 }, true, pageW, pageH);
        if (opts.varnish) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 5, 'V1', { r: 0.85, g: 0.86, b: 0.92 }, false, pageW, pageH);
      }
    }
  }
  if (colorSrc) await carryColorContext(colorSrc, out);
  return out.save();
}

async function imposeDivinityBoxFlat(opts: DivinityBoxOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument, rgb } = PL;
  const MM = PT / 25.4;
  const fit = opts.fit ?? 'cover';
  const sheetW = DBOX_SHEET_W_MM * MM, sheetH = DBOX_SHEET_H_MM * MM;

  const out = await PDFDocument.create();
  const pg = out.addPage([sheetW, sheetH]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let colorSrc: any = null;

  interface Placed { x: number; y: number; w: number; h: number }
  const placedPanels: Placed[] = [];

  // Draw each panel's artwork (art is appended → sits above the white base).
  for (const panel of DIVINITY_BOX_PANELS) {
    const art = opts[panel.key];
    if (!art?.bytes) continue;
    let src, emb, sz;
    try {
      src = await PDFDocument.load(art.bytes.slice(), { ignoreEncryption: true });
      const pages = src.getPages();
      if (!pages.length) continue;
      const idx = Math.min(pages.length, Math.max(1, Math.round(art.page ?? 1))) - 1;
      const p = pages[idx]!;
      [emb] = await out.embedPages([p]);
      sz = p.getSize();
    } catch { continue; }
    if (!colorSrc) colorSrc = src;

    const cellW = panel.wMm * MM, cellH = panel.hMm * MM;
    const cellX = (sheetW - cellW) / 2;                       // full width, centered
    const cellY = sheetH - panel.topMm * MM - cellH;          // PDF bottom-up
    placedPanels.push({ x: cellX, y: cellY, w: cellW, h: cellH });

    let dw = cellW, dh = cellH, dx = cellX, dy = cellY;
    if (fit !== 'stretch' && sz.width && sz.height) {
      const s = fit === 'cover' ? Math.max(cellW / sz.width, cellH / sz.height) : Math.min(cellW / sz.width, cellH / sz.height);
      dw = sz.width * s; dh = sz.height * s; dx = cellX + (cellW - dw) / 2; dy = cellY + (cellH - dh) / 2;
    }
    // Always clipped to the panel: the breaks between panels are hard no-print
    // zones, so nothing of the art — cover overflow or otherwise — may cross.
    pg.pushOperators(PL.pushGraphicsState(), PL.rectangle(cellX, cellY, cellW, cellH), PL.clip(), PL.endPath());
    pg.drawPage(emb, { x: dx, y: dy, width: dw, height: dh });
    pg.pushOperators(PL.popGraphicsState());
  }

  // Spot separations: REAL plates, never panel rectangles. W1 and V1 come from
  // the same compositor as the TIFF — W1 is the art's alpha, choked; V1 is
  // the art's alpha at full extent, the sealant over the print — drawn as
  // Separation images over the sheet, W1 prepended beneath the art and V1
  // appended above it.
  // (A rectangle flood put white and varnish over every empty part of a
  // panel; invariant 5 says ink only where the art has ink.) The compositor
  // needs pdf.js and a canvas; where there is none (tests), the plates are
  // simply omitted rather than flooded.
  if (opts.spotPlates !== false && (opts.whiteUnder !== false || opts.varnish) && placedPanels.length) {
    let plate: Awaited<ReturnType<typeof composeDivinityBox>> | null = null;
    try { plate = await composeDivinityBox(opts, opts.spotDpi ?? 150); } catch { plate = null; }
    if (plate) {
      const cache: SepCache = new Map();
      if (opts.whiteUnder !== false) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 4, 'W1', { r: 1, g: 1, b: 1 }, true, sheetW, sheetH);
      if (opts.varnish) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 5, 'V1', { r: 0.85, g: 0.86, b: 0.92 }, false, sheetW, sheetH);
    }
  }

  // Fold ticks on the break centers (short edge ticks; never over artwork).
  if (opts.foldMarks !== false) {
    const tick = 0.22 * PT, w = 0.5;
    for (const f of DBOX_FOLDS_MM) {
      const y = sheetH - f * MM;
      pg.drawLine({ start: { x: 0, y }, end: { x: tick, y }, thickness: w, color: rgb(0, 0, 0) });
      pg.drawLine({ start: { x: sheetW - tick, y }, end: { x: sheetW, y }, thickness: w, color: rgb(0, 0, 0) });
    }
  }

  if (colorSrc) await carryColorContext(colorSrc, out);
  return out.save();
}

// Render the box as an UNCOMPRESSED, INTERLEAVED TIFF the RIP can open: an 8-bit
// RGB image with a transparency alpha and the W1 (white under-base) / V1
// (varnish) spot channels, IN ORDER — samples are R, G, B, A, W1, V1. RGB (not
// CMYK/Separated) is what Photoshop and the RIP open; a Separated TIFF reports
// "unsupported color space". The alpha carries the artwork's transparency, and
// white/varnish follow it everywhere, so anywhere there's no art — an empty
// panel, the gaps between panels, the non-printable flap, around a logo — prints
// NOTHING and the black box shows through (never a black or white block). The
// white is choked 3 px. Browser-only (pdf.js + canvas).
// Shared compositor for BOTH box outputs: the production TIFF and the proof
// PDF. Returns interleaved R,G,B,A,W1,V1 at `dpi` with the spots as INK LEVEL
// (255 = full ink) — the TIFF inverts them to Photoshop spot polarity, the PDF
// uses them as Separation tints directly.
export async function composeDivinityBox(
  opts: DivinityBoxOptions, dpi: number,
): Promise<{ W: number; H: number; spp: number; buf: Uint8Array }> {
  return composeDivinityLayout(opts, dpi, divinityBoxLayout({ layout: 'flat' }));
}
/** ONE folded panel on its own canvas (306 or 300 × its height) — the same
 *  compositor, the same rules; only the canvas and the panel list differ. */
export async function composeDivinityBoxPanel(
  opts: DivinityBoxOptions, dpi: number, panel: DivinityBoxPanelKey,
): Promise<{ W: number; H: number; spp: number; buf: Uint8Array }> {
  return composeDivinityLayout(opts, dpi, divinityBoxLayout({ layout: 'folded', sideBleed: opts.sideBleed }, panel));
}
async function composeDivinityLayout(
  opts: DivinityBoxOptions, dpi: number, L: DboxLayout,
): Promise<{ W: number; H: number; spp: number; buf: Uint8Array }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }

  const pxPerMm = dpi / 25.4;
  const W = Math.max(1, Math.round(L.wMm * pxPerMm));
  const H = Math.max(1, Math.round(L.hMm * pxPerMm));
  // RGB + a transparency alpha + the two spot channels the RIP needs, IN ORDER:
  // R G B A W1 V1. RGB (not CMYK) so it opens; the alpha carries the artwork's
  // transparency so empty areas print NOTHING (the black box shows) instead of
  // black; W1/V1 follow that same transparency. Photoshop shows the alpha as the
  // checkerboard, so the Channels panel still reads R,G,B,W1,V1.
  const spp = 6;                                     // R G B A W1 V1
  const buf = new Uint8Array(W * H * spp);           // all zero → transparent, no ink (black substrate shows)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mkCanvas = (w: number, h: number): any =>
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });

  for (const panel of L.panels) {
    const art = opts[panel.key];
    if (!art?.bytes) continue;
    let img: Uint8ClampedArray, pwPx: number, phPx: number;
    let keepMask: Uint8Array | null = null;
    try {
      const doc = await pdfjs.getDocument({ data: art.bytes.slice() }).promise;
      const page = await doc.getPage(Math.max(1, Math.round(art.page ?? 1)));
      pwPx = Math.max(1, Math.round(panel.wMm * pxPerMm));
      phPx = Math.max(1, Math.round(panel.hMm * pxPerMm));
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.max(pwPx / vp1.width, phPx / vp1.height);   // cover-fit
      const vp = page.getViewport({ scale });
      // Render the cover-scaled art DIRECTLY into the panel-sized canvas with a
      // centering (crop) transform — a single render, no intermediate drawImage.
      // This is critical: a two-step render-then-drawImage-crop can FLATTEN the
      // alpha to fully opaque in some canvas engines, which makes W1 (= alpha)
      // flood the whole panel with white. Rendering straight in keeps every
      // transparent pixel transparent. DO NOT reintroduce a drawImage crop here.
      const pc = mkCanvas(pwPx, phPx);
      const pctx = pc.getContext('2d');
      // Crop-center with an INTEGER translate: browser canvases render large
      // images in tiles, and a fractional offset makes every tile boundary land
      // between pixels — the smoothing leaves alpha ~250-254 seams that print
      // as lines in the white plate ("tons of lines in the print").
      const tx = Math.round(-(vp.width - pwPx) / 2), ty = Math.round(-(vp.height - phPx) / 2);
      await page.render({ canvasContext: pctx, viewport: vp, transform: [1, 0, 0, 1, tx, ty], background: 'rgba(0,0,0,0)' }).promise;
      img = pctx.getImageData(0, 0, pwPx, phPx).data;
      const whiteBg = opts.whiteBg?.[panel.key] === true;
      if (opts.knockoutBlack !== false || whiteBg) {
        // Protect the subject first when the segmentation models are deployed,
        // so a character's black costume (or white shirt) is never mistaken
        // for a background swath. Without them we still only knock out large
        // regions.
        const protect = opts.protectSubject === false ? null
          : await subjectMask(pc, pwPx, phPx, img, `dbox:${panel.key}:${pwPx}x${phPx}`);
        const minAreaFrac = opts.knockoutMinAreaFrac ?? 0.02;
        if (opts.knockoutBlack !== false) keepMask = blackSwathKeepMask(img, pwPx, phPx, { minAreaFrac, protect });
        if (whiteBg) {
          // The white background: knocked out like a black swath, luminance
          // mirrored. Combined with the black keep as a minimum so both go.
          const wk = blackSwathKeepMask(img, pwPx, phPx, { minAreaFrac, protect, light: true });
          if (!keepMask) keepMask = wk;
          else for (let i = 0; i < wk.length; i++) if (wk[i]! < keepMask[i]!) keepMask[i] = wk[i]!;
        }
      }
    } catch { continue; }

    const topPx = Math.round(panel.topMm * pxPerMm);
    for (let yy = 0; yy < phPx; yy++) {
      const sy = topPx + yy; if (sy < 0 || sy >= H) continue;
      for (let xx = 0; xx < pwPx && xx < W; xx++) {
        const si = (sy * W + xx) * spp;
        const pi = (yy * pwPx + xx) * 4;
        // Artwork transparency, with a SEAM GUARD at the extremes only:
        // canvas tile seams leave alpha at ~250-254 inside solid art (prints as
        // lines in the white plate) and stray ~1-5 in empty space. Snap those
        // slivers to 255/0. Genuine anti-aliased edges sweep the full range and
        // are untouched — this is NOT edge tracing (see CLAUDE.md rule 6).
        const rawA = img[pi + 3]!;
        let aByte = rawA >= 250 ? 255 : rawA <= 5 ? 0 : rawA;
        // Black knockout: LARGE swaths of black print as bare substrate — no
        // color, no W1, no V1 (they mirror this alpha). Only big open black
        // expanses qualify; blacks on the subject or in bounded elements are
        // untouched (see blackSwathKeepMask).
        if (keepMask && aByte > 0) {
          const k = keepMask[yy * pwPx + xx]!;
          if (k < 255) aByte = Math.round((aByte * k) / 255);
        }
        // UNION compositing: only pixels with ink write. The panels no longer
        // touch (5 mm hard breaks), but a transparent pixel must still never
        // erase anything underneath.
        if (aByte === 0) continue;
        // RGB straight from the artwork (channels 0,1,2 = R,G,B).
        buf[si] = img[pi]!;
        buf[si + 1] = img[pi + 1]!;
        buf[si + 2] = img[pi + 2]!;
        buf[si + 3] = aByte;                          // A: transparency — empty areas stay transparent, never black
        // White under-base (W1, channel 4) and gloss varnish (V1, channel 5)
        // mirror the artwork's alpha EXACTLY — the same pixels, no thresholds,
        // no edge tracing, no reprocessing. Treat it like any other image: what
        // Photoshop gives you when you load the layer transparency as a
        // selection and fill it 100,100,100,100 — solid over opaque art
        // (alpha 255 = full ink), smooth anti-aliased edges identical to the
        // RGB's own edges, nothing where transparent. Ink AMOUNT on press is
        // the RIP's job (density/Percent/layers), not the file's. Stored as
        // INK LEVEL here (255 = full ink); INVERTED to Photoshop spot-channel
        // polarity (0/black = 100% ink) in one pass at the end.
        // THE VARNISH IS WHEREVER THE PRINT IS, AT FULL EXTENT: it is the
        // sealant over the printed image, so it is NOT choked (owner: "choking
        // the white is fine, not the varnish"). Only W1 pulls in, below.
        const spotInk = aByte;
        if (opts.whiteUnder !== false) buf[si + 4] = spotInk;
        if (opts.varnish) buf[si + 5] = spotInk;
      }
    }
  }

  // Choke the white under-base (W1, channel 4) inward by DBOX_WHITE_CHOKE_PX so
  // no white halo shows past the art. Runs on INK LEVEL (bright = ink), before
  // the polarity inversion below. Color (RGB), transparency (A) AND THE
  // VARNISH (V1) keep full extent — only the white plate pulls in. The
  // varnish is the sealant over the print and has to reach its edge.
  if (opts.whiteUnder !== false && DBOX_WHITE_CHOKE_PX > 0) {
    const plane = new Uint8Array(W * H);
    for (let i = 0, p = 4; i < W * H; i++, p += spp) plane[i] = buf[p]!;
    const choked = chokePlane(plane, W, H, DBOX_WHITE_CHOKE_PX);
    for (let i = 0, p = 4; i < W * H; i++, p += spp) buf[p] = choked[i]!;
  }

  return { W, H, spp, buf };
}

export async function divinityBoxTiff(opts: DivinityBoxOptions & { dpi?: number; panel?: DivinityBoxPanelKey }): Promise<Uint8Array> {
  const { encodeRgbSpotTiff } = await import('./tiff');
  const dpi = opts.dpi ?? 300;
  // `panel`: ONE folded panel on its own canvas — the file the jig workflow
  // prints. Otherwise the whole flat.
  const { W, H, spp, buf } = opts.panel
    ? await composeDivinityBoxPanel(opts, dpi, opts.panel)
    : await composeDivinityBox(opts, dpi);

  // SPOT-CHANNEL POLARITY — DO NOT CHANGE: Photoshop spot channels are like a
  // layer mask filled with black where ink prints: 0 (black) = 100% ink,
  // 255 (white) = no ink. Invert BOTH W1 and V1 from ink level to that
  // convention, across the whole sheet — so art areas go black (full ink) and
  // empty panels/gaps/flap read white (NO ink). Without this inversion the
  // plates read backwards and white/varnish dump onto every empty space.
  for (let i = 0, p = 4; i < W * H; i++, p += spp) {
    buf[p] = 255 - buf[p]!;         // W1
    buf[p + 1] = 255 - buf[p + 1]!; // V1
  }

  // R G B A W1 V1 — alpha:true writes the transparency as the first extra sample.
  // Tagged sRGB (tag 34675) so Photoshop/RIPs read the colors as-is instead of
  // assigning the working space to an untagged file (which shifts every color).
  const { srgbProfile } = await import('./srgb-profile');
  return encodeRgbSpotTiff({ width: W, height: H, interleaved: buf, spotNames: ['W1', 'V1'], alpha: true, iccProfile: srgbProfile(), dpi });
}

/** The folded workflow's files: one TIFF per printed panel that has art,
 *  named by the jig's letters (A = 210, B = 208). */
export async function divinityBoxFoldedTiffs(opts: DivinityBoxOptions & { dpi?: number }): Promise<{ key: DivinityBoxPanelKey; label: string; name: string; bytes: Uint8Array }[]> {
  const out: { key: DivinityBoxPanelKey; label: string; name: string; bytes: Uint8Array }[] = [];
  for (const p of DIVINITY_BOX_FOLDED_PANELS) {
    if (!opts[p.key]?.bytes) continue;
    const bytes = await divinityBoxTiff({ ...opts, layout: 'folded', panel: p.key });
    out.push({ key: p.key, label: p.label, name: `divinity-box-panel-${p.label}.tif`, bytes });
  }
  return out;
}

// ── Trim to artwork ─────────────────────────────────────────────────────────
// Design tools export from a template at FULL SHEET size with the art sitting
// in one spot, so ganging that page tiles mostly empty paper (the art lands
// tiny inside its cell). These find the artwork's real bounds and crop the page
// to them, so the gang tools place the ART, not the sheet.

// Pure pixel scan — exported so the bounds logic is unit-testable without a
// canvas. Ink = any pixel that is neither transparent nor (near-)white.
export function inkBoundsFromPixels(
  data: Uint8ClampedArray | Uint8Array, w: number, h: number, whiteAt = 250,
): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3]! <= 4) continue;                                        // transparent
      if (data[i]! > whiteAt && data[i + 1]! > whiteAt && data[i + 2]! > whiteAt) continue;  // white
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

export interface TrimToArtworkOptions {
  page?: number;      // 1-based page to measure (default 1)
  dpi?: number;       // scan resolution (default 150 — plenty for bounds)
  padIn?: number;     // keep this much paper around the art (default 0)
}

// Crop every page's boxes to the artwork bounds measured on `page`.
// Browser-only (pdf.js + canvas); returns the input unchanged if it can't scan.
export async function trimToArtwork(bytes: Uint8Array, opts?: TrimToArtworkOptions): Promise<Uint8Array> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfjs: any = await import('pdfjs-dist');
    try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
    const { PDFDocument } = await import('pdf-lib');

    const dpi = opts?.dpi ?? 150;
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const pageNo = Math.min(doc.numPages, Math.max(1, Math.round(opts?.page ?? 1)));
    const pg = await doc.getPage(pageNo);
    const scale = dpi / 72;
    const vp = pg.getViewport({ scale });
    const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    await pg.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
    const b = inkBoundsFromPixels(ctx.getImageData(0, 0, w, h).data, w, h);
    if (!b) return bytes;                                   // blank page — nothing to trim

    // Canvas px → PDF points (y is flipped), relative to the page's own box.
    const out = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
    const pages = out.getPages();
    const target = pages[pageNo - 1] ?? pages[0]!;
    const mb = target.getMediaBox();
    const pad = Math.max(0, opts?.padIn ?? 0) * PT;
    const left = mb.x + b.x0 / scale - pad;
    const right = mb.x + (b.x1 + 1) / scale + pad;
    const top = mb.y + mb.height - b.y0 / scale + pad;
    const bottom = mb.y + mb.height - (b.y1 + 1) / scale - pad;
    const cw = right - left, ch = top - bottom;
    if (!(cw > 1 && ch > 1)) return bytes;
    // Already essentially the whole page — leave it alone.
    if (cw >= mb.width - 1 && ch >= mb.height - 1) return bytes;
    for (const p of pages) { p.setMediaBox(left, bottom, cw, ch); p.setCropBox(left, bottom, cw, ch); }
    return out.save();
  } catch { return bytes; }                                  // never break an export
}

// ── Background removal (MobileSAM) ──────────────────────────────────────────
// Isolate the subject and drop everything else to transparent. On a black box
// that means the subject floats on the substrate's own black; on a sticker it
// means a clean die-cut. Runs entirely in the browser (see src/lib/sam.ts) and
// degrades gracefully to a no-op when the models are not deployed.

// Soften a binary mask into 0..255 coverage with a separable box blur, so the
// cut edge is anti-aliased instead of stair-stepped (the same reason we never
// re-threshold artwork alpha — CLAUDE.md rule 6). Exported for testing.
export function featherMask(mask: Uint8Array, w: number, h: number, r = 1): Uint8Array {
  const out = new Uint8Array(w * h);
  if (r <= 0) { for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 255 : 0; return out; }
  const tmp = new Float32Array(w * h);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {                       // horizontal pass
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += mask[row + Math.min(w - 1, Math.max(0, k))] ? 1 : 0;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      const drop = mask[row + Math.min(w - 1, Math.max(0, x - r))] ? 1 : 0;
      const add2 = mask[row + Math.min(w - 1, Math.max(0, x + r + 1))] ? 1 : 0;
      sum += add2 - drop;
    }
  }
  for (let x = 0; x < w; x++) {                       // vertical pass
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(Math.min(1, Math.max(0, sum / win)) * 255);
      const drop = tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
      const add2 = tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
      sum += add2 - drop;
    }
  }
  return out;
}

// Multiply an RGBA buffer's alpha by mask coverage, in place. Exported for testing.
export function applyMaskAlpha(rgba: Uint8ClampedArray | Uint8Array, coverage: Uint8Array): void {
  for (let i = 0, p = 3; i < coverage.length; i++, p += 4) {
    rgba[p] = Math.round((rgba[p]! * coverage[i]!) / 255);
  }
}

/* SAM is given a box round the whole page, which describes the wall behind the
   figure exactly as well as it describes the figure — and it regularly comes
   back with the wall, so the plate keeps the setting and drops the subject.
   It reads as the whole thing running in reverse, because it is.

   Tell the two apart by the FRAME EDGE, not by the four corners: a background
   runs along the border of the picture, a subject does not. Counting the whole
   perimeter instead of four pixels is the difference between a rule that holds
   and one that a single stray pixel — or a mask that happens to stop short of
   a corner — defeats. Whichever side owns most of the border is the setting.
   Flips in place; exported for testing. */
export function orientSubjectMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  let border = 0, held = 0;
  const tally = (i: number) => { border++; if (mask[i]) held++; };
  for (let x = 0; x < w; x++) { tally(x); tally((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { tally(y * w); tally(y * w + w - 1); }
  if (border > 0 && held / border > 0.5) {
    for (let i = 0; i < mask.length; i++) mask[i] = mask[i] ? 0 : 1;
  }
  return mask;
}

// Segment the subject of an already-rendered canvas. Returns 0..255 coverage
// (255 = subject) at w×h, or null when the models aren't deployed. Shared by
// the standalone cutout and the Divinity Box's subject-aware black knockout.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function subjectMask(
  canvas: any, w: number, h: number, pixels: Uint8ClampedArray | Uint8Array,
  cacheKey?: string, featherPx = 1,
  // Pulls the matte's soft fringe in — see matteAlpha. 1 = the model's own
  // edge, higher tightens it.
  tighten = 1,
): Promise<Uint8Array | null> {
  try {
    /* U2-Net first: salient-object matting takes no prompt, so it cannot come
       back inverted, and it returns a SOFT matte — partial coverage on hair
       and edges, which is what keeps the plate boundary from stair-stepping.
       SAM is the fallback, and is genuinely better when the operator has drawn
       a box, because then the prompt is unambiguous and it outlines precisely
       what was asked for. */
    {
      const { matteAlpha } = await import('../matte');
      const cov = await matteAlpha(canvas, w, h, tighten);
      if (cov) {
        let on = 0;
        for (let i = 0; i < cov.length; i++) if (cov[i]! > 8) on++;
        if (on > 0 && on < cov.length * 0.995) return cov;
      }
    }
    const { loadSam, encodeImage, segmentBox } = await import('../sam');
    if (!(await loadSam())) return null;
    const emb = await encodeImage(cacheKey ?? `sam:${w}x${h}`, canvas);
    if (!emb) return null;
    const b = inkBoundsFromPixels(pixels, w, h);
    const mask = await segmentBox(emb, b?.x0 ?? 0, b?.y0 ?? 0, b?.x1 ?? w - 1, b?.y1 ?? h - 1);
    if (!mask || mask.w !== w || mask.h !== h) return null;
    orientSubjectMask(mask.data, w, h);
    let on = 0;
    for (let i = 0; i < mask.data.length; i++) on += mask.data[i]!;
    // Nothing found, or the "subject" is the whole frame — no usable split.
    if (on === 0 || on >= mask.data.length * 0.995) return null;
    return featherMask(mask.data, w, h, featherPx);
  } catch { return null; }
}

export interface RemoveBackgroundOptions {
  page?: number;        // 1-based page to cut out (default 1)
  dpi?: number;         // raster resolution of the result (default 300)
  // Subject prompt in page-fraction coords (0..1). Omitted = the artwork's own
  // bounding box, which is what makes this "automatic": SAM reads a box as
  // "the main object in here".
  box?: { x0: number; y0: number; x1: number; y1: number };
  featherPx?: number;   // edge softening (default 1)
  cacheKey?: string;    // reuse an embedding across retries of the same art
}

// Cut the subject out of `bytes` and return a single-page PDF at the original
// page size containing just the masked artwork. Returns the input unchanged if
// the models are unavailable or nothing could be segmented.
export async function removeBackground(bytes: Uint8Array, opts?: RemoveBackgroundOptions): Promise<Uint8Array> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfjs: any = await import('pdfjs-dist');
    try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
    const { PDFDocument } = await import('pdf-lib');

    const dpi = opts?.dpi ?? 300;
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const pageNo = Math.min(doc.numPages, Math.max(1, Math.round(opts?.page ?? 1)));
    const pg = await doc.getPage(pageNo);
    const vp1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: dpi / 72 });
    const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await pg.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
    const img = ctx.getImageData(0, 0, w, h);

    const coverage = await subjectMask(canvas, w, h, img.data, opts?.cacheKey, opts?.featherPx ?? 1);
    if (!coverage) return bytes;
    applyMaskAlpha(img.data, coverage);
    ctx.putImageData(img, 0, 0);

    const blob: Blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise<Blob>((res) => canvas.toBlob(res, 'image/png'));
    const png = new Uint8Array(await blob.arrayBuffer());

    const out = await PDFDocument.create();
    const page = out.addPage([vp1.width, vp1.height]);
    page.drawImage(await out.embedPng(png), { x: 0, y: 0, width: vp1.width, height: vp1.height });
    return out.save();
  } catch { return bytes; }                              // never break an export
}

// Proof PDF that reflects the REAL plates: the artwork as rendered plus true
// W1/V1 Separation images built from the same compositor the production TIFF
// uses — so knockout, the artwork's own alpha and the 3px white choke all show
// up in the proof instead of the old solid panel rectangles. Rasterized by
// nature (a spot plate that follows artwork alpha cannot be vector), so this is
// a separate deliverable from the fast vector layout PDF.
/* Draw one composed spot plane (W1 or V1) onto a page as an 8-bit Separation
   image over the whole sheet — a REAL plate that follows the artwork, the
   knockout and the choke, never a panel rectangle. `under` prepends it so it
   sits beneath whatever the page already holds. Shared by the proof PDF and
   the layout PDF. */
async function drawDivinitySpotPlate(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  PL: any, out: any, pg: any, cache: SepCache,
  plate: { W: number; H: number; spp: number; buf: Uint8Array }, chan: number,
  spot: string, preview: { r: number; g: number; b: number }, under: boolean,
  sheetW: number, sheetH: number,
): Promise<void> {
  const { PDFName, PDFRawStream, PDFDict } = PL;
  const { W, H, spp, buf } = plate;
  const ctx = out.context;
  const plane = new Uint8Array(W * H);
  let ink = 0;
  for (let i = 0, p = chan; i < W * H; i++, p += spp) { plane[i] = buf[p]!; if (plane[i]) ink++; }
  if (!ink) return;                                       // plate is empty
  const deflate = async (u8: Uint8Array): Promise<Uint8Array | null> => {
    try {
      if (typeof CompressionStream === 'undefined') return null;
      const cs = new CompressionStream('deflate');       // zlib wrapper = /FlateDecode
      const st = new Blob([u8 as BlobPart]).stream().pipeThrough(cs);
      return new Uint8Array(await new Response(st).arrayBuffer());
    } catch { return null; }
  };
  ensureSeparation(PL, out, pg, spot, preview, cache);
  const packed = await deflate(plane);
  // /ColorSpace is the Separation array by REF, not the resource name: a name
  // is only defined for inline images, and pdf.js rejects it on an XObject.
  const dict: Record<string, unknown> = {
    Type: 'XObject', Subtype: 'Image', Width: W, Height: H,
    BitsPerComponent: 8, ColorSpace: cache.get(spot),
  };
  if (packed) dict.Filter = 'FlateDecode';
  const ref = ctx.register(PDFRawStream.of(ctx.obj(dict), packed ?? plane));
  pg.node.normalize();
  let res = pg.node.Resources();
  if (!res) { res = ctx.obj({}); pg.node.set(PDFName.of('Resources'), res); }
  let xo = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xo) { xo = ctx.obj({}); res.set(PDFName.of('XObject'), xo); }
  const nm = `Sep${spot.replace(/[^A-Za-z0-9]/g, '')}`;
  xo.set(PDFName.of(nm), ref);
  addContentStream(PL, ctx, pg, `\nq\n${F(sheetW)} 0 0 ${F(sheetH)} 0 0 cm\n/${nm} Do\nQ\n`, under);
}

export async function divinityBoxProof(opts: DivinityBoxOptions & { dpi?: number }): Promise<Uint8Array> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const PL: any = await import('pdf-lib');
  const { PDFDocument } = PL;
  const out = await PDFDocument.create();
  if ((opts.layout ?? 'flat') === 'folded') {
    // One proof page per printed panel, each from its own single-panel composite.
    const keys = DIVINITY_BOX_FOLDED_PANELS.filter((p) => opts[p.key]?.bytes).map((p) => p.key);
    if (!keys.length) keys.push(DIVINITY_BOX_FOLDED_PANELS[0].key);
    for (const key of keys) {
      const L = divinityBoxLayout(opts, key);
      const plate = await composeDivinityBoxPanel(opts, opts.dpi ?? 150, key);
      await divinityProofPage(PL, out, plate, L.wMm, L.hMm, opts, false);
    }
    return out.save();
  }
  const plate = await composeDivinityBox(opts, opts.dpi ?? 150);   // a proof doesn't need press res
  await divinityProofPage(PL, out, plate, DBOX_SHEET_W_MM, DBOX_SHEET_H_MM, opts, !!opts.foldMarks);
  return out.save();
}
async function divinityProofPage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  PL: any, out: any, plate: { W: number; H: number; spp: number; buf: Uint8Array },
  wMm: number, hMm: number, opts: DivinityBoxOptions, foldMarks: boolean,
): Promise<void> {
  const { rgb } = PL;
  const MM = PT / 25.4;
  const sheetW = wMm * MM, sheetH = hMm * MM;
  const { W, H, spp, buf } = plate;
  const pg = out.addPage([sheetW, sheetH]);
  const cache: SepCache = new Map();

  // W1 first (under the art), then the artwork, then V1 on top.
  if (opts.whiteUnder !== false) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 4, 'W1', { r: 1, g: 1, b: 1 }, false, sheetW, sheetH);

  // Artwork RGBA → PNG, drawn at full sheet size.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H)
    : Object.assign(document.createElement('canvas'), { width: W, height: H });
  const c2d = canvas.getContext('2d');
  const id = c2d.createImageData(W, H);
  for (let i = 0, p = 0; i < W * H; i++, p += spp) {
    const q = i * 4;
    id.data[q] = buf[p]!; id.data[q + 1] = buf[p + 1]!; id.data[q + 2] = buf[p + 2]!; id.data[q + 3] = buf[p + 3]!;
  }
  c2d.putImageData(id, 0, 0);
  const blob: Blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob>((res) => canvas.toBlob(res, 'image/png'));
  const art = await out.embedPng(new Uint8Array(await blob.arrayBuffer()));
  pg.drawImage(art, { x: 0, y: 0, width: sheetW, height: sheetH });

  if (opts.varnish) await drawDivinitySpotPlate(PL, out, pg, cache, plate, 5, 'V1', { r: 0.85, g: 0.86, b: 0.92 }, false, sheetW, sheetH);

  // Fold ticks in the no-print gaps, same as the layout PDF (flat only).
  if (foldMarks) {
    const tick = 0.22 * PT, wgt = 0.5;
    for (const f of DBOX_FOLDS_MM) {
      const y = sheetH - f * MM;
      pg.drawLine({ start: { x: 0, y }, end: { x: tick, y }, thickness: wgt, color: rgb(0, 0, 0) });
      pg.drawLine({ start: { x: sheetW - tick, y }, end: { x: sheetW, y }, thickness: wgt, color: rgb(0, 0, 0) });
    }
  }
}

// ── Perfect-bound cover ─────────────────────────────────────────────────────
// A softcover wrap: BACK cover | SPINE | FRONT cover on one sheet, printed and
// wrapped round the glued book block. Spine width comes from the page count and
// the stock's caliper — get it wrong and the cover art lands off the spine.

// Spine thickness in inches. caliperPerPageIn is the thickness ONE PAGE
// contributes (a leaf is two pages, so this is half the sheet caliper);
// equivalently 1/PPI. Perfect binding needs a page count divisible by 2, and
// most binders want ≥0.125" of spine for the glue to hold.
export function spineWidthIn(pages: number, caliperPerPageIn: number, coverAllowanceIn = 0): number {
  const p = Math.max(0, Math.round(pages));
  return p * Math.max(0, caliperPerPageIn) + Math.max(0, coverAllowanceIn);
}

export interface PerfectCoverArt { bytes: Uint8Array; page?: number }

/** Reading crease, 6 mm off each spine fold — the shop standard. */
export const HINGE_DEFAULT_IN = 6 / 25.4;

export interface PerfectCoverOptions {
  // Front, back and spine are usually authored as SEPARATE files. Any that is
  // omitted falls back to a page of the pipeline's source PDF.
  front?: PerfectCoverArt | null;
  back?: PerfectCoverArt | null;
  spineArt?: PerfectCoverArt | null;
  // Reverse of the wrap (page 2). Left/right are MIRRORED from the outside, so
  // the inside front lands behind the front cover once the sheet is turned.
  insideFront?: PerfectCoverArt | null;
  insideBack?: PerfectCoverArt | null;
  insidePage?: boolean;        // force the inside sheet even with no art on it
  mirrorInside?: boolean;      // flip left<->right on the inside (default true)
  // The spine on the INSIDE is masked back to white: perfect-binding glue will
  // not bond through ink or coating. Widen the clear zone past the spine here.
  spineGlueClearIn?: number;
  // Cover art is authored with bleed on all four sides, but the SPINE-facing
  // edge must stop at the fold — its bleed would otherwise run into the spine
  // panel (and over the glue zone). Trimmed per panel: back cover's right,
  // front cover's left, inside front's right, inside back's left. Default ON.
  trimSpineBleed?: boolean;
  /* Print each crease's ABSOLUTE position, in millimeters from the sheet's left
     edge, along the top edge inside the bleed. The bleed is trimmed away, so
     these never reach the finished cover — they are there for whoever sets the
     creaser, who otherwise has to measure the fold off a proof. Default ON. */
  creaseLabels?: boolean;
  creaseLabelPt?: number;      // type size (default 4pt — it lives in the bleed)
  // Spine files are normally authored at the exact spine size with NO bleed, so
  // the art occupies the TRIM band only and is never stretched into the bleed.
  // Set this when the spine file does carry top/bottom bleed.
  spineHasBleed?: boolean;
  // When a spine file is supplied it IS the measured spine width (that is how
  // spines are authored), so it wins over the calculator by default. Turn off
  // to force the calculated width instead.
  spineFromArt?: boolean;
  /* THE PRESS SHEET the wrap prints on (11×17, 12×18, …). Omit and the page IS
     the wrap, which leaves the RIP to decide where a 13.75×10.5" cover lands on
     the 11×17 in the tray — and a Fiery answers that by rotating and scaling it
     to taste. Naming the media here imposes the wrap ourselves, centered, so the
     press has nothing left to decide. */
  mediaWIn?: number; mediaHIn?: number;
  /* Which way round the sheet is described. 'auto' (default) emits whichever
     orientation the wrap fits — the same physical sheet either way, just fed
     the other direction. */
  mediaOrient?: 'auto' | 'portrait' | 'landscape';
  trimWIn: number; trimHIn: number;      // the finished book's trim size
  pages: number;                          // interior page count (not leaves)
  caliperPerPageIn?: number;              // default 0.0025" (60# offset ≈ 400 PPI)
  coverAllowanceIn?: number;              // extra for the cover stock itself
  bleedIn?: number;                       // default 0.125"
  frontPage?: number;                     // 1-based source page for the front (default 1)
  backPage?: number;                      // default 2 when present
  spineText?: string;
  addMarks?: boolean;                     // trim marks + spine/hinge ticks
  markLenIn?: number; markOffIn?: number; markWeightPt?: number;
  /* The READING CREASE (hinge score), measured from each spine fold. The shop
     runs 6 mm; that is the shop standard and what the binder expects. Stored in
     inches like every other measurement here, so 6 / 25.4. */
  hingeIn?: number;
}

// Build the wrap. Front/back art each bleed off their outer and top/bottom
// edges; the spine keeps its own clear width so nothing important creeps in.
export async function imposePerfectCover(src: Uint8Array, opts: PerfectCoverOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument, rgb, degrees, StandardFonts } = PL;
  const bleed = (opts.bleedIn ?? 0.125) * PT;
  const trimW = opts.trimWIn * PT, trimH = opts.trimHIn * PT;
  let spine = spineWidthIn(opts.pages, opts.caliperPerPageIn ?? 0.0025, opts.coverAllowanceIn ?? 0) * PT;
  // A supplied spine file is the authored, measured spine — trust its width
  // over the calculator. Without this a mismatch magnifies a sliver of the
  // spine art across the panel (it reads as a solid black bar).
  if (opts.spineFromArt !== false && opts.spineArt?.bytes) {
    try {
      const d = await PDFDocument.load(opts.spineArt.bytes.slice(), { ignoreEncryption: true });
      const p0 = d.getPages()[Math.max(0, Math.round(opts.spineArt.page ?? 1) - 1)];
      if (p0 && p0.getSize().width > 0) spine = p0.getSize().width;
    } catch { /* unreadable — keep the calculated width */ }
  }
  // The wrap itself: back | spine | front, plus bleed all round.
  const wrapW = 2 * trimW + spine + 2 * bleed, wrapH = trimH + 2 * bleed;

  /* THE PRESS SHEET. With no media named the page IS the wrap (what this tool
     always did). Name the media and the wrap is centered on a real sheet, so the
     RIP is not left to place a 13.75 x 10.5" cover on the 11x17 in the tray —
     which it answers by rotating and scaling to taste. That is the whole cause
     of "the right size in the PDF, the wrong size out of the Fiery" on covers.

     'auto' describes the sheet in whichever orientation the wrap fits. It is
     the same physical sheet either way — 11x17 and 17x11 are one piece of paper
     fed the other direction — so this costs nothing and never rotates artwork. */
  const mediaW = Math.max(0, opts.mediaWIn ?? 0) * PT;
  const mediaH = Math.max(0, opts.mediaHIn ?? 0) * PT;
  let shW = wrapW, shH = wrapH, ox = 0, oy = 0;
  if (mediaW > 0 && mediaH > 0) {
    const EPS = 0.5;                                   // half a point of slop
    const fits = (w: number, h: number) => wrapW <= w + EPS && wrapH <= h + EPS;
    // Least waste among the orientations that fit; if neither does, the one
    // that overhangs least — the panel warns, and an overhang is visible.
    const slack = (w: number, h: number) => Math.min(w - wrapW, h - wrapH);
    let turned = false;
    if (opts.mediaOrient === 'portrait') turned = mediaW > mediaH;
    else if (opts.mediaOrient === 'landscape') turned = mediaH > mediaW;
    else if (!fits(mediaW, mediaH)) turned = fits(mediaH, mediaW) || slack(mediaH, mediaW) > slack(mediaW, mediaH);
    shW = turned ? mediaH : mediaW;
    shH = turned ? mediaW : mediaH;
    ox = (shW - wrapW) / 2;
    oy = (shH - wrapH) / 2;
  }
  // The margin around the wrap, for marks and labels that would otherwise have
  // to sit on the artwork in the bleed.
  const marginX = Math.max(0, ox), marginY = Math.max(0, oy);

  const out = await PDFDocument.create();
  const pg = out.addPage([shW, shH]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let srcDoc: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let srcPages: any[] = [];
  try {
    srcDoc = await PDFDocument.load(src.slice(), { ignoreEncryption: true });
    srcPages = srcDoc.getPages();
  } catch { /* no source — separate files may still supply everything */ }

  // Drop the bleed from the spine-facing edge so the art ends exactly at the
  // fold. Art authored as (trim + 2*bleed) then cropped on one side is exactly
  // the panel's own (bleed + trim) width, so it lands 1:1.
  const trimSpine = opts.trimSpineBleed !== false && bleed > 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const boxFor = (page: any, side: 'left' | 'right' | null) => {
    if (!side || !trimSpine) return undefined;
    const sz = page.getSize();
    return side === 'left'
      ? { left: bleed, bottom: 0, right: sz.width, top: sz.height }
      : { left: 0, bottom: 0, right: Math.max(1, sz.width - bleed), top: sz.height };
  };
  // Prefer a dedicated file; fall back to a page of the source document.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const embedArt = async (art: PerfectCoverArt | null | undefined, fallbackPage?: number, side: 'left' | 'right' | null = null): Promise<any> => {
    if (art?.bytes) {
      try {
        const d = await PDFDocument.load(art.bytes.slice(), { ignoreEncryption: true });
        const pages = d.getPages();
        const i = Math.min(pages.length, Math.max(1, Math.round(art.page ?? 1))) - 1;
        if (pages[i]) {
          if (!srcDoc) srcDoc = d;
          const bb = boxFor(pages[i]!, side);
          return (await out.embedPages([pages[i]!], bb ? [bb] : undefined))[0];
        }
      } catch { /* unreadable file — fall through to the source */ }
    }
    const fp = fallbackPage ? srcPages[fallbackPage - 1] : null;
    if (fp) { const bb = boxFor(fp, side); return (await out.embedPages([fp], bb ? [bb] : undefined))[0]; }
    return null;
  };
  // Spine side per panel: back sits left of the spine so its RIGHT edge folds;
  // front sits right of it so its LEFT edge folds.
  const frontEmb = await embedArt(opts.front, Math.max(1, Math.round(opts.frontPage ?? 1)), 'left');
  const backEmb = await embedArt(opts.back, Math.max(1, Math.round(opts.backPage ?? 2)), 'right');
  const spineEmb = await embedArt(opts.spineArt);

  // Cover-fit art into a rect, clipped to it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drawInto = (emb: any, x: number, y: number, w: number, h: number) => {
    if (!emb) return;
    const s = Math.max(w / emb.width, h / emb.height);
    const dw = emb.width * s, dh = emb.height * s;
    pg.pushOperators(PL.pushGraphicsState(), PL.rectangle(x, y, w, h), PL.clip(), PL.endPath());
    pg.drawPage(emb, { x: x + (w - dw) / 2, y: y + (h - dh) / 2, width: dw, height: dh });
    pg.pushOperators(PL.popGraphicsState());
  };
  // Back cover occupies the left, including the left + top/bottom bleed.
  drawInto(backEmb, ox, oy, bleed + trimW, wrapH);
  // Front cover on the right, including the right + top/bottom bleed.
  drawInto(frontEmb, ox + bleed + trimW + spine, oy, bleed + trimW, wrapH);
  // Spine art fills the spine panel. With no bleed on the file (the norm) it
  // sits in the trim band at its true height rather than being stretched the
  // extra 2*bleed — the bleed strips above and below are trimmed off anyway.
  drawInto(spineEmb, ox + bleed + trimW, oy + (opts.spineHasBleed ? 0 : bleed), spine, opts.spineHasBleed ? wrapH : trimH);

  if (opts.spineText && spine > 2) {
    const font = await out.embedFont(PL.StandardFonts.HelveticaBold);
    const size = Math.min(spine * 0.62, 14);
    const tw = font.widthOfTextAtSize(opts.spineText, size);
    // Read top-to-bottom when the book stands upright on a shelf.
    pg.drawText(opts.spineText, {
      x: ox + bleed + trimW + spine / 2 + size * 0.36, y: oy + wrapH / 2 + tw / 2,
      size, font, color: rgb(1, 1, 1), rotate: degrees(-90),
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  /* ONE definition of the crease geometry, used by both the tick marks and the
     millimeter labels — so a number printed on the sheet can never disagree
     with the tick it belongs to. */
  /* Stated in SHEET coordinates (ox already added), because a crease is set
     from the edge of the sheet that goes into the creaser — not from the edge
     of the artwork, which nobody can register against. */
  const hinge = (opts.hingeIn ?? HINGE_DEFAULT_IN) * PT;
  const CREASES = ([
    { x: ox + bleed + trimW - hinge, tag: 'score' },
    { x: ox + bleed + trimW, tag: 'fold' },
    { x: ox + bleed + trimW + spine, tag: 'fold' },
    { x: ox + bleed + trimW + spine + hinge, tag: 'score' },
  ] as { x: number; tag: 'score' | 'fold' }[]).sort((a, b) => a.x - b.x);

  const drawCoverMarks = (page: any) => {
    const off = (opts.markOffIn ?? 0.125) * PT, len = (opts.markLenIn ?? 0.25) * PT;
    const w0 = opts.markWeightPt ?? 0.25;
    const line = (x1: number, y1: number, x2: number, y2: number, dash?: number[]) =>
      page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: w0, color: rgb(0, 0, 0), ...(dash ? { dashArray: dash } : {}) });
    // The wrap's own edges, wherever the wrap sits on the sheet.
    const wx0 = ox, wx1 = ox + wrapW, wy0 = oy, wy1 = oy + wrapH;
    /* On a bare wrap there is nowhere for a mark to go but the bleed, so it
       reaches INWARD (and gets trimmed off with the bleed). On a real sheet
       there is margin outside the wrap: put the mark there instead, clear of
       the artwork, where it is actually legible. */
    const outX = Math.min(marginX, len > 0 ? len : 0.25 * PT);
    const outY = Math.min(marginY, len > 0 ? len : 0.25 * PT);
    const inLen = Math.max(0, bleed - off);
    const tickV = (x: number, frac = 1) => {                 // vertical tick, both ends
      if (outY > off) { line(x, wy0 - off, x, wy0 - off - outY * frac); line(x, wy1 + off, x, wy1 + off + outY * frac); }
      else { line(x, wy0, x, wy0 + inLen * frac); line(x, wy1, x, wy1 - inLen * frac); }
    };
    const tickVDash = (x: number) => {
      if (outY > off) { line(x, wy0 - off, x, wy0 - off - outY * 0.6, [2, 2]); line(x, wy1 + off, x, wy1 + off + outY * 0.6, [2, 2]); }
      else { line(x, wy0, x, wy0 + inLen * 0.6, [2, 2]); line(x, wy1, x, wy1 - inLen * 0.6, [2, 2]); }
    };
    // Trim marks at the wrap's corners (the whole cover trims as one piece).
    for (const x of [wx0 + bleed, wx1 - bleed]) tickV(x);
    for (const y of [wy0 + bleed, wy1 - bleed]) {
      if (outX > off) { line(wx0 - off, y, wx0 - off - outX, y); line(wx1 + off, y, wx1 + off + outX, y); }
      else { line(wx0, y, wx0 + inLen, y); line(wx1, y, wx1 - inLen, y); }
    }
    // Spine folds, plus the hinge scores a binder needs so the cover opens
    // without cracking the glue. Ticks only — never across the artwork.
    for (const x of [wx0 + bleed + trimW, wx0 + bleed + trimW + spine]) tickV(x);
    for (const x of [wx0 + bleed + trimW - hinge, wx0 + bleed + trimW + spine + hinge]) tickVDash(x);
  };

  /* Crease positions in millimeters, along the top edge, inside the bleed.
     Measured from the sheet's LEFT EDGE (the PDF page origin) because that is
     the edge the creaser registers against — and stated on the sheet, so there
     is no question which datum the numbers use.
     The bleed is trimmed off, so none of this reaches the finished cover. */
  const drawCreaseLabels = async (page: any) => {
    const size = Math.max(2, opts.creaseLabelPt ?? 4);
    const font = await out.embedFont(StandardFonts.Helvetica);
    const MM = 25.4 / PT;                                  // points -> millimeters
    const creases = CREASES;

    /* Where the numbers sit, best place first:
         1. the sheet MARGIN above the wrap — bare paper, nothing behind them;
         2. the top BLEED band — artwork behind, so they get a knockout;
         3. just inside the top trim, when there is no bleed either. An operator
            would rather trim a number off than not have it.
       `band` is the line the leader runs down to: the top of the artwork. */
    const band = Math.max(0, oy + wrapH - bleed);
    const topMargin = shH - (oy + wrapH);
    const baseY = topMargin > size + 2 ? oy + wrapH + Math.min(topMargin - size - 1, size * 0.9)
      : bleed > size + 1 ? band + (bleed - size) / 2 + 0.5
      : oy + wrapH - size - 1;

    /* Knock a white box out behind every mark. The bleed carries ARTWORK — that
       is what bleed is — so a number set straight onto it can land dark-on-dark
       and be unreadable exactly when someone needs it. The box is trimmed away
       with everything else here. */
    const label = (text: string, x: number) => {
      const w = font.widthOfTextAtSize(text, size);
      page.drawRectangle({
        x: x - 1, y: baseY - size * 0.28, width: w + 2, height: size * 1.18,
        color: rgb(1, 1, 1),
      });
      page.drawText(text, { x, y: baseY, size, font, color: rgb(0, 0, 0) });
      return w;
    };

    // Legend, clear of the corner trim mark rather than printed across it.
    const legend = 'CREASE mm from left edge:';
    let cursor = Math.max(1, ox + bleed) + 2;
    try {
      cursor += label(legend, cursor) + 4;
    } catch { /* legend is optional; the numbers are the point */ }

    for (const c of creases) {
      const mm = c.x * MM;
      const text = `${mm.toFixed(1)}`;
      const w = font.widthOfTextAtSize(text, size);
      /* Center each number on its crease, but never let two overlap: a pair of
         numbers printed on top of each other is worse than one shifted a
         millimeter off center, because the tick already marks the exact spot. */
      let x = c.x - w / 2;
      if (x < cursor) x = cursor;
      cursor = x + w + 3;
      if (x + w > shW - 1) break;                          // ran out of edge
      try {
        // A hairline from the number down to the trim FIRST, so the knockout
        // box sits over it and the leader reads as starting at the number.
        page.drawLine({ start: { x: c.x, y: baseY + size }, end: { x: c.x, y: band },
          thickness: opts.markWeightPt ?? 0.25, color: rgb(0, 0, 0) });
        label(text, x);
      } catch { /* skip this one rather than lose the sheet */ }
    }
    void creases;
  };
  if (opts.addMarks !== false) drawCoverMarks(pg);
  if (opts.creaseLabels !== false) await drawCreaseLabels(pg);
  // ── Inside of the wrap (page 2) ──────────────────────────────────────────
  const mirrorIn = opts.mirrorInside !== false;
  // Mirrored: inside front prints on the LEFT of the inside, so ITS right edge
  // meets the spine; inside back prints on the right, so its left edge does.
  const insideFrontEmb = await embedArt(opts.insideFront, undefined, mirrorIn ? 'right' : 'left');
  const insideBackEmb = await embedArt(opts.insideBack, undefined, mirrorIn ? 'left' : 'right');
  const wantInside = opts.insidePage ?? !!(insideFrontEmb || insideBackEmb);
  if (wantInside) {
    const ip = out.addPage([shW, shH]);
    const mirror = mirrorIn;
    // Turning the sheet over swaps left and right, so the inside FRONT sits on
    // the left of the inside when the outside front is on the right.
    const leftEmb = mirror ? insideFrontEmb : insideBackEmb;
    const rightEmb = mirror ? insideBackEmb : insideFrontEmb;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const drawOn = (page: any, emb: any, x: number, y: number, w: number, h: number) => {
      if (!emb) return;
      const sc = Math.max(w / emb.width, h / emb.height);
      const dw = emb.width * sc, dh = emb.height * sc;
      page.pushOperators(PL.pushGraphicsState(), PL.rectangle(x, y, w, h), PL.clip(), PL.endPath());
      page.drawPage(emb, { x: x + (w - dw) / 2, y: y + (h - dh) / 2, width: dw, height: dh });
      page.pushOperators(PL.popGraphicsState());
    };
    drawOn(ip, leftEmb, ox, oy, bleed + trimW, wrapH);
    drawOn(ip, rightEmb, ox + bleed + trimW + spine, oy, bleed + trimW, wrapH);
    // GLUE ZONE — the exact spine strip, knocked back to white on top of any
    // inside art. Ink or coating here stops the adhesive bonding to the block.
    const clear = Math.max(0, opts.spineGlueClearIn ?? 0) * PT;
    ip.drawRectangle({
      x: ox + bleed + trimW - clear, y: oy, width: spine + 2 * clear, height: wrapH,
      color: rgb(1, 1, 1), borderWidth: 0,
    });
    if (opts.addMarks !== false) drawCoverMarks(ip);
    // The inside is the same sheet turned over, so it creases on the same lines.
    if (opts.creaseLabels !== false) await drawCreaseLabels(ip);
  }

  /* State where the wrap is on the sheet. With a media sheet the artwork no
     longer fills the page, so without these a downstream tool has no way to
     tell the cover from the paper around it — and the trim is what everything
     downstream actually cares about. */
  for (const page of out.getPages()) {
    try {
      page.setBleedBox(ox, oy, wrapW, wrapH);
      page.setTrimBox(ox + bleed, oy + bleed, 2 * trimW + spine, trimH);
    } catch { /* a box is a nicety; never lose the sheet over one */ }
  }

  if (srcDoc) await carryColorContext(srcDoc, out);
  return out.save();
}

/* ── Divinity trading cards ─────────────────────────────────────────────────

   A standard 2.5 x 3.5" trading card, nine to an A4, with the A4 block doubled
   onto an A3 so one sheet yields eighteen and cuts in half into two A4s.

   EIGHT to an A4, on the CUT MACHINE'S OWN template: 14 mm side margins, 6.5
   top and bottom, 10 mm gutters, 2 across x 4 down, giving an 86 x 63.5 cell.
   The A3 is that block side by side (420 x 297), cut down at 210 into two A4s
   that each stand on their own.

   Geometry, and why the cell is 86 and not 88.9, live in
   fit/divinity-cards.ts. */

export interface DivinityCardOptions {
  /** Which stock. 'letter' (default) is 8.5 x 11 — what the shop actually runs;
   *  'tabloid' is two Letters side by side, cut down the middle. A4/A3 are
   *  there for metric stock. Sending A4 to a Letter tray is what put the top
   *  row off the sheet: A4 is 17.6 mm taller than Letter. */
  sheet?: import('./fit/divinity-cards.ts').DivinityCardSheet;
  /** 1-based page of the uploaded file to use as the card FRONT. */
  page?: number;
  /* BACKS. Give the tool a second page and it emits a second sheet of backs
     that registers with the fronts. Defaults to page 2 when the file has one.

     The card POSITIONS need nothing done to them: the grid is symmetric about
     both sheet axes (14 / 14 across, 6.5 / 6.5 down), so every card has a
     partner at the mirrored position and the sheet backs up under either flip.
     Asserted in test/fit-divinity-cards.test.ts, because it is the property the
     whole duplex story rests on.

     What DOES need handling is the quarter turn. Portrait art lies on its side
     in a 90 x 54 cell, so its "up" points along the sheet's x-axis — and a
     long-edge flip reverses x. Print the back with the same turn as the front
     and it comes out inverted relative to it. So the back is turned the other
     way for a long-edge flip, and the same way for a short-edge flip, where the
     x-axis survives. */
  backPage?: number;
  /** Off suppresses the backs sheet even when the file has a second page. */
  backs?: boolean;
  /** How the press turns the sheet over. 'long' = flipped about the vertical
   *  axis (Fiery's "open to left"); 'short' = about the horizontal axis. */
  flip?: 'long' | 'short';
  /** Spin the back artwork a further 180 within its cell. Default OFF: the
   *  unspun turn is the one the press convention gives, so that is what a fresh
   *  job gets. Which way a hand-turned stack of heavy card actually lands is a
   *  property of the operator's workflow, not something the file can derive —
   *  so it is a switch, set by cutting one sheet and looking at it. */
  spinBacks?: boolean;
  /* ── Where the block sits on the sheet. The CELL is always a true 2.5 x 3.5"
     card; these only move it. Centered by default, because a block pinned close
     to the head lands inside the press's unprintable margin — the PDF is
     correct and the sheet still comes off with the top row clipped. ──────── */
  /** A — sheet edge to the first cut line. */ marginXMm?: number;
  /** D — head margin. */                      marginTopMm?: number;
  /** B — between the columns. */       gutterXMm?: number;
  /** E, F, G — the three gaps between the rows, top to bottom. Each defaults to
   *  0, which butts the rows onto one shared cut line. */
  gutterEMm?: number; gutterFMm?: number; gutterGMm?: number;
  /* The art is laid at the manufacturer's LAYOUT SIZE, 92 x 66 against an
     89 x 63 card — half the groove past the cut on every side. The cells below
     are still the cut, so nothing here moves a blade position. */
  /** Flood the sheet with rich black behind the cards, leaving a white border.
   *  Default OFF. See BLACK_BORDER_MM. */
  blackBg?: boolean;
  /* ── REGISTRATION MARKS for an optical (camera) cutter. Off by default.
     Shape, size and inset are ALL settable because there is no one standard:
     Silhouette wants a filled square and two L-brackets, Graphtec L-corners,
     Summa and most Chinese card cutters a filled square or circle per corner.
     Rather than guess a machine, print the test sheet and keep whichever the
     camera actually finds. ──────────────────────────────────────────────── */
  regMarks?: boolean;
  /** Paint every cut line in red, just outside the cell, over the art — the
   *  honing diagnostic. OFF on every stock now that the Letter Test is honed
   *  (owner); pass true to bring it back for another round. */
  showCuts?: boolean;
  /** Default 'bar'. The 2102-F and its family are SLITTERS with one optical eye
   *  at the leading edge, not camera plotters — their "mark" mode looks for a
   *  single black BAR as the sheet feeds in. The corner shapes are kept for a
   *  camera machine, but they are not what a slitter reads. */
  regShape?: 'bar' | 'square' | 'circle' | 'lshape' | 'cross';
  /** Which edge feeds into the machine first. The bar goes on that edge, and
   *  the first cut has to clear it. Default 'top'. */
  regEdge?: 'top' | 'bottom' | 'left' | 'right';
  /** Bar length along the feed edge, mm. Default 50. */  regBarLenMm?: number;
  /** Bar depth in from the feed edge, mm. Default 3. */   regBarDepthMm?: number;
  /** Mark size across, mm. Default 5. */        regSizeMm?: number;
  /** Sheet edge to the mark's OUTER edge, mm. Default 5. */ regInsetMm?: number;
  /** Cut marks in the margins, plus the half-sheet cut on an A3. Default on. */
  addMarks?: boolean;
  markLenMm?: number;      // default 3
  markOffMm?: number;      // default 1.5 — clear of the trim so it never prints on a card
  markWeightPt?: number;   // default 0.25
}

/** White paper left all the way round the sheet when the black background is
 *  on. Not zero: a flood run right to the sheet edge is what makes a digital
 *  press band and pick, and most will not image the last millimeter anyway. */
export const BLACK_BORDER_MM = 1.5;

export async function imposeDivinityCards(
  bytes: Uint8Array, opts: DivinityCardOptions = {},
): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument, rgb, cmyk, degrees } = PL;
  const { fitDivinityCards, PT_PER_MM, LAYOUT_BLEED_MM, OUTER_BLEED_MM, STREAK_MM, SEAM_MM, CUT_LINE_MM } =
    await import('./fit/divinity-cards.ts');

  const fit = fitDivinityCards(opts.sheet ?? 'letter', {
    marginXMm: opts.marginXMm, marginTopMm: opts.marginTopMm,
    gutterXMm: opts.gutterXMm,
    gutterEMm: opts.gutterEMm, gutterFMm: opts.gutterFMm, gutterGMm: opts.gutterGMm,
  });
  const mm = (v: number) => v * PT_PER_MM;

  /* The art rect is the cell rect grown by the template's layout bleed, and
     nothing else — see drawSheet. */

  const src = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
  const out = await PDFDocument.create();

  const srcPages = src.getPages();
  const frontIdx = Math.min(srcPages.length, Math.max(1, Math.round(opts.page ?? 1))) - 1;
  const frontPage = srcPages[frontIdx];
  if (!frontPage) return out.save();

  /* ONE PAGE IN, ONE SHEET OUT. The back comes from page 2 and only page 2 —
     no standing in, no duplicating the front. A previous build faked a back
     sheet from page 1 so the SPIN BACKS switch would have something to act on
     with a single card loaded; that traded a visible control for an invisible
     extra page in every export, which is a far worse bargain. */
  const backIdx = Math.min(srcPages.length, Math.max(1, Math.round(opts.backPage ?? 2))) - 1;
  const wantBacks = opts.backs !== false && srcPages.length > 1 && backIdx !== frontIdx;
  const backPage = wantBacks ? srcPages[backIdx]! : null;

  const embeds = await out.embedPages(backPage ? [frontPage, backPage] : [frontPage]);
  const front = embeds[0];
  if (!front) return out.save();
  const back = backPage ? embeds[1] : null;

  /* Turn the artwork a quarter turn only when its orientation DISAGREES with
     the cell's. The cell lies across now, so PORTRAIT art gets the quarter turn
     and landscape art (already the cell's way round) is left alone.
     Compared aspect-to-aspect rather than against a hard-coded orientation —
     hard-coding "turn if portrait" is exactly what went stale when the card
     size changed, and this cannot go stale the same way. A square-ish card is
     left alone, since turning it would gain nothing and could only surprise. */
  const cellPortrait = fit.cells[0] ? fit.cells[0].hMm >= fit.cells[0].wMm : true;
  const needsTurn = (c: { width: number; height: number }) =>
    (c.height >= c.width) !== cellPortrait;
  /* All four right angles, not just the two quarter turns. 180 has to be a real
     case: without it, "spin the backs" could only ever swap +90 for -90, so a
     back whose art was ALREADY the cell's way round had nothing to swap and the
     switch silently did nothing. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drawSheet = (pg: any, card: any, deg: 0 | 90 | 180 | 270,
                     cells: typeof fit.cells = fit.cells) => {
    const turn = deg === 90 || deg === 270;
    const artW = turn ? card.height : card.width;
    const artH = turn ? card.width : card.height;
    /* Draw the card so that the WHOLE art maps onto the box (x, y, dw, dh),
       showing only what falls inside the clip. STRETCH — the owner's
       instruction, and an exception to the house rule that art is fitted
       CONTAIN and never distorted: the two axes scale independently, so a
       quarter turn swaps which of them drives the card's own width and
       height. Rotating sweeps the box away from the placement point, so the
       anchor is the corner it sweeps FROM: bottom-right at 90, top-left at
       270, and the far corner at 180. */
    const place = (x: number, y: number, dw: number, dh: number,
                   cx: number, cy: number, cw: number, ch: number) => {
      const sx = dw / artW, sy = dh / artH;
      const w = card.width * (turn ? sy : sx), h = card.height * (turn ? sx : sy);
      pg.pushOperators(PL.pushGraphicsState(), PL.rectangle(cx, cy, cw, ch), PL.clip(), PL.endPath());
      if (deg === 90) pg.drawPage(card, { x: x + dw, y, width: w, height: h, rotate: degrees(90) });
      else if (deg === 270) pg.drawPage(card, { x, y: y + dh, width: w, height: h, rotate: degrees(-90) });
      else if (deg === 180) pg.drawPage(card, { x: x + dw, y: y + dh, width: w, height: h, rotate: degrees(180) });
      else pg.drawPage(card, { x, y, width: dw, height: dh });
      pg.pushOperators(PL.popGraphicsState());
    };

    /* THE ART IS THE TEMPLATE'S LAYOUT BOX, ON EVERY CARD, ON EVERY EDGE:
       the cell grown by LAYOUT_BLEED_MM all round. That is the manufacturer's
       own drawing, and it is symmetric, so every card on the sheet is scaled
       and positioned identically and the cut takes the same 1.5 mm off each
       edge of each one. Nothing else ever sizes the art.

       An earlier build stretched the art to a lopsided bleed box — wide on
       the outside of the block, narrow on the inside — and the stretch pulled
       the picture a different way in each column, so the two cropped
       differently and the cut ran into the heading on one side. Then it
       stretched to a symmetric 8 mm box instead, which cropped 8 mm off every
       edge of every card. The crop is the template's, and only the template's.

       PAST the layout box the art's outermost sliver is drawn OUT: across the
       margin to OUTER_BLEED_MM (or as far as the paper goes) where there is
       no neighbor, and to the MIDDLE of the gap where there is one, so the
       two cards' carries meet there. That is registration tolerance for a
       hand-fed sheet: a blade that lands a few millimeters off still lands
       in ink on both sides of the cut, and a card border just comes out a
       shade wider rather than white. The art itself is not moved or rescaled
       by it — the sliver is a separate draw of the same page, scaled so
       STREAK_MM of its edge covers the strip.

       SEAMS. Two clipped draws that merely touch leave a hairline: a viewer
       anti-aliases both edges and a sliver of paper shows through, as a line
       right across the art ("i dont want to see these lines"). So nothing
       here touches. Every strip is drawn FIRST, SEAM_MM wider than its slot on
       every side, and the layout boxes go on over the top, so every join —
       box to strip, strip to strip at mid-gap, box to box across a bare
       groove — is covered by paint rather than shared. Where there is nothing
       to carry (a 3 groove, 1.5 each, the boxes abut) a SEAM_MM strip is still
       laid under the join for the same reason. All of it is bleed and never a
       cut: a strip reaches SEAM_MM into a layout box and no further, never
       into a cell. */
    const L = mm(LAYOUT_BLEED_MM), S = mm(STREAK_MM), E = mm(SEAM_MM);
    const spanY = (c: typeof cells[number], d: typeof c) => d.yMm < c.yMm + c.hMm && d.yMm + d.hMm > c.yMm;
    const spanX = (c: typeof cells[number], d: typeof c) => d.xMm < c.xMm + c.wMm && d.xMm + d.wMm > c.xMm;
    const nearest = (gaps: number[]) => gaps.filter((g) => g >= 0).reduce((a, b) => Math.min(a, b), Infinity);
    const reach = (gapMm: number, roomMm: number) => mm(Math.max(0, LAYOUT_BLEED_MM * -1
      + (Number.isFinite(gapMm) ? Math.min(gapMm / 2, OUTER_BLEED_MM) : Math.min(OUTER_BLEED_MM, roomMm))));
    /* One axis: where the art box lands and what is shown, for the strip
       below the box, the box itself, and the strip above it. A strip's slot
       is grown by SEAM_MM at both ends — into the box and past the far end —
       and the stretched sliver is laid across the WHOLE grown slot, so there
       is paint under every join, not just a wider clip over nothing (a clip
       alone left the hairline exactly where the sliver still ended). Kept on
       the sheet. The box's own clip is not grown: the drawn page ends exactly
       at the box anyway. */
    type Span = { b0: number; bl: number; c0: number; cl: number };
    const axis = (a0: number, al: number, lo: number, hi: number, sheet: number): Span[] => {
      const lo2 = Math.max(lo, E) + 2 * E, hi2 = Math.max(hi, E) + 2 * E;   // the grown slots
      const onSheet = (c0: number, cl: number): [number, number] => {
        const x0 = Math.max(0, c0), x1 = Math.min(sheet, c0 + cl);
        return [x0, x1 - x0];
      };
      const loStart = a0 + E - lo2, hiEnd = a0 + al - E + hi2;
      const [lc0, lcl] = onSheet(loStart, lo2);
      const [hc0, hcl] = onSheet(a0 + al - E, hi2);
      return [
        { b0: loStart, bl: al * lo2 / S, c0: lc0, cl: lcl },
        { b0: a0, bl: al, c0: a0, cl: al },
        { b0: hiEnd - al * hi2 / S, bl: al * hi2 / S, c0: hc0, cl: hcl },
      ];
    };
    const geometry = cells.map((c) => {
      const ax = mm(c.xMm) - L, ay = mm(c.yMm) - L;
      const aw = mm(c.wMm) + 2 * L, ah = mm(c.hMm) + 2 * L;
      const besideY = cells.filter((d) => d !== c && spanY(c, d));
      const besideX = cells.filter((d) => d !== c && spanX(c, d));
      const outL = reach(nearest(besideY.map((d) => c.xMm - (d.xMm + d.wMm))), c.xMm);
      const outR = reach(nearest(besideY.map((d) => d.xMm - (c.xMm + c.wMm))), fit.sheetWMm - (c.xMm + c.wMm));
      const outB = reach(nearest(besideX.map((d) => c.yMm - (d.yMm + d.hMm))), c.yMm);
      const outT = reach(nearest(besideX.map((d) => d.yMm - (c.yMm + c.hMm))), fit.sheetHMm - (c.yMm + c.hMm));
      return { xs: axis(ax, aw, outL, outR, mm(fit.sheetWMm)), ys: axis(ay, ah, outB, outT, mm(fit.sheetHMm)) };
    });
    /* Every strip of every card first... */
    for (const g of geometry) g.xs.forEach((X, i) => g.ys.forEach((Y, j) => {
      if (i === 1 && j === 1) return;
      if (X.cl <= 0 || Y.cl <= 0) return;
      place(X.b0, Y.b0, X.bl, Y.bl, X.c0, Y.c0, X.cl, Y.cl);
    }));
    /* ...then every layout box on top. */
    for (const g of geometry) {
      const X = g.xs[1]!, Y = g.ys[1]!;
      place(X.b0, Y.b0, X.bl, Y.bl, X.c0, Y.c0, X.cl, Y.cl);
    }
  };

  /* Registration marks, drawn LAST so nothing can land on top of one, and in
     the LAYOUT frame so the stand-up matrix carries them to the page corners
     just like everything else.

     Each mark gets a WHITE PAD under it. A camera looks for black on white, and
     with the black background on there is only a 1.5 mm white border — a mark
     inset further than that would otherwise be black ink on a black flood and
     completely invisible. The pad is the mark plus REG_PAD_MM all round. */
  /* 1.5, not more: on the centered test sheet there is 8 mm of paper above the
     block, and inset 1.5 + a 5 mm mark + this pad comes to exactly 8. Any wider
     and the white pad would be drawn over the top row of cards. */
  const REG_PAD_MM = 1.5;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const paintRegMarks = (pg: any) => {
    if (!(opts.regMarks ?? fit.regTest)) return;
    const shape = opts.regShape ?? 'bar';
    const black = rgb(0, 0, 0);

    if (shape === 'bar') {
      /* ONE BAR on the feed edge. The sensor is a single eye at the throat: it
         sees paper, then black, and indexes every programmed cut from that
         transition. So what matters is the bar's leading edge — its length only
         has to be enough for the eye to cross, and its depth enough to register
         at feed speed. */
      const len = Math.max(1, opts.regBarLenMm ?? 50);
      const depth = Math.max(0.5, opts.regBarDepthMm ?? 3);
      const inset = Math.max(0, opts.regInsetMm ?? 3);
      const edge = opts.regEdge ?? 'top';
      const W = fit.sheetWMm, H = fit.sheetHMm;
      const horizontal = edge === 'top' || edge === 'bottom';
      const bw = horizontal ? len : depth, bh = horizontal ? depth : len;
      const xMm = edge === 'left' ? inset : edge === 'right' ? W - inset - depth : (W - len) / 2;
      const yMm = edge === 'bottom' ? inset : edge === 'top' ? H - inset - depth : (H - len) / 2;
      /* The white pad exists ONLY to give the eye a paper-to-black step when the
         background is flooded. On plain paper it is not just redundant, it is
         harmful: it paints white over the bleed and that white then shows up on
         the cut cards. So it is drawn only when there is a flood to cut through. */
      if (opts.blackBg === true) {
        pg.drawRectangle({
          x: mm(xMm - REG_PAD_MM), y: mm(yMm - REG_PAD_MM),
          width: mm(bw + 2 * REG_PAD_MM), height: mm(bh + 2 * REG_PAD_MM), color: rgb(1, 1, 1),
        });
      }
      pg.drawRectangle({ x: mm(xMm), y: mm(yMm), width: mm(bw), height: mm(bh), color: black });
      return;
    }

    const size = Math.max(0.5, opts.regSizeMm ?? 5);
    const inset = Math.max(0, opts.regInsetMm ?? 1.5);
    /* Lower-left of each mark's box, and which way the corner points. */
    const corners: Array<[number, number, 1 | -1, 1 | -1]> = [
      [inset, inset, 1, 1],
      [fit.sheetWMm - inset - size, inset, -1, 1],
      [inset, fit.sheetHMm - inset - size, 1, -1],
      [fit.sheetWMm - inset - size, fit.sheetHMm - inset - size, -1, -1],
    ];
    for (const [xMm, yMm, sx, sy] of corners) {
      if (opts.blackBg === true) {
        pg.drawRectangle({
          x: mm(xMm - REG_PAD_MM), y: mm(yMm - REG_PAD_MM),
          width: mm(size + 2 * REG_PAD_MM), height: mm(size + 2 * REG_PAD_MM),
          color: rgb(1, 1, 1),
        });
      }
      const x = mm(xMm), y = mm(yMm), sz = mm(size);
      if (shape === 'circle') {
        pg.drawCircle({ x: x + sz / 2, y: y + sz / 2, size: sz / 2, color: black });
      } else if (shape === 'lshape') {
        /* An L whose corner points AT the sheet corner, so the two legs run
           back along the edges the camera is squaring up to. */
        const t = mm(size / 4);
        const bx = sx > 0 ? x : x + sz - t, by = sy > 0 ? y : y + sz - t;
        pg.drawRectangle({ x: sx > 0 ? x : x + sz - t, y, width: t, height: sz, color: black });
        pg.drawRectangle({ x, y: sy > 0 ? y : y + sz - t, width: sz, height: t, color: black });
        void bx; void by;
      } else if (shape === 'cross') {
        const t = mm(size / 5);
        pg.drawRectangle({ x: x + sz / 2 - t / 2, y, width: t, height: sz, color: black });
        pg.drawRectangle({ x, y: y + sz / 2 - t / 2, width: sz, height: t, color: black });
      } else {
        pg.drawRectangle({ x, y, width: sz, height: sz, color: black });
      }
    }
  };

  /* SPIN BACKS with no back sheet: the single sheet IS the backs pass. The shop
     prints fronts from one file, then the backs from another, so a lone upload
     of the back artwork is the thing that needs turning — and with no second
     sheet to act on the switch would otherwise sit there doing nothing. It
     still never adds a page: one page in, one sheet out. */
  const spun = opts.spinBacks === true;
  /* With no back page the single sheet IS the backs pass — the shop runs fronts
     and backs as separate files — so the switch acts on it directly. */
  const spinFront = spun && !backPage;
  const frontTurn = (((needsTurn(front) ? 90 : 0) + (spinFront ? 180 : 0)) % 360) as 0 | 90 | 180 | 270;

  /* A BACK SHEET IS ALWAYS MIRRORED. The template is not symmetric — A is 15.45
     and C 9.95, the left cell 91 and the right 90.5, because that is where the
     blades are — so a sheet turned over only lands on its front if every cell
     is mirrored, cell by cell (`sheetW − (x + w)` keeps the two widths where
     they belong). That is geometry, not a preference, and it is not on the
     switch: for a while it was, because with the old A = C = 17.45 a block
     mirrored onto itself and the switch looked dead — but with this template
     an unmirrored back is 6 mm off its front. SPIN BACKS is the half turn of
     the art and only that.

     THE MIRROR AXIS IS THE DUPLEX FLIP'S. The printer turns the PAGE about one
     of its edges: a long-edge flip of a portrait page mirrors page x. On the
     doubled stocks the page is the layout stood up, so page x is layout y and
     the two blocks do NOT swap — each mirrors top to bottom, D to H — while a
     short-edge flip there mirrors layout x and the blocks do swap. The marks
     and the red lines are ruled from the same mirrored cells so the cut lines
     follow the art. */
  const flipLong = (opts.flip ?? 'long') === 'long';
  const mirrorAcross = fit.rotated ? !flipLong : flipLong;
  const mirrored = fit.cells.map((c) => mirrorAcross
    ? { ...c, xMm: fit.sheetWMm - (c.xMm + c.wMm) }
    : { ...c, yMm: fit.sheetHMm - (c.yMm + c.hMm) });

  /* THE PAGE STANDS UP, THE ART DOES NOT MOVE. On a doubled sheet the layout is
     reasoned about landscape — two blocks side by side with the guillotine cut
     between them — and then the whole PAGE is turned a quarter turn so it comes
     off portrait. Nothing is re-laid and no card is rotated in its cell: one
     transformation matrix is pushed before any drawing, so every later
     operation — the flood, the cards, the cut marks — is carried round with it
     and every relationship inside the sheet is preserved exactly.

       landscape (x, y)  ->  portrait (pageW - y, x)

     which is `0 1 -1 0 pageW 0`. The half-sheet cut, a vertical line down the
     landscape layout, therefore lands as a horizontal cut ACROSS the portrait
     page, and the two halves come apart the same way they always did.

     Baked into the content, not written as a /Rotate on the page dictionary:
     that is metadata a RIP is free to ignore, and this has to survive the
     press. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const standUp = (pg: any) => {
    if (!fit.rotated) return;
    pg.pushOperators(PL.concatTransformationMatrix(0, 1, -1, 0, mm(fit.pageWMm), 0));
  };

  const newSheet = () => {
    const pg = out.addPage([mm(fit.pageWMm), mm(fit.pageHMm)]);
    standUp(pg);            // before ANYTHING is drawn, so it carries everything
    paintBg(pg);
    return pg;
  };

  /* BLACK BACKGROUND, off by default. One flood behind everything, so the sheet
     comes off the press ready to cut with no white showing between the cards —
     the gutters go black and only a BLACK_BORDER_MM edge of paper is left all
     the way round.

     100/100/100/100 EXACTLY, in DeviceCMYK, because the shop asked for that
     number: a four-plate black, not a single K. It must be written as CMYK and
     not as an RGB 0,0,0 that a RIP would separate however it liked — cmyk()
     emits a `k` operator and the value survives to the plate.

     Drawn FIRST so every card lands on top of it. The cards are opaque, so a
     flood behind them cannot touch the artwork; it only fills what was paper. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const paintBg = (pg: any) => {
    if (opts.blackBg !== true) return;
    const b = mm(BLACK_BORDER_MM);
    pg.drawRectangle({
      x: b, y: b,
      width: mm(fit.sheetWMm) - 2 * b, height: mm(fit.sheetHMm) - 2 * b,
      color: cmyk(1, 1, 1, 1),
    });
  };

  const pages = [newSheet()];
  /* A lone sheet marked as the backs pass (SPIN BACKS, no page 2) is a back
     sheet in every sense, so it mirrors too — otherwise the separate backs run
     would not register with the fronts run. */
  const frontCells = spinFront ? mirrored : fit.cells;
  drawSheet(pages[0], front, frontTurn, frontCells);
  const cellsFor = [frontCells];

  if (back) {
    /* The flip picks the base orientation; SPIN BACKS then adds a literal half
       turn on top of it. Adding 180 rather than swapping +90 for -90 is the
       whole point: a back already lying the cell's way round needs no quarter
       turn at all, and the old swap left it at 0 either way — so the switch did
       nothing for exactly the artwork most likely to need it. */
    /* The base turn follows the MIRROR AXIS, not the flip's name: mirroring
       about the other axis is the same physical outcome as mirroring plus a
       half turn, so a back mirrored down (a long-edge flip of the stood-up
       doubled page, or a short-edge flip of a portrait one) takes the turn
       180 from one mirrored across. Raster-checked in every state: the back
       lands exactly behind its front unspun, exactly a half turn from it spun. */
    const baseBack: 0 | 90 | 180 | 270 = needsTurn(back)
      ? (mirrorAcross ? 270 : 90)
      : (mirrorAcross ? 0 : 180);
    const backTurn = ((baseBack + (spun ? 180 : 0)) % 360) as 0 | 90 | 180 | 270;
    const backCells = mirrored;   // always — see above
    const bp = newSheet();
    drawSheet(bp, back, backTurn, backCells);
    pages.push(bp);
    cellsFor.push(backCells);
  }

  pages.forEach((pg, pi) => { if (opts.addMarks !== false) {
    const len = mm(opts.markLenMm ?? 3), off = mm(opts.markOffMm ?? 1.5);
    const w0 = opts.markWeightPt ?? 0.25;
    /* On a flooded sheet a black mark sits on black and cannot be seen, so the
       marks invert to white. They are ruled in the sheet margin, which the
       flood covers except for its own 1.5 mm border. */
    const markColor = opts.blackBg === true ? rgb(1, 1, 1) : rgb(0, 0, 0);
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      pg.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: w0, color: markColor });
    /* Marks live OUTSIDE the cards, in the sheet margins only. Every card edge
       is shared with its neighbor across a 3 mm gutter, so a mark long enough
       to be useful in the gutter would run onto the card next to it. Ruling the
       lines off the sheet edges instead gives the guillotine the same cut. */
    const xs = new Set<number>(), ys = new Set<number>();
    for (const c of cellsFor[pi]!) {
      xs.add(mm(c.xMm)); xs.add(mm(c.xMm + c.wMm));
      ys.add(mm(c.yMm)); ys.add(mm(c.yMm + c.hMm));
    }
    const sheetH = mm(fit.sheetHMm), sheetW = mm(fit.sheetWMm);
    for (const x of xs) { line(x, 0, x, len); line(x, sheetH, x, sheetH - len); }
    for (const y of ys) { line(0, y, len, y); line(sheetW, y, sheetW - len, y); }
    // The half-sheet cut on an A3, marked top and bottom so it cannot be missed.
    for (const cx of fit.cutXMm) {
      line(mm(cx), 0, mm(cx), len + off); line(mm(cx), sheetH, mm(cx), sheetH - len - off);
    }
  } });

  /* THE CUT LINES, IN RED, ON TOP OF THE ART — hard-coded on the test stock
     (owner). A CUT_LINE_MM red band on every cut, run the full width or height
     of the sheet the way the blade runs, and lying entirely OUTSIDE the cell:
     its inner edge is the cut line. So a blade on the line leaves NO red on
     the card, any red that comes through is the blade landing outside the line
     by exactly that width, and art missing off an edge is it landing inside.
     Readable with a ruler. Drawn after the art so nothing covers it. */
  pages.forEach((pg, pi) => { if (opts.showCuts ?? fit.showCuts) {
    const bands = new Set<string>();
    const k = (v: number) => Math.round(v * 1e6) / 1e6;   // so a shared groove is one band
    for (const c of cellsFor[pi]!) {
      bands.add(`x,${k(c.xMm - CUT_LINE_MM)}`); bands.add(`x,${k(c.xMm + c.wMm)}`);
      bands.add(`y,${k(c.yMm - CUT_LINE_MM)}`); bands.add(`y,${k(c.yMm + c.hMm)}`);
    }
    const band = mm(CUT_LINE_MM);
    pg.pushOperators(PL.pushGraphicsState(), PL.setFillingColor(rgb(1, 0, 0)));
    for (const b of bands) {
      const [axis, at] = b.split(',');
      if (axis === 'x') pg.pushOperators(PL.rectangle(mm(Number(at)), 0, band, mm(fit.sheetHMm)), PL.fill());
      else pg.pushOperators(PL.rectangle(0, mm(Number(at)), mm(fit.sheetWMm), band), PL.fill());
    }
    pg.pushOperators(PL.popGraphicsState());
  } });

  /* LAST of all, so a card or a cut mark can never land on a mark the camera
     has to find. */
  pages.forEach(paintRegMarks);

  await carryColorContext(src, out);
  return out.save();
}

/* ── A4 Business Card Cutter ────────────────────────────────────────────────

   The card cutter's "namecard" template: two columns of five 89 x 54 cards in
   92 x 57 file boxes, centered across an A4 and tiled from its top edge, with
   a 10 x 3 mark at the top for the machine's eye; the block doubled onto A3
   (two A4s, 20 cards) and onto 11 x 17 (two Letter halves of 2 x 4, 16
   cards). Geometry and the row counts live in fit/a4-business-cards.ts.

   The art is laid at the FILE size — the cell plus 1.5 on every side — so the
   cut takes the same 1.5 off every edge of every card. A card exported WITH
   that bleed (92 x 57) maps onto the box exactly; a trim-size card (89 x 54) is
   scaled up by the same 3.4% on both axes to fill it. Either way the aspect is
   kept: the art is COVER-fitted to the box and clipped, never stretched.
   Outside the block, the art's edge is carried across the margin so a blade a
   little out still lands in ink; between cards the boxes already meet. */

export interface BusinessCardOptions {
  sheet?: import('./fit/a4-business-cards.ts').BusinessCardSheet;
  /** Separate FRONT and BACK artwork (PDF bytes; images are converted by the
   *  panel). Either overrides the working file: the front replaces its page
   *  `page`, the back replaces its page `backPage`. */
  front?: Uint8Array | null;
  back?: Uint8Array | null;
  /** 1-based page of the working file for the FRONT; the back is page 2 when
   *  the file has one and no separate back is given. */
  page?: number;
  backPage?: number;
  backs?: boolean;
  /** Half-turn the back art within its cell. */
  spinBacks?: boolean;
  marginXMm?: number; marginTopMm?: number; gutterXMm?: number; gutterYMm?: number;
  /** Card width as the machine is set up: 85, 89 (default) or 90. */
  cardWMm?: number;
  /** The 10 x 3 black bar at the top, centered in the column gap, that the
   *  machine's eye indexes off. Part of the template — default ON. */
  regMark?: boolean;
  regMarkInsetMm?: number;
  /** Cut marks in the margins plus the half-sheet cut on a doubled stock. */
  addMarks?: boolean;
  markLenMm?: number; markOffMm?: number; markWeightPt?: number;
  /** Paint every cut line in red, 1 mm, just outside the cell, over the art —
   *  the honing diagnostic (see the trading cards). Off by default. */
  showCuts?: boolean;
}

export async function imposeBusinessCards(
  bytes: Uint8Array, opts: BusinessCardOptions = {},
): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument, rgb, degrees } = PL;
  const { fitBusinessCards, PT_PER_MM, BC_BLEED_MM, BC_OUTER_BLEED_MM, BC_STREAK_MM, BC_SEAM_MM, BC_CUT_LINE_MM,
    BC_MARK_W_MM, BC_MARK_H_MM, BC_MARK_INSET_MM } = await import('./fit/a4-business-cards.ts');

  const fit = fitBusinessCards(opts.sheet ?? 'a4', {
    marginXMm: opts.marginXMm, marginTopMm: opts.marginTopMm,
    gutterXMm: opts.gutterXMm, gutterYMm: opts.gutterYMm, cardWMm: opts.cardWMm,
  });
  const mm = (v: number) => v * PT_PER_MM;

  const out = await PDFDocument.create();
  /* FRONT and BACK can each be their own upload. With neither, the working
     file supplies both: its page `page` and, when it has one, its page
     `backPage`. A separate front still lets the working file's page 2 stand
     as the back, and a separate back still lets the working file be the
     front — so the shop can load fronts and backs as two files, or one. */
  const src = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
  const srcPages = src.getPages();
  const frontIdx = Math.min(srcPages.length, Math.max(1, Math.round(opts.page ?? 1))) - 1;
  const backIdx = Math.min(srcPages.length, Math.max(1, Math.round(opts.backPage ?? 2))) - 1;
  /* A MULTI-PAGE FILE CARRIES BOTH SIDES. Wherever the front comes from — the
     Front slot or the working file — if that file has a second page, that
     page is the back, unless a separate Back upload says otherwise. */
  let frontDocPages = srcPages;
  if (opts.front?.length) {
    const fd = await PDFDocument.load(opts.front.slice(), { ignoreEncryption: true });
    frontDocPages = fd.getPages();
  }
  const fIdx = Math.min(frontDocPages.length, Math.max(1, Math.round(opts.page ?? 1))) - 1;
  const frontPage = frontDocPages[fIdx] ?? null;
  if (!frontPage) return out.save();
  let backPage: typeof frontPage | null = null;
  if (opts.backs !== false) {
    if (opts.back?.length) {
      const bd = await PDFDocument.load(opts.back.slice(), { ignoreEncryption: true });
      backPage = bd.getPages()[0] ?? null;
    } else if (frontDocPages.length > 1) {
      const bIdx = Math.min(frontDocPages.length, Math.max(1, Math.round(opts.backPage ?? 2))) - 1;
      if (bIdx !== fIdx) backPage = frontDocPages[bIdx]!;
    } else if (opts.front?.length && srcPages.length > 1 && backIdx !== frontIdx) {
      /* A one-page front over a two-page working file: that file's page 2. */
      backPage = srcPages[backIdx]!;
    }
  }
  const front = await out.embedPage(frontPage);
  const back = backPage ? await out.embedPage(backPage) : null;

  /* The cell lies across (90 x 54). Portrait art gets the quarter turn so it
     lies the cell's way; landscape art is left alone. */
  const cellPortrait = fit.cellHMm >= fit.cellWMm;
  const needsTurn = (c: { width: number; height: number }) => (c.height >= c.width) !== cellPortrait;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drawSheet = (pg: any, card: any, deg: 0 | 90 | 180 | 270, cells: typeof fit.cells) => {
    const turn = deg === 90 || deg === 270;
    const artW = turn ? card.height : card.width;
    const artH = turn ? card.width : card.height;
    /* Draw the whole card page onto the box (x, y, dw, dh), clipped to
       (cx, cy, cw, ch). Rotation sweeps the box away from the placement point,
       so the anchor is the corner it sweeps from. */
    const place = (x: number, y: number, dw: number, dh: number,
                   cx: number, cy: number, cw: number, ch: number) => {
      const sx = dw / artW, sy = dh / artH;
      const w = card.width * (turn ? sy : sx), h = card.height * (turn ? sx : sy);
      pg.pushOperators(PL.pushGraphicsState(), PL.rectangle(cx, cy, cw, ch), PL.clip(), PL.endPath());
      if (deg === 90) pg.drawPage(card, { x: x + dw, y, width: w, height: h, rotate: degrees(90) });
      else if (deg === 270) pg.drawPage(card, { x, y: y + dh, width: w, height: h, rotate: degrees(-90) });
      else if (deg === 180) pg.drawPage(card, { x: x + dw, y: y + dh, width: w, height: h, rotate: degrees(180) });
      else pg.drawPage(card, { x, y, width: dw, height: dh });
      pg.pushOperators(PL.popGraphicsState());
    };

    const L = mm(BC_BLEED_MM), S = mm(BC_STREAK_MM), E = mm(BC_SEAM_MM);
    const spanY = (c: typeof cells[number], d: typeof c) => d.yMm < c.yMm + c.hMm && d.yMm + d.hMm > c.yMm;
    const spanX = (c: typeof cells[number], d: typeof c) => d.xMm < c.xMm + c.wMm && d.xMm + d.wMm > c.xMm;
    const nearest = (gaps: number[]) => gaps.filter((g) => g >= 0).reduce((a, b) => Math.min(a, b), Infinity);
    /* How far past the layout box the edge is carried on one side: to the
       middle of the gap where there is a neighbor (nothing, when the boxes
       already meet), to BC_OUTER_BLEED_MM or the paper's edge where there is not. */
    const reach = (gapMm: number, roomMm: number) => mm(Math.max(0, -BC_BLEED_MM
      + (Number.isFinite(gapMm) ? Math.min(gapMm / 2, BC_OUTER_BLEED_MM) : Math.min(BC_OUTER_BLEED_MM, roomMm))));
    type Span = { b0: number; bl: number; c0: number; cl: number };
    /* One axis: the strip below the drawn art, the art itself, the strip
       above. Strips are grown SEAM_MM into the art and past their far end so
       every join is covered by paint, and the edge sliver is laid across the
       whole grown slot. */
    const axis = (a0: number, al: number, lo: number, hi: number, sheet: number): Span[] => {
      const lo2 = Math.max(lo, E) + 2 * E, hi2 = Math.max(hi, E) + 2 * E;
      const onSheet = (c0: number, cl: number): [number, number] => {
        const x0 = Math.max(0, c0), x1 = Math.min(sheet, c0 + cl);
        return [x0, x1 - x0];
      };
      const loStart = a0 + E - lo2, hiEnd = a0 + al - E + hi2;
      const [lc0, lcl] = onSheet(loStart, lo2);
      const [hc0, hcl] = onSheet(a0 + al - E, hi2);
      return [
        { b0: loStart, bl: al * lo2 / S, c0: lc0, cl: lcl },
        { b0: a0, bl: al, c0: a0, cl: al },
        { b0: hiEnd - al * hi2 / S, bl: al * hi2 / S, c0: hc0, cl: hcl },
      ];
    };
    const geometry = cells.map((c) => {
      /* The layout box, then the art COVER-fitted to it: the drawn rect keeps
         the art's aspect and is at least the box on both axes, centered. */
      const bx = mm(c.xMm) - L, by = mm(c.yMm) - L;
      const bw = mm(c.wMm) + 2 * L, bh = mm(c.hMm) + 2 * L;
      const s = Math.max(bw / artW, bh / artH);
      const aw = artW * s, ah = artH * s;
      const ax = bx + (bw - aw) / 2, ay = by + (bh - ah) / 2;
      const besideY = cells.filter((d) => d !== c && spanY(c, d));
      const besideX = cells.filter((d) => d !== c && spanX(c, d));
      const outL = reach(nearest(besideY.map((d) => c.xMm - (d.xMm + d.wMm))), c.xMm);
      const outR = reach(nearest(besideY.map((d) => d.xMm - (c.xMm + c.wMm))), fit.sheetWMm - (c.xMm + c.wMm));
      const outB = reach(nearest(besideX.map((d) => c.yMm - (d.yMm + d.hMm))), c.yMm);
      const outT = reach(nearest(besideX.map((d) => d.yMm - (c.yMm + c.hMm))), fit.sheetHMm - (c.yMm + c.hMm));
      /* The strips carry the art's edge outward from the BOX edge; the box
         clip is the layout box, and the drawn rect is the cover rect, so the
         art shown inside the box is cropped to it, not squeezed. */
      const xs = axis(bx, bw, outL, outR, mm(fit.sheetWMm));
      const ys = axis(by, bh, outB, outT, mm(fit.sheetHMm));
      return { xs, ys, art: { ax, ay, aw, ah } };
    });
    for (const g of geometry) g.xs.forEach((X, i) => g.ys.forEach((Y, j) => {
      if (i === 1 && j === 1) return;
      if (X.cl <= 0 || Y.cl <= 0) return;
      place(X.b0, Y.b0, X.bl, Y.bl, X.c0, Y.c0, X.cl, Y.cl);
    }));
    for (const g of geometry) {
      const X = g.xs[1]!, Y = g.ys[1]!;
      place(g.art.ax, g.art.ay, g.art.aw, g.art.ah, X.c0, Y.c0, X.cl, Y.cl);
    }
  };

  /* BACKS MIRROR ACROSS ONLY. The rows are hung from the leading edge at the
     cross-cut program's figures, and a back sheet is cut the same way from
     ITS leading edge — so the rows must not move, and the sheet turns over
     about the layout's long edge. That is the press's long-edge flip on A4
     and Letter, and its SHORT-edge flip on the stood-up doubled page, where
     page y is layout x. The panel says which. */
  const spun = opts.spinBacks === true;
  const spinFront = spun && !backPage;
  const frontTurn = (((needsTurn(front) ? 90 : 0) + (spinFront ? 180 : 0)) % 360) as 0 | 90 | 180 | 270;
  const mirrorAcross = true;
  const mirrored = fit.cells.map((c) => ({ ...c, xMm: fit.sheetWMm - (c.xMm + c.wMm) }));

  /* THE PAGE STANDS UP on the doubled stocks: one matrix before any drawing,
     baked into the content, never a /Rotate. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newSheet = () => {
    const pg = out.addPage([mm(fit.pageWMm), mm(fit.pageHMm)]);
    if (fit.rotated) pg.pushOperators(PL.concatTransformationMatrix(0, 1, -1, 0, mm(fit.pageWMm), 0));
    return pg;
  };

  const pages = [newSheet()];
  const frontCells = spinFront ? mirrored : fit.cells;
  drawSheet(pages[0], front, frontTurn, frontCells);
  const cellsFor = [frontCells];
  if (back) {
    const baseBack: 0 | 90 | 180 | 270 = needsTurn(back)
      ? (mirrorAcross ? 270 : 90)
      : (mirrorAcross ? 0 : 180);
    const backTurn = ((baseBack + (spun ? 180 : 0)) % 360) as 0 | 90 | 180 | 270;
    const bp = newSheet();
    drawSheet(bp, back, backTurn, mirrored);
    pages.push(bp);
    cellsFor.push(mirrored);
  }

  pages.forEach((pg, pi) => { if (opts.addMarks !== false) {
    const len = mm(opts.markLenMm ?? 3), off = mm(opts.markOffMm ?? 1.5);
    const w0 = opts.markWeightPt ?? 0.25;
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      pg.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: w0, color: rgb(0, 0, 0) });
    /* In the sheet margins only — every gutter is 3 mm, too narrow for a mark
       that would not run onto the neighbor. */
    const xs = new Set<number>(), ys = new Set<number>();
    for (const c of cellsFor[pi]!) {
      xs.add(mm(c.xMm)); xs.add(mm(c.xMm + c.wMm));
      /* A row that runs off the foot has no edge to mark there. */
      if (c.yMm >= 0) ys.add(mm(c.yMm));
      if (c.yMm + c.hMm >= 0) ys.add(mm(c.yMm + c.hMm));
    }
    const sheetH = mm(fit.sheetHMm), sheetW = mm(fit.sheetWMm);
    for (const x of xs) { line(x, 0, x, len); line(x, sheetH, x, sheetH - len); }
    for (const y of ys) { line(0, y, len, y); line(sheetW, y, sheetW - len, y); }
    for (const cx of fit.cutXMm) {
      line(mm(cx), 0, mm(cx), len + off); line(mm(cx), sheetH, mm(cx), sheetH - len - off);
    }
  } });

  /* THE MARK, last so nothing lands on it: a black bar at the head of each
     block, centered in its column gap, the bar's leading edge inset from the
     sheet edge. The eye sees paper, then black, and indexes every cut from
     that step. On the backs sheet the gap mirrors onto itself, so it is in the
     same place. */
  pages.forEach((pg) => { if (opts.regMark !== false) {
    const inset = Math.max(0, opts.regMarkInsetMm ?? BC_MARK_INSET_MM);
    for (const mx of fit.markXMm) {
      pg.drawRectangle({
        x: mm(mx - BC_MARK_W_MM / 2), y: mm(fit.sheetHMm - inset - BC_MARK_H_MM),
        width: mm(BC_MARK_W_MM), height: mm(BC_MARK_H_MM), color: rgb(0, 0, 0),
      });
    }
  } });

  /* THE RED CUT LINES, over the art, full width or height like the blade and
     entirely outside the cell. Read: no red on a card = the blade is on the
     line; red down an edge = the blade landed outside the line by that width;
     art missing off an edge = it landed inside. */
  pages.forEach((pg, pi) => { if (opts.showCuts === true) {
    const bands = new Set<string>();
    const k = (v: number) => Math.round(v * 1e6) / 1e6;
    for (const c of cellsFor[pi]!) {
      bands.add(`x,${k(c.xMm - BC_CUT_LINE_MM)}`); bands.add(`x,${k(c.xMm + c.wMm)}`);
      bands.add(`y,${k(c.yMm - BC_CUT_LINE_MM)}`); bands.add(`y,${k(c.yMm + c.hMm)}`);
    }
    const band = mm(BC_CUT_LINE_MM);
    pg.pushOperators(PL.pushGraphicsState(), PL.setFillingColor(rgb(1, 0, 0)));
    for (const b of bands) {
      const [ax, at] = b.split(',');
      if (ax === 'x') pg.pushOperators(PL.rectangle(mm(Number(at)), 0, band, mm(fit.sheetHMm)), PL.fill());
      else pg.pushOperators(PL.rectangle(0, mm(Number(at)), mm(fit.sheetWMm), band), PL.fill());
    }
    pg.pushOperators(PL.popGraphicsState());
  } });

  await carryColorContext(src, out);
  return out.save();
}

/* ── Media Size Fix ─────────────────────────────────────────────────────────

   Put a FINISHED file onto the sheet it actually prints on, and center it there
   at 1:1. Nothing is re-imposed and nothing is re-scaled: the artwork keeps its
   exact dimensions and simply gains the paper around it.

   Why this exists. A cover wrap exported at its own size — say 13.75 x 10.5" —
   is a page no press has in its trays. Send it to a Fiery loaded with 11x17 and
   the RIP has to decide what to do with it, and it decides by rotating and
   scaling to taste. The artwork is the right size in the PDF and the wrong size
   coming off the press, and nothing about the file looks broken. Naming the
   media here settles it before the file ever reaches the press.

   Scaling is OFF by default, and deliberately so: a cover that comes back 96%
   is a reprint, and silently shrinking one to make it fit is exactly the
   failure this tool exists to prevent. An oversized page overhangs visibly
   instead — which is a question the operator can answer. */

export interface MediaFitOptions {
  mediaWIn: number;
  mediaHIn: number;
  /** 'auto' (default) describes the sheet in whichever orientation the artwork
   *  fits — the same physical paper, fed the other way. */
  orient?: 'auto' | 'portrait' | 'landscape';
  /** Turn the ARTWORK 90° when that is the only way it fits the media as
   *  described. Off by default: turning the sheet is free, turning the art is a
   *  decision about how the job is fed. */
  rotateArt?: boolean;
  /** Scale a page down when it still will not fit. OFF by default — see above.*/
  shrinkOversize?: boolean;
  alignX?: 'center' | 'left' | 'right';
  alignY?: 'center' | 'bottom' | 'top';
  /* Center the ARTWORK rather than the page box. Default OFF, and it should
     stay off for anything full-bleed: a cover wrap IS its page, and measuring
     ink instead would shift a cover that happens to have a white edge in the
     art. Turn it on only for a file whose page box is bigger than the job drawn
     on it — leftover space from an earlier tool, say. Falls back to the page
     box when there is no canvas to measure with, or the page is blank. */
  centerArt?: boolean;
  /** Longest side, in pixels, of the scan used to find the ink. */
  inkScanPx?: number;
}

/** The inked area of each page, in points, in VISIBLE page coordinates (i.e.
 *  after the page's own /Rotate). Null per page where nothing was found.
 *
 *  Ink is "not transparent and not paper-white": rendered on a transparent
 *  canvas, a pixel counts when it is opaque enough to see AND not white. That
 *  treats an empty page and a page with a white rectangle painted over it the
 *  same way, which is right — neither puts toner down. */
async function inkBoundsPt(
  bytes: Uint8Array, scanPx: number,
): Promise<({ x: number; y: number; w: number; h: number } | null)[]> {
  if (typeof document === 'undefined') return [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfjs: any = await import('pdfjs-dist');
    try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const out: ({ x: number; y: number; w: number; h: number } | null)[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const v1 = page.getViewport({ scale: 1 });          // already honors /Rotate
      const scale = Math.min(scanPx / v1.width, scanPx / v1.height, 2);
      const vp = page.getViewport({ scale });
      const cw = Math.max(1, Math.ceil(vp.width)), ch = Math.max(1, Math.ceil(vp.height));
      const canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.clearRect(0, 0, cw, ch);                        // TRANSPARENT, not white
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const data = ctx.getImageData(0, 0, cw, ch).data;
      let x0 = cw, y0 = ch, x1 = -1, y1 = -1;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const p = (y * cw + x) * 4;
          const a = data[p + 3]!;
          if (a < 12) continue;                            // nothing drawn here
          if (data[p]! >= 250 && data[p + 1]! >= 250 && data[p + 2]! >= 250) continue;  // paper white
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
      if (x1 < x0 || y1 < y0) { out.push(null); continue; }
      // Canvas y runs down, PDF y runs up.
      out.push({
        x: x0 / scale, y: (ch - 1 - y1) / scale,
        w: (x1 - x0 + 1) / scale, h: (y1 - y0 + 1) / scale,
      });
    }
    return out;
  } catch { return []; }
}

export interface MediaFitReport {
  pages: number;
  /** 1-based pages that had to be turned, and that overhang the sheet. */
  turned: number[];
  oversize: number[];
  scaled: number[];
  sheetIn: { wIn: number; hIn: number }[];
  /** The measured inked area per page, when it could be measured. */
  inkIn: { wIn: number; hIn: number }[];
  /** Pages where no ink was found, so the page box was centered instead. */
  noInk: number[];
}

/** Center every page of `bytes` on the named media. Returns the new PDF. */
export async function imposeOnMedia(
  bytes: Uint8Array, opts: MediaFitOptions,
): Promise<{ bytes: Uint8Array; report: MediaFitReport }> {
  const PL = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFArray } = PL;

  /* BUILD IT BY EDITING THE SOURCE PAGES, NOT BY RE-EMBEDDING THEM.
     The first version made a new blank page per sheet and drew the source into
     it as a Form XObject. That renders identically in every viewer — which is
     exactly why it was hard to catch — but structurally it is a different
     document: the page's own content stream is gone, replaced by a single
     `/EmbeddedPdfPage-nnn Do`, with the real content nested one level down
     behind a /BBox and /Matrix. A press controller does not just render a page;
     it inspects it to decide paper, orientation and fit, and a page whose
     content is one nested form gives it much less to go on.
     Fiery Booklet, which this shop runs daily without trouble, edits the source
     pages in place. So does the export finisher. This now does the same: the
     original page object, its own content stream and its own resources are
     kept, and the whole thing is wrapped in ONE transform that moves the
     artwork to where it belongs on the bigger sheet. */
  const doc = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });

  const mw = Math.max(1, opts.mediaWIn) * PT, mh = Math.max(1, opts.mediaHIn) * PT;
  const EPS = 0.5;
  const report: MediaFitReport = { pages: 0, turned: [], oversize: [], scaled: [], sheetIn: [], inkIn: [], noInk: [] };
  const ink = opts.centerArt ? await inkBoundsPt(bytes, opts.inkScanPx ?? 700) : [];

  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    try {
      /* The page's own box, read directly rather than through an embedder —
         the CROP is what every viewer shows and measures, so it is the page. */
      const read = (name: string): number[] | null => {
        let node = page.node;
        for (let guard = 0; node && guard < 8; guard++) {
          const v = node.lookup(PDFName.of(name));
          if (v instanceof PDFArray) return v.asArray().map((n) => Number(n.toString()));
          node = node.lookup(PDFName.of('Parent')) as typeof node;
        }
        return null;
      };
      const media = read('MediaBox');
      if (!media) continue;
      const crop = read('CropBox');
      const vis = crop ?? media;
      const vx = Math.max(media[0]!, vis[0]!), vy = Math.max(media[1]!, vis[1]!);
      const bw = Math.min(media[2]!, vis[2]!) - vx, bh = Math.min(media[3]!, vis[3]!) - vy;
      if (!(bw > 1 && bh > 1)) continue;

      /* A page carrying /Rotate PRINTS with its sides swapped, so that is the
         size the sheet has to accommodate. The rotation itself is left exactly
         as it is — the artwork is not re-oriented behind the operator's back. */
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const swap = rot === 90 || rot === 270;
      const aw = swap ? bh : bw, ah = swap ? bw : bh;

      const fits = (w: number, h: number) => aw <= w + EPS && ah <= h + EPS;
      const slack = (w: number, h: number) => Math.min(w - aw, h - ah);
      let turnSheet = false;
      if (opts.orient === 'portrait') turnSheet = mw > mh;
      else if (opts.orient === 'landscape') turnSheet = mh > mw;
      else if (!fits(mw, mh)) turnSheet = fits(mh, mw) || slack(mh, mw) > slack(mw, mh);
      const shW = turnSheet ? mh : mw, shH = turnSheet ? mw : mh;

      let turnArt = false;
      if (opts.rotateArt && !fits(shW, shH) && ah <= shW + EPS && aw <= shH + EPS) turnArt = true;
      let pw = turnArt ? ah : aw, ph = turnArt ? aw : ah;

      let s = 1;
      if (pw > shW + EPS || ph > shH + EPS) {
        report.oversize.push(i + 1);
        if (opts.shrinkOversize) { s = Math.min(shW / pw, shH / ph); report.scaled.push(i + 1); pw *= s; ph *= s; }
      }
      if (turnArt) report.turned.push(i + 1);

      /* BAKE every rotation into the content and ship /Rotate 0.
         A page box of 12x18 carrying /Rotate 90 prints as 18x12 and is perfectly
         legal — but this file exists to leave a press nothing to interpret, and
         a non-zero /Rotate is one more thing for it to act on. So the source's
         own rotation is folded into the same transform that positions the
         artwork, and the page ships square: box = what prints, /Rotate 0.
         /Rotate is CLOCKWISE, a PDF matrix is counter-clockwise, hence 360-rot. */
      const theta = ((360 - rot) + (turnArt ? 90 : 0)) % 360;
      const quarter = theta === 90 || theta === 270;
      const uw = shW, uh = shH;
      const placedW = (quarter ? bh : bw) * s, placedH = (quarter ? bw : bh) * s;
      let mx = opts.alignX === 'left' ? 0 : opts.alignX === 'right' ? uw - placedW : (uw - placedW) / 2;
      let my = opts.alignY === 'bottom' ? 0 : opts.alignY === 'top' ? uh - placedH : (uh - placedH) / 2;

      // Center the INK rather than the box, when asked and when measurable.
      const ib = ink[i];
      if (ib) {
        const r = quarter ? { x: bh - ib.y - ib.h, y: ib.x, w: ib.h, h: ib.w } : ib;
        const iw = r.w * s, ih = r.h * s;
        const wantX = opts.alignX === 'left' ? 0 : opts.alignX === 'right' ? uw - iw : (uw - iw) / 2;
        const wantY = opts.alignY === 'bottom' ? 0 : opts.alignY === 'top' ? uh - ih : (uh - ih) / 2;
        mx += wantX - (mx + r.x * s); my += wantY - (my + r.y * s);
        report.inkIn.push({ wIn: r.w / PT, hIn: r.h / PT });
      } else if (opts.centerArt) report.noInk.push(i + 1);

      /* ONE transform, wrapped round the page's existing content: rotate by
         theta, scale by s, then put the result at (mx, my). Each row is derived
         from where the source box's corners land under that rotation — e.g. at
         90 degrees (x,y) -> (-y,x), so x runs -(vy+bh)s..-vy*s and y runs
         vx*s..(vx+bw)s, and the offsets bring those back to mx and my. */
      const M: Record<number, [number, number, number, number, number, number]> = {
        0:   [s, 0, 0, s, mx - vx * s, my - vy * s],
        90:  [0, s, -s, 0, mx + (vy + bh) * s, my - vx * s],
        180: [-s, 0, 0, -s, mx + (vx + bw) * s, my + (vy + bh) * s],
        270: [0, -s, s, 0, mx - vy * s, my + (vx + bw) * s],
      };
      const m = M[theta] ?? M[0]!;
      /* getContentStream/createContentStream are marked private in pdf-lib's
         typings but are the documented mechanism its own translateContent uses;
         there is no public way to prepend a matrix. Reached through a narrow
         typed view rather than `any`, so a signature change still fails here. */
      const inner = page as unknown as {
        getContentStream(): unknown;
        createContentStream(...ops: unknown[]): Parameters<typeof doc.context.register>[0];
      };
      page.node.normalize();
      inner.getContentStream();
      const startRef = doc.context.register(inner.createContentStream(
        PL.pushGraphicsState(), PL.concatTransformationMatrix(...m),
      ));
      const endRef = doc.context.register(inner.createContentStream(PL.popGraphicsState()));
      page.node.wrapContentStreams(startRef, endRef);

      page.setRotation(PL.degrees(0));            // the rotation now lives in the content
      page.setMediaBox(0, 0, uw, uh);
      page.setCropBox(0, 0, uw, uh);
      /* Media > Bleed > Trim, both on the artwork: the trim IS the job, and an
         invalid nesting is an instruction that contradicts itself. */
      const bx = Math.max(0, mx), by = Math.max(0, my);
      const tw = Math.min(placedW, uw - bx), th = Math.min(placedH, uh - by);
      if (tw > 1 && th > 1) { page.setBleedBox(bx, by, tw, th); page.setTrimBox(bx, by, tw, th); }

      report.sheetIn.push({ wIn: shW / PT, hIn: shH / PT });
    } catch { /* an unusual page is left as it is rather than risking its geometry */ }
  }
  report.pages = pages.length;
  return { bytes: await doc.save(), report };
}

// ── Raised metal ────────────────────────────────────────────────────────────
// A spot plate for raised metallic/foil finishing. On a UV flatbed the relief
// is built by laying the spot repeatedly, so this emits COVERAGE (how much
// metal a pixel gets), not a hard on/off — the plate follows the artwork's
// linework and specular highlights, which is where foil actually reads.

/* The shop's settled raised-metal plate, tuned on press and set as the default
   on 2026-09-06. ONE definition: the engine falls back to these, the step's
   defaults come from them, and the panel's sliders read them. Four separate
   copies of these numbers existed before, which is how a default silently stops
   matching what the tool actually does. */
export const RAISED_METAL_DEFAULTS = {
  dpi: 300,
  edgeGain: 1,          // line art — edge strength
  highlightGain: 0.3,   // speculars, kept well back so they don't fight the tone
  highlightFrom: 200,   // luminance at which a highlight starts counting
  toneGain: 0.8,        // gray tone: the relief follows the art's own shading
  floor: 24,            // noise floor — drop weak specks
  gamma: 0.6,           // line weight, <1 fatter
  matteTighten: 2.5,
  subjectOnly: false,
  spotName: 'V1',
  whiteName: 'W1',
} as const;

export interface RaisedMetalTuning {
  edgeGain?: number;        // weight of the linework (default 1)
  highlightGain?: number;   // weight of specular highlights (default 0.6)
  highlightFrom?: number;   // luminance where a highlight starts (default 200)
  floor?: number;           // drop coverage below this — kills sensor/JPEG noise (default 24)
  gamma?: number;           // <1 fattens the lines, >1 thins them (default 1)
  // A slight gray tone under the linework so the relief modulates with the art
  // instead of being flat lines. Small by design (default 0.18); darker art
  // gets more varnish, which is where the shading and metal mass sits.
  toneGain?: number;
}

// Fast separable Gaussian (three box passes ≈ a true Gaussian).
function blurPlane(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius < 1) return src.slice();
  let a = src.slice(), b = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass++) {
    const win = 2 * radius + 1;
    for (let y = 0; y < h; y++) {                       // horizontal
      const row = y * w; let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += a[row + Math.min(w - 1, Math.max(0, k))]!;
      for (let x = 0; x < w; x++) {
        b[row + x] = sum / win;
        sum += a[row + Math.min(w - 1, x + radius + 1)]! - a[row + Math.min(w - 1, Math.max(0, x - radius))]!;
      }
    }
    for (let x = 0; x < w; x++) {                       // vertical
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += b[Math.min(h - 1, Math.max(0, k)) * w + x]!;
      for (let y = 0; y < h; y++) {
        a[y * w + x] = sum / win;
        sum += b[Math.min(h - 1, y + radius + 1) * w + x]! - b[Math.min(h - 1, Math.max(0, y - radius)) * w + x]!;
      }
    }
    const t = a; a = b === t ? a : a; b = new Float32Array(w * h);
  }
  return a;
}

// XDoG (extended difference-of-Gaussians) + specular highlights → 0..255 metal
// coverage. XDoG, not Sobel: painted/airbrushed art has soft gradients that a
// gradient operator barely registers, leaving an almost-empty plate. DoG
// responds to the STRUCTURE instead, so it pulls real ink-like linework out of
// fully rendered art. Pure, so the look is unit-testable without a canvas.
export function metalMaskFromPixels(
  rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, t?: RaisedMetalTuning,
): Uint8Array {
  const D = RAISED_METAL_DEFAULTS;
  const edgeGain = t?.edgeGain ?? D.edgeGain, hlGain = t?.highlightGain ?? D.highlightGain;
  const hlFrom = t?.highlightFrom ?? D.highlightFrom, floor = t?.floor ?? D.floor, gamma = t?.gamma ?? D.gamma;
  const toneGain = t?.toneGain ?? D.toneGain;
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    // Transparent artwork gets no metal at all.
    lum[i] = rgba[p + 3]! <= 4 ? -1 : 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
  }
  const out = new Uint8Array(w * h);
  // XDoG: blur at two scales, subtract, then soft-threshold. `radius` scales
  // with the image so the line weight is consistent at any resolution.
  const flat = new Float32Array(w * h);
  for (let i = 0; i < flat.length; i++) flat[i] = lum[i]! < 0 ? 255 : lum[i]!;
  const r1 = Math.max(1, Math.round(Math.min(w, h) / 400));
  const g1 = blurPlane(flat, w, h, r1);
  const g2 = blurPlane(flat, w, h, Math.max(r1 + 1, Math.round(r1 * 1.6)));
  const TAU = 0.985, PHI = 0.045;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = lum[y * w + x]!;
      if (c < 0) continue;                                   // transparent
      // Positive where the pixel is darker than its surroundings — i.e. a line.
      const dog = g1[y * w + x]! - TAU * g2[y * w + x]!;
      // Soft ramp so the line keeps its anti-aliasing instead of stair-stepping.
      const edge = Math.min(255, Math.max(0, -dog) * PHI * 255) * edgeGain;
      // Specular highlight: how far above the highlight point this pixel sits.
      const hl = c > hlFrom ? ((c - hlFrom) / (255 - hlFrom)) * 255 * hlGain : 0;
      // Linework/highlights, plus a slight gray tone from the art's own shading.
      const tone = toneGain > 0 ? (1 - c / 255) * 255 * toneGain : 0;
      let v = Math.min(255, Math.max(edge, hl) + tone);
      // Drop the noise floor CONTINUOUSLY — subtract it and rescale — instead
      // of cutting at it. A hard `v < floor -> 0` puts a step in the middle of
      // every soft gradient, and a step along a curve is a staircase. This
      // reaches zero at the same place and stays smooth on the way there.
      if (v <= floor) continue;
      v = ((v - floor) / (255 - floor)) * 255;
      if (gamma !== 1) v = 255 * Math.pow(Math.min(1, v / 255), gamma);
      out[y * w + x] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  // Auto-normalize: without it a softly painted page plates at ~20% and the
  // varnish "doesn't do much". Scale so the strongest linework reaches full ink.
  let peak = 0;
  for (let i = 0; i < out.length; i++) if (out[i]! > peak) peak = out[i]!;
  if (peak > 0 && peak < 255) {
    const k = 255 / peak;
    for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.round(out[i]! * k));
  }
  return out;
}

export interface RaisedMetalOptions extends RaisedMetalTuning {
  page?: number;
  dpi?: number;             // plate resolution (default 300)
  spotName?: string;        // varnish channel name (default 'V1')
  whiteName?: string;       // white channel name on the color pass (default 'W1')
  subjectOnly?: boolean;    // gate to the SAM subject so the background stays flat
  matteTighten?: number;    // pull the matte's soft fringe in (1 = as the model gives it)
  // TWO-PASS BUILD, printed in this order:
  //  'varnish' — the raised plate ONLY: line art + slight gray tone on the
  //              varnish channel, no color and no white. Print and cure this
  //              first; the repeated varnish passes build the relief.
  //  'color'  — the artwork with its white under-base, overprinted on the
  //              cured varnish so the finish reads as raised metal.
  // Both come out the same pixel size, so they register.
  pass?: 'varnish' | 'color';
}

// RGB + (transparency) + the metal spot channel, in the same uncompressed,
// interleaved TIFF the RIP already takes for W1/V1 — including their INVERTED
// spot polarity (0 = full ink). See CLAUDE.md rules 2/4/6.
export async function raisedMetalTiff(src: Uint8Array, opts?: RaisedMetalOptions): Promise<Uint8Array> {
  const { encodeRgbSpotTiff } = await import('./tiff');
  const { srgbProfile } = await import('./srgb-profile');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }

  const dpi = opts?.dpi ?? 300;
  const doc = await pdfjs.getDocument({ data: src.slice() }).promise;
  const pageNo = Math.min(doc.numPages, Math.max(1, Math.round(opts?.page ?? 1)));
  const pg = await doc.getPage(pageNo);
  const vp = pg.getViewport({ scale: dpi / 72 });
  const W = Math.max(1, Math.ceil(vp.width)), H = Math.max(1, Math.ceil(vp.height));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H)
    : Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await pg.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
  const img = ctx.getImageData(0, 0, W, H).data;

  const metal = metalMaskFromPixels(img, W, H, opts);

  if (opts?.subjectOnly) {
    // Feather 2 and MULTIPLY — never a `< 128` cut. A binary gate turns the
    // mask outline into a hard 1px edge, which on the white plate prints as a
    // jagged line. Multiplying keeps a soft ramp across the boundary, the same
    // rule the Divinity Box works under (CLAUDE.md 6): no thresholds, keep the
    // anti-aliasing.
    const subj = await subjectMask(canvas, W, H, img, `metal:${W}x${H}`, 2, opts?.matteTighten ?? 1);
    if (subj) for (let i = 0; i < metal.length; i++) {
      metal[i] = Math.round((metal[i]! * subj[i]!) / 255);
    }
  }

  const spot = opts?.spotName || 'V1';
  const white = opts?.whiteName || 'W1';
  const pass = opts?.pass ?? 'varnish';

  // BOTH passes carry BOTH spot channels in the fixed order W1 then V1, with
  // the unused plate left empty. A RIP mapping by CHANNEL ORDER assigns
  // Spot1 -> W1 and Spot2 -> V1, so a file with only the varnish channel lands
  // in Spot1 and prints WHITE. Keeping the order also satisfies CLAUDE.md
  // rule 2 and matches the Divinity Box's layout.
  const spots = [white, spot];
  const spp = 6;                                     // R G B A W1 V1
  const buf = new Uint8Array(W * H * spp);
  const isVarnish = pass === 'varnish';
  for (let i = 0, p = 0, q = 0; i < W * H; i++, p += 4, q += spp) {
    const a = img[p + 3]!;
    if (isVarnish) {
      // Pass 1 — relief only: no color, no white, just the varnish plate.
      buf[q] = 255; buf[q + 1] = 255; buf[q + 2] = 255;
      buf[q + 3] = 255;                              // opaque, so the RIP keeps it
      buf[q + 4] = 255;                              // W1 empty (INVERTED: 255 = no ink)
      buf[q + 5] = 255 - metal[i]!;                  // V1 carries the plate
    } else {
      // Pass 2 — artwork over the cured varnish, with white ONLY under the
      // raised metal so those areas sit on an opaque base and read reflective.
      // Everything else prints straight onto the stock: no white is wasted, and
      // a full-bleed opaque cover no longer floods the white head.
      buf[q] = img[p]!; buf[q + 1] = img[p + 1]!; buf[q + 2] = img[p + 2]!;
      buf[q + 3] = a;
      const wInk = a > 0 ? metal[i]! : 0;            // never white on transparent art
      buf[q + 4] = 255 - wInk;                       // INVERTED: 0 = full white
      buf[q + 5] = 255;                              // V1 empty this pass
    }
  }
  return encodeRgbSpotTiff({
    width: W, height: H, interleaved: buf, spotNames: spots,
    alpha: true, iccProfile: srgbProfile(), dpi,
  });
}

// ── Braille (Grade-1) ───────────────────────────────────────────────────────
const BRAILLE_G1: Record<string, number[]> = {
  a: [1], b: [1, 2], c: [1, 4], d: [1, 4, 5], e: [1, 5], f: [1, 2, 4], g: [1, 2, 4, 5], h: [1, 2, 5], i: [2, 4], j: [2, 4, 5],
  k: [1, 3], l: [1, 2, 3], m: [1, 3, 4], n: [1, 3, 4, 5], o: [1, 3, 5], p: [1, 2, 3, 4], q: [1, 2, 3, 4, 5], r: [1, 2, 3, 5], s: [2, 3, 4], t: [2, 3, 4, 5],
  u: [1, 3, 6], v: [1, 2, 3, 6], w: [2, 4, 5, 6], x: [1, 3, 4, 6], y: [1, 3, 4, 5, 6], z: [1, 3, 5, 6],
  ' ': [], '.': [2, 5, 6], ',': [2], '-': [3, 6], '?': [2, 3, 6], '!': [2, 3, 5], "'": [3], ';': [2, 3], ':': [2, 5],
};
type Cell = number[] | '\n';
function textToBrailleCells(text: string): Cell[] {
  const cells: Cell[] = [];
  let numberMode = false;
  for (const raw of text) {
    if (raw === '\n') { cells.push('\n'); numberMode = false; continue; }
    const ch = raw.toLowerCase();
    if (ch >= '0' && ch <= '9') {
      if (!numberMode) { cells.push([3, 4, 5, 6]); numberMode = true; }   // number sign ⠼
      const idx = ch === '0' ? 9 : ch.charCodeAt(0) - 49;                 // '1'→0 … '9'→8, '0'→9
      cells.push(BRAILLE_G1['abcdefghij'[idx]!]!);
    } else {
      numberMode = false;
      cells.push(BRAILLE_G1[ch] ?? []);                                   // unknown → blank cell
    }
  }
  return cells;
}

export interface BrailleOptions {
  text: string;
  xPt?: number; yPt?: number;    // top-left origin of the first dot (default 1" in from top-left)
  dotDiaPt?: number;             // default 4.25 (1.5 mm)
  dotPitchPt?: number;           // within-cell dot spacing (default 7.09 = 2.5 mm)
  cellSpacePt?: number;          // cell-to-cell advance (default 17.0 = 6 mm)
  lineSpacePt?: number;          // line-to-line advance (default 28.35 = 10 mm)
  spotName?: string;             // optional Separation channel (e.g. 'Varnish' / 'Emboss')
  tint?: number;
  previewColor?: { r: number; g: number; b: number };
  pages?: string;
}

export async function addBraille(bytes: Uint8Array, opts: BrailleOptions): Promise<Uint8Array> {
  const PL = await import('pdf-lib');
  const { PDFDocument } = PL;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const n = pages.length;
  const sel = parsePageRange(opts.pages ?? 'all', n);
  const r = (opts.dotDiaPt ?? 4.25) / 2;
  const pitch = opts.dotPitchPt ?? 7.09;
  const cellAdv = opts.cellSpacePt ?? 17.0;
  const lineAdv = opts.lineSpacePt ?? 28.35;
  const cells = textToBrailleCells(opts.text);
  const useSpot = !!opts.spotName;
  const preview = opts.previewColor ?? { r: 0.55, g: 0.55, b: 0.6 };
  const cache: SepCache = new Map();
  for (let i = 0; i < n; i++) {
    if (!sel.has(i + 1)) continue;
    const page = pages[i]!;
    const { width, height } = page.getSize();
    const sx = opts.xPt ?? 72;
    let cx = sx, cy = (opts.yPt ?? height - 72);
    let ops = '\nq\n';
    if (useSpot) { const resName = ensureSeparation(PL, doc, page, opts.spotName!, preview, cache); ops += `/${resName} cs\n${F(opts.tint ?? 1)} scn\n`; }
    else ops += `${F(preview.r)} ${F(preview.g)} ${F(preview.b)} rg\n`;
    for (const cell of cells) {
      if (cell === '\n') { cx = sx; cy -= lineAdv; continue; }
      for (const d of cell) {
        const col = d <= 3 ? 0 : 1, row = (d - 1) % 3;
        ops += circleOps(cx + col * pitch, cy - row * pitch, r) + '\nf\n';
      }
      cx += cellAdv;
      if (cx > width - sx) { cx = sx; cy -= lineAdv; }                    // wrap at the right margin
    }
    ops += 'Q\n';
    addContentStream(PL, doc.context, page, ops, false);
  }
  return doc.save();
}

// ── Nesting (Stickers): bin-packing + optional true-shape ───────────────────
// Packs the source pages (which may be different sizes = different stickers)
// onto sheets or a roll, minimizing waste. Bounding-box mode uses a skyline
// bottom-left packer with optional 90° rotation. True-shape mode rasterizes each
// item's alpha outline (via pdf.js) and packs into each other's negative space.

export interface NestOptions {
  sheetWIn: number; sheetHIn: number;
  roll: boolean;            // roll media: fixed width, variable (grown) length
  paddingIn: number;        // gap between items
  marginIn: number;         // keep-away from sheet edges
  allowRotate: boolean;     // allow 90° rotation
  copies: number;           // copies per source page
  fillSheet: boolean;       // fill a sheet with copies (ignores `copies`)
  trueShape?: boolean;      // rasterize outlines + pack into negative space
  dpi?: number;             // rasterization DPI for true-shape (default 36)
}

interface NestItem { page: number; w: number; h: number; }
interface NestPlaced { page: number; x: number; y: number; w: number; h: number; rot: boolean; }

// Skyline bottom-left: find the lowest, then leftmost, spot for a w×h box.
function skylineFind(sky: { x: number; y: number; w: number }[], w: number, h: number, sheetW: number, sheetH: number): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  for (let i = 0; i < sky.length; i++) {
    const x = sky[i]!.x;
    if (x + w > sheetW + 1e-6) continue;
    // max skyline height over [x, x+w]
    let y = 0, covered = 0, j = i;
    while (j < sky.length && covered < w - 1e-6) { y = Math.max(y, sky[j]!.y); covered += sky[j]!.w; j++; }
    if (covered < w - 1e-6) continue;                 // ran off the edge
    if (y + h > sheetH + 1e-6) continue;
    if (!best || y < best.y - 1e-6 || (Math.abs(y - best.y) < 1e-6 && x < best.x)) best = { x, y };
  }
  return best;
}
function skylinePlace(sky: { x: number; y: number; w: number }[], x: number, y: number, w: number, h: number) {
  const top = y + h;
  const out: { x: number; y: number; w: number }[] = [];
  for (const s of sky) {
    const sx0 = s.x, sx1 = s.x + s.w;
    if (sx1 <= x + 1e-6 || sx0 >= x + w - 1e-6) { out.push(s); continue; }   // untouched
    if (sx0 < x - 1e-6) out.push({ x: sx0, y: s.y, w: x - sx0 });            // left remainder
    if (sx1 > x + w + 1e-6) out.push({ x: x + w, y: s.y, w: sx1 - (x + w) });// right remainder
  }
  out.push({ x, y: top, w });
  out.sort((a, b) => a.x - b.x);
  // merge equal-height neighbors
  const merged: { x: number; y: number; w: number }[] = [];
  for (const s of out) { const last = merged[merged.length - 1]; if (last && Math.abs(last.y - s.y) < 1e-6 && Math.abs(last.x + last.w - s.x) < 1e-6) last.w += s.w; else merged.push({ ...s }); }
  return merged;
}

// Rasterize a page to a coarse boolean occupancy grid via pdf.js (browser only).
// grid[row][col] = true where the artwork is non-transparent. cellPt = grid cell
// size in points. Returns null if pdf.js / canvas is unavailable.
async function rasterizeOccupancy(bytes: Uint8Array, pageIndex: number, cellPt: number): Promise<boolean[][] | null> {
  try {
    if (typeof document === 'undefined') return null;   // no DOM (e.g. Node) → skip
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfjs: any = await import('pdfjs-dist');
    try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const page = await doc.getPage(pageIndex + 1);
    const scale = 72 / cellPt;                            // one output pixel ≈ one grid cell
    const vp = page.getViewport({ scale });
    const cols = Math.max(1, Math.ceil(vp.width)), rows = Math.max(1, Math.ceil(vp.height));
    const canvas = document.createElement('canvas');
    canvas.width = cols; canvas.height = rows;
    const ctx = canvas.getContext('2d')!;
    await page.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
    const data = ctx.getImageData(0, 0, cols, rows).data;
    const grid: boolean[][] = [];
    for (let r = 0; r < rows; r++) { const row: boolean[] = []; for (let c = 0; c < cols; c++) row.push(data[(r * cols + c) * 4 + 3]! > 16); grid.push(row); }
    return grid;
  } catch { return null; }
}

// True-shape pack: place each item's solid cells into the sheet's free cells
// (bottom-left-first), so shapes nest into each other's negative space.
async function nestTrueShape(bytes: Uint8Array, srcPages: any[], items: NestItem[], opts: NestOptions): Promise<NestPlaced[][] | null> {
  const cellPt = Math.max(2, 72 / (opts.dpi ?? 36));     // grid resolution
  const occ: (boolean[][] | null)[] = [];
  for (let i = 0; i < srcPages.length; i++) occ[i] = await rasterizeOccupancy(bytes, i, cellPt);
  if (occ.some(o => !o)) return null;                    // rasterization unavailable → fall back
  const pad = Math.round((opts.paddingIn * PT) / cellPt);
  const m = Math.round((opts.marginIn * PT) / cellPt);
  const SW = Math.floor((opts.sheetWIn * PT) / cellPt) - 2 * m;
  const SH = opts.roll ? 100000 : Math.floor((opts.sheetHIn * PT) / cellPt) - 2 * m;
  const rot90 = (g: boolean[][]) => { const R = g.length, C = g[0]!.length; const o: boolean[][] = Array.from({ length: C }, () => new Array(R).fill(false)); for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (g[r]![c]) o[C - 1 - c]![r] = true; return o; };
  const sheets: NestPlaced[][] = [];
  let grid: Uint8Array = new Uint8Array(SW * (opts.roll ? 4000 : SH));
  let gridH = opts.roll ? 4000 : SH;
  let placed: NestPlaced[] = [];
  const fits = (shape: boolean[][], px: number, py: number) => {
    const R = shape.length, C = shape[0]!.length;
    if (px + C > SW || py + R > gridH) return false;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (shape[r]![c]) { const gy = py + r, gx = px + c; if (grid[gy * SW + gx]) return false; }
    return true;
  };
  const stamp = (shape: boolean[][], px: number, py: number) => { const R = shape.length, C = shape[0]!.length; for (let r = -pad; r < R + pad; r++) for (let c = -pad; c < C + pad; c++) { const sr = Math.min(Math.max(r, 0), R - 1), sc = Math.min(Math.max(c, 0), C - 1); if (shape[sr]![sc]) { const gy = py + r, gx = px + c; if (gy >= 0 && gy < gridH && gx >= 0 && gx < SW) grid[gy * SW + gx] = 1; } } };
  const flush = () => { if (placed.length) sheets.push(placed); placed = []; grid = new Uint8Array(SW * gridH); };
  for (const it of items) {
    const shapes: [boolean[][], boolean][] = [[occ[it.page]!, false]];
    if (opts.allowRotate) shapes.push([rot90(occ[it.page]!), true]);
    let done = false;
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      let best: { x: number; y: number; shape: boolean[][]; rot: boolean } | null = null;
      for (const [shape, rot] of shapes) {
        outer: for (let py = 0; py <= gridH - shape.length; py++) for (let px = 0; px <= SW - shape[0]!.length; px++) {
          if (fits(shape, px, py)) { if (!best || py < best.y || (py === best.y && px < best.x)) best = { x: px, y: py, shape, rot }; break outer; }
        }
      }
      if (best) { stamp(best.shape, best.x, best.y); const w = (best.rot ? it.h : it.w), h = (best.rot ? it.w : it.h); placed.push({ page: it.page, x: (m + best.x) * cellPt, y: best.y * cellPt, w, h, rot: best.rot }); done = true; }
      else if (opts.fillSheet) { done = true; }
      else flush();
    }
    if (opts.fillSheet && !done) break;
  }
  if (placed.length) sheets.push(placed);
  return sheets.length ? sheets : null;
}

export async function nestPdf(bytes: Uint8Array, opts: NestOptions): Promise<Uint8Array> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  if (!srcPages.length) throw new Error('Empty PDF');
  const pad = opts.paddingIn * PT, m = opts.marginIn * PT;
  const sheetW = opts.sheetWIn * PT - 2 * m;
  const sheetH = (opts.roll ? Infinity : opts.sheetHIn * PT - 2 * m);
  // Build the item list.
  const base: NestItem[] = srcPages.map((p, i) => { const s = p.getSize(); return { page: i, w: s.width, h: s.height }; });
  const items: NestItem[] = [];
  if (opts.fillSheet) { const per = 400; for (let c = 0; c < per; c++) for (const b of base) items.push({ ...b }); }
  else { for (let c = 0; c < Math.max(1, opts.copies); c++) for (const b of base) items.push({ ...b }); }
  // Sort tallest-first for better skyline packing.
  items.sort((a, b) => b.h - a.h);

  // True-shape nesting (pdf.js) when requested; falls back to bounding-box if the
  // rasterizer is unavailable (e.g. non-browser) or nothing rasterized.
  if (opts.trueShape) {
    const ts = await nestTrueShape(bytes, srcPages, items, opts);
    if (ts) return renderNest(await PDFDocument.create(), srcPages, ts, opts, degrees);
  }

  const sheets: NestPlaced[][] = [];
  let sky: { x: number; y: number; w: number }[] = [{ x: 0, y: 0, w: sheetW }];
  let placed: NestPlaced[] = [];
  let maxTop = 0;
  const newSheet = () => { if (placed.length) sheets.push(placed); placed = []; sky = [{ x: 0, y: 0, w: sheetW }]; maxTop = 0; };
  for (const it of items) {
    const tryOrient: [number, number, boolean][] = opts.allowRotate ? [[it.w, it.h, false], [it.h, it.w, true]] : [[it.w, it.h, false]];
    let done = false;
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      let bestPos: { x: number; y: number; w: number; h: number; rot: boolean } | null = null;
      for (const [w, h, rot] of tryOrient) {
        const wp = w + pad, hp = h + pad;
        const pos = skylineFind(sky, wp, hp, sheetW, sheetH);
        if (pos && (!bestPos || pos.y < bestPos.y)) bestPos = { x: pos.x, y: pos.y, w: wp, h: hp, rot };
      }
      if (bestPos) { placed.push({ page: it.page, x: m + bestPos.x, y: bestPos.y, w: bestPos.w - pad, h: bestPos.h - pad, rot: bestPos.rot }); sky = skylinePlace(sky, bestPos.x, bestPos.y, bestPos.w, bestPos.h); maxTop = Math.max(maxTop, bestPos.y + bestPos.h); done = true; }
      else if (opts.fillSheet) { done = true; }   // sheet full — stop adding for fill mode on this size
      else { newSheet(); }                          // start a fresh sheet and retry once
    }
    if (opts.fillSheet && !done) break;
  }
  if (placed.length) sheets.push(placed);
  if (!sheets.length) throw new Error('Nothing fit — increase sheet size or reduce item size.');
  return renderNest(await PDFDocument.create(), srcPages, sheets, opts, degrees);
}

// Render packed sheets to a PDF (shared by bounding-box + true-shape paths).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function renderNest(outDoc: any, srcPages: any[], sheets: NestPlaced[][], opts: NestOptions, degrees: any): Promise<Uint8Array> {
  const m = opts.marginIn * PT;
  const embeds = await outDoc.embedPages(srcPages);
  for (const sheet of sheets) {
    const usedTop = Math.max(...sheet.map(p => p.y + p.h));
    const pageH = opts.roll ? usedTop + 2 * m : opts.sheetHIn * PT;
    const pg = outDoc.addPage([opts.sheetWIn * PT, pageH]);
    for (const it of sheet) {
      const emb = embeds[it.page]!;
      const yTop = pageH - m - (it.y + it.h);   // convert top-down pack coords to PDF (bottom-up)
      if (it.rot) pg.drawPage(emb, { x: it.x + it.w, y: yTop, width: it.h, height: it.w, rotate: degrees(90) });
      else pg.drawPage(emb, { x: it.x, y: yTop, width: it.w, height: it.h });
    }
  }
  await carryColorContext(srcPages[0]?.doc, outDoc);
  return outDoc.save();
}

// ── Press color bar (Step 2 of the press workflow) ──────────────────────────
// Overlays a strip of process/tint/registration patches along one edge of each
// selected sheet — unlike `addColorBar` the page is NOT grown; the bar sits in
// the sheet margin like a real press control strip.

export interface PressColorBarOptions {
  location: 'top' | 'bottom' | 'left' | 'right';
  marginAlongIn: number;    // inset from the sheet corners along the bar
  marginAcrossIn: number;   // inset from the sheet edge (perpendicular)
  pages?: string;
  sizeIn: number;           // patch size (bar thickness)
  colors: boolean;          // CMYK process patches + tints + grays
  spotColors: boolean;      // registration black + spot approximations
  shapes: { solid?: boolean; diagonal?: boolean; tint?: boolean; rings?: boolean; starburst?: boolean; target?: boolean };
  repeat: boolean;          // tile the sequence across the full edge
  layer?: string;           // informational (carried into JDF; PDFs stay flat)
}

export async function addPressColorBar(bytes: Uint8Array, opts: PressColorBarOptions): Promise<Uint8Array> {
  const { PDFDocument, cmyk, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', pages.length);
  const s = Math.max(2, opts.sizeIn*PT);
  const vertical = opts.location === 'left' || opts.location === 'right';

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Painter = (pg: any, x: number, y: number) => void;
  const painters: Painter[] = [];
  const K = (c:number,m:number,y2:number,k:number) => cmyk(c,m,y2,k);
  const patch = (col: unknown): Painter => (pg,x,y) => pg.drawRectangle({ x, y, width: s, height: s, color: col });
  const diag = (col: unknown): Painter => (pg,x,y) => {
    pg.drawRectangle({ x, y, width: s, height: s, borderColor: col, borderWidth: 0.5 });
    pg.drawSvgPath(`M0 0 L${s} 0 L0 ${s} Z`, { x, y: y+s, color: col });
  };
  const target: Painter = (pg,x,y) => {
    const cx=x+s/2, cy=y+s/2, r=s*0.38, col=K(1,1,1,1);
    pg.drawCircle({ x: cx, y: cy, size: r, borderColor: col, borderWidth: 0.6 });
    pg.drawLine({ start:{x:cx-s/2,y:cy}, end:{x:cx+s/2,y:cy}, thickness:0.6, color: col });
    pg.drawLine({ start:{x:cx,y:cy-s/2}, end:{x:cx,y:cy+s/2}, thickness:0.6, color: col });
  };
  const rings: Painter = (pg,x,y) => {
    const cx=x+s/2, cy=y+s/2, col=K(0,0,0,1);
    for (const f of [0.45, 0.3, 0.15]) pg.drawCircle({ x: cx, y: cy, size: s*f, borderColor: col, borderWidth: 0.5 });
  };
  const starburst: Painter = (pg,x,y) => {
    const cx=x+s/2, cy=y+s/2, r=s*0.45, col=K(0,0,0,1);
    for (let i=0;i<12;i++) { const a=(i/12)*Math.PI*2;
      pg.drawLine({ start:{x:cx+Math.cos(a)*r*0.25,y:cy+Math.sin(a)*r*0.25}, end:{x:cx+Math.cos(a)*r,y:cy+Math.sin(a)*r}, thickness:0.5, color: col });
    }
  };

  if (opts.colors) {
    painters.push(patch(K(1,0,0,0)), patch(K(0,1,0,0)), patch(K(0,0,1,0)), patch(K(0,0,0,1)));
    if (opts.shapes.tint !== false) painters.push(patch(K(0.5,0,0,0)), patch(K(0,0.5,0,0)), patch(K(0,0,0.5,0)), patch(K(0,0,0,0.5)));
    painters.push(patch(K(0,0,0,0.25)), patch(K(0,0,0,0.75)), patch(K(1,1,0,0)), patch(K(0,1,1,0)), patch(K(1,0,1,0)));
  }
  if (opts.spotColors) painters.push(patch(K(1,1,1,1)), patch(rgb(0.42,0.2,0.6)), patch(rgb(0.06,0.55,0.45)));
  if (opts.shapes.diagonal) painters.push(diag(K(1,0,0,0)), diag(K(0,0,0,1)));
  if (opts.shapes.rings) painters.push(rings);
  if (opts.shapes.starburst) painters.push(starburst);
  if (opts.shapes.target !== false) painters.push(target);
  if (!painters.length) painters.push(patch(K(0,0,0,1)), target);

  for (let i = 0; i < pages.length; i++) {
    if (!sel.has(i+1)) continue;
    const pg = pages[i]!;
    const { width: w, height: h } = pg.getSize();
    const mAlong = opts.marginAlongIn*PT, mAcross = opts.marginAcrossIn*PT;
    const track = (vertical ? h : w) - 2*mAlong;
    if (track < s) continue;
    const count = opts.repeat ? Math.floor(track/s) : Math.min(painters.length, Math.floor(track/s));
    for (let j = 0; j < count; j++) {
      const paint = painters[j % painters.length]!;
      const along = mAlong + j*s;
      if (opts.location === 'top') paint(pg, along, h - mAcross - s);
      else if (opts.location === 'bottom') paint(pg, along, mAcross);
      else if (opts.location === 'left') paint(pg, mAcross, along);
      else paint(pg, w - mAcross - s, along);
    }
  }
  return doc.save();
}

// ── Cutter / registration marks (digital cutting tables) ────────────────────
// Adds the optical registration targets cutters (Zünd, Kongsberg, Graphtec,
// Summa…) use to locate the sheet, plus optional dielines per cut type and a
// marks-only output for cut-file separation.

export interface CutterMarksOptions {
  cutTypes: Array<'thru' | 'kiss' | 'crease' | 'perf' | 'fold'>;
  shape: 'circle' | 'square' | 'corner';
  sizeIn: number;
  placement: 'inside' | 'outside';   // relative to the reference box
  refBox: 'media' | 'trim';
  marginIn: number;
  cornersAndEdges?: boolean;         // false = corners only
  keySlot?: number;                  // 0-11 clockwise from top-left; -1/undefined = none
  keyDistIn?: number;                // distance of the key mark from its corner mark
  layer?: string;                    // informational (JDF regmark layer name)
  pages?: string;
  addDielines?: boolean;
  removeArtwork?: boolean;           // output a cut-marks-only file
}

export async function addCutterMarks(bytes: Uint8Array, opts: CutterMarksOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = src.getPages();
  const sel = parsePageRange(opts.pages ?? 'all', srcPages.length);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let doc: any = src, pages: any[] = srcPages;
  if (opts.removeArtwork) {
    doc = await PDFDocument.create();
    pages = srcPages.map((p) => { const { width, height } = p.getSize(); return doc.addPage([width, height]); });
  }
  const size = Math.max(1, opts.sizeIn*PT), m = opts.marginIn*PT;
  const black = rgb(0, 0, 0);
  const DIE: Record<string, { c: [number,number,number]; dash?: number[] }> = {
    thru:   { c: [0.0, 0.65, 0.32] },
    kiss:   { c: [0.18, 0.36, 1.0] },
    crease: { c: [0.9, 0.28, 0.3] },
    perf:   { c: [1.0, 0.18, 0.63], dash: [4, 3] },
    fold:   { c: [0.1, 0.75, 0.75], dash: [7, 4] },
  };

  for (let i = 0; i < pages.length; i++) {
    if (!sel.has(i+1)) continue;
    const pg = pages[i]!, refPg = srcPages[i]!;
    const { width: w, height: h } = refPg.getSize();
    let bx = 0, by = 0, bw = w, bh = h;
    if (opts.refBox === 'trim') {
      try { const tb = refPg.getTrimBox(); bx = tb.x; by = tb.y; bw = tb.width; bh = tb.height; } catch { /* media */ }
    }
    // Mark centers sit `margin` inside (or outside) the reference box corners.
    const d = opts.placement === 'outside' ? -m : m;
    const x0 = bx + d, x1 = bx + bw - d, y0 = by + d, y1 = by + bh - d;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const drawMark = (x: number, y: number, cornerDir?: [number, number]) => {
      if (opts.shape === 'circle') pg.drawCircle({ x, y, size: size/2, color: black });
      else if (opts.shape === 'square') pg.drawRectangle({ x: x-size/2, y: y-size/2, width: size, height: size, color: black });
      else {
        const [dx, dy] = cornerDir ?? [1, -1];
        pg.drawLine({ start: { x, y }, end: { x: x + dx*size, y }, thickness: 1.1, color: black });
        pg.drawLine({ start: { x, y }, end: { x, y: y + dy*size }, thickness: 1.1, color: black });
      }
    };
    drawMark(x0, y1, [1, -1]); drawMark(x1, y1, [-1, -1]);
    drawMark(x0, y0, [1, 1]);  drawMark(x1, y0, [-1, 1]);
    if (opts.cornersAndEdges) {
      const cx = bx + bw/2, cy = by + bh/2;
      drawMark(cx, y1, [1, -1]); drawMark(cx, y0, [1, 1]);
      drawMark(x0, cy, [1, -1]); drawMark(x1, cy, [-1, -1]);
    }
    // Key mark: an extra target near one corner so the cutter can identify the
    // sheet orientation. 12 slots run clockwise from the top-left corner.
    if (opts.keySlot !== undefined && opts.keySlot >= 0) {
      const kd = Math.max(size, (opts.keyDistIn ?? 2)*PT);
      const slots: [number, number][] = [
        [x0, y1], [x0 + kd, y1], [x1 - kd, y1], [x1, y1],          // top edge
        [x1, y1 - kd], [x1, y0 + kd],                              // right edge
        [x1, y0], [x1 - kd, y0], [x0 + kd, y0], [x0, y0],          // bottom edge
        [x0, y0 + kd], [x0, y1 - kd],                              // left edge
      ];
      const [kx, ky] = slots[opts.keySlot % slots.length]!;
      drawMark(kx, ky);
      if (opts.shape !== 'corner') pg.drawCircle({ x: kx, y: ky, size: size*0.9, borderColor: black, borderWidth: 0.8 });
    }
    if (opts.addDielines) {
      let inset = 0;
      for (const t of opts.cutTypes) {
        const dl = DIE[t]; if (!dl) continue;
        pg.drawRectangle({
          x: bx + inset, y: by + inset, width: bw - 2*inset, height: bh - 2*inset,
          borderColor: rgb(dl.c[0], dl.c[1], dl.c[2]), borderWidth: 0.8,
          ...(dl.dash ? { borderDashArray: dl.dash } : {}),
        });
        inset += 2.2;
      }
    }
  }
  return doc.save();
}

// ── Page geometry helper ─────────────────────────────────────────────────────

export async function getPageSizes(bytes: Uint8Array): Promise<{ wPt: number; hPt: number }[]> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPages().map((p) => { const { width, height } = p.getSize(); return { wPt: width, hPt: height }; });
}

// ── Replicate (single-sheet step-and-repeat with auto sheet size) ───────────
// Fills a cols×rows grid with copies of one image/PDF page and SIZES THE SHEET
// to the grid — the sheet is derived from the chosen columns and rows, not the
// other way round. Any leftover cells (when extra art is added) are filled with
// additional images/PDF pages so a single press sheet is packed edge to edge.
// This is for FLAT single-sheet items only (cards, labels, stickers, coasters…)
// — never booklets, saddle/perfect-bound, or graphic-novel signatures.

// Wrap a raster image (JPEG/PNG, or anything the browser can decode) into a
// one-page PDF sized to the image, so it embeds like any other source page.
async function rasterImageToPng(bytes: Uint8Array, mime: string): Promise<{ png: Uint8Array; w: number; h: number }> {
  const blob = new Blob([new Uint8Array(bytes)], { type: mime || 'image/png' });
  const bmp = await createImageBitmap(blob);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvas: any = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(bmp.width, bmp.height)
    : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  const out: Blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob>((res) => canvas.toBlob((b: Blob) => res(b), 'image/png'));
  return { png: new Uint8Array(await out.arrayBuffer()), w: bmp.width, h: bmp.height };
}

export async function imageToPdf(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const isJpg = /jpe?g/i.test(mime) || (bytes[0] === 0xff && bytes[1] === 0xd8);
  const isPng = /png/i.test(mime) || (bytes[0] === 0x89 && bytes[1] === 0x50);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let emb: any;
  if (isJpg) emb = await doc.embedJpg(bytes);
  else if (isPng) emb = await doc.embedPng(bytes);
  else { const r = await rasterImageToPng(bytes, mime); emb = await doc.embedPng(r.png); }
  const pg = doc.addPage([emb.width, emb.height]);
  pg.drawImage(emb, { x: 0, y: 0, width: emb.width, height: emb.height });
  return doc.save();
}

/** The resolution an image file declares for itself: PNG pHYs (pixels per
 *  meter) or JPEG JFIF density (dpi / dpcm). Null when it says nothing. */
export function imageDpi(bytes: Uint8Array): number | null {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50, isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (isPng) {
    let p = 8;
    while (p + 8 <= bytes.length) {
      const len = dv.getUint32(p), type = String.fromCharCode(bytes[p + 4]!, bytes[p + 5]!, bytes[p + 6]!, bytes[p + 7]!);
      if (type === 'pHYs' && len >= 9) {
        const ppx = dv.getUint32(p + 8), unit = bytes[p + 16];
        return unit === 1 && ppx > 0 ? ppx * 0.0254 : null;
      }
      if (type === 'IDAT' || type === 'IEND') return null;
      p += 12 + len;
    }
    return null;
  }
  if (isJpg) {
    let p = 2;
    while (p + 4 <= bytes.length && bytes[p] === 0xff) {
      const marker = bytes[p + 1]!, len = dv.getUint16(p + 2);
      if (marker === 0xe0 && bytes[p + 4] === 0x4a && bytes[p + 5] === 0x46) {       // APP0 "JFIF"
        const units = bytes[p + 11], xd = dv.getUint16(p + 12);
        if (units === 1 && xd > 0) return xd;
        if (units === 2 && xd > 0) return xd * 2.54;
        return null;
      }
      if (marker === 0xda) return null;                                              // start of scan
      p += 2 + len;
    }
  }
  return null;
}

/** An image as a one-page PDF at its REAL size: the file's own resolution
 *  when it declares one, else `fallbackDpi` (300, a print export). The plain
 *  imageToPdf makes the page the pixel count in points (72 dpi), which is
 *  right for art that is fitted into a cell and wrong for a sheet that has
 *  to land on the bed 1:1. */
export async function imageToPdfAtSize(bytes: Uint8Array, mime: string, fallbackDpi = 300): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const isJpg = /jpe?g/i.test(mime) || (bytes[0] === 0xff && bytes[1] === 0xd8);
  const isPng = /png/i.test(mime) || (bytes[0] === 0x89 && bytes[1] === 0x50);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let emb: any;
  if (isJpg) emb = await doc.embedJpg(bytes);
  else if (isPng) emb = await doc.embedPng(bytes);
  else { const r = await rasterImageToPng(bytes, mime); emb = await doc.embedPng(r.png); }
  const dpi = imageDpi(bytes) ?? fallbackDpi;
  const w = (emb.width / dpi) * 72, h = (emb.height / dpi) * 72;
  const pg = doc.addPage([w, h]);
  pg.drawImage(emb, { x: 0, y: 0, width: w, height: h });
  return doc.save();
}

export interface ReplicateExtra {
  bytes: Uint8Array;      // an additional image-PDF / vector PDF to drop into a cell
  page?: number;          // 1-based page within that file (default 1)
  qty?: number;           // how many cells it should occupy (default 1)
}

export interface ReplicateOptions {
  sheetWIn: number;       // the SELECTED sheet — Replicate fills it, never grows past it
  sheetHIn: number;
  /** Pieces butt together and share one cut — see SheetSpec.buttCut in ./fit. */
  buttCut?: boolean;
  page?: number;          // primary page (1-based, default 1)
  cellWIn?: number;       // explicit cell size; when omitted the image's own size is used
  cellHIn?: number;
  marginIn: number;       // paper margin around the whole grid
  gutterXIn: number;      // gap between columns
  gutterYIn: number;      // gap between rows
  fit?: 'contain' | 'stretch' | 'cover';   // how each item fills its cell (default contain)
  autoOrient?: boolean;   // orient an explicit cell to the artwork (default on)
  autoRotate?: boolean;   // rotate the image 90° if that packs more onto the sheet (default on)
  extras?: ReplicateExtra[];
  // Cell size to fall back to when the art is too big to gang at its native
  // size (e.g. a Letter-size upload on a Letter sheet). Preset gang tools pass
  // their own card/label size, so Replicate fills the sheet instead of placing
  // nothing. Native size still wins whenever it actually fits.
  fallbackCellWIn?: number; fallbackCellHIn?: number;
  addMarks?: boolean; markLenIn?: number; markOffIn?: number; centerMarks?: boolean; markWeightPt?: number;
  // Bleed INCLUDED in the artwork (e.g. art prints sized 6.88×10.5 with 0.125"
  // bleed all round). Cut marks are inset by this so they sit at the TRIM, not
  // at the art's outer (bleed) edge.
  bleedIn?: number;
}

// How many copies safely fit the selected sheet, and the centered grid geometry.
export function replicateGrid(opts: {
  sheetWIn: number; sheetHIn: number; cellWIn: number; cellHIn: number;
  marginIn: number; gutterXIn: number; gutterYIn: number;
  /* Cut-mark geometry, and whether the pieces butt together. ONE definition,
     shared with ./fit — see markClearanceIn there for why the margin and the
     gutter are different numbers, and why butt-cut work has no gutter at all.
     markAllowIn is the older blunt form: one figure applied to both. */
  markOffIn?: number; markLenIn?: number; buttCut?: boolean;
  markAllowIn?: number;
}): { cols: number; rows: number; marginIn: number; gutterXIn: number; gutterYIn: number; fits: boolean } {
  const explicit = opts.markOffIn !== undefined || opts.markLenIn !== undefined;
  const clear = explicit
    ? markClearanceIn({
        sheetWIn: opts.sheetWIn, sheetHIn: opts.sheetHIn, addMarks: true,
        markOffIn: opts.markOffIn, markLenIn: opts.markLenIn, buttCut: opts.buttCut,
      })
    : { marginIn: Math.max(0, opts.markAllowIn ?? 0), gutterIn: Math.max(0, opts.markAllowIn ?? 0) };
  const marginIn = Math.max(opts.marginIn, clear.marginIn);
  const gutterXIn = Math.max(opts.gutterXIn, clear.gutterIn);
  const gutterYIn = Math.max(opts.gutterYIn, clear.gutterIn);
  const shW = opts.sheetWIn * PT, shH = opts.sheetHIn * PT, m = marginIn * PT;
  const gx = gutterXIn * PT, gy = gutterYIn * PT;
  const cellW = opts.cellWIn * PT, cellH = opts.cellHIn * PT;
  const usableW = shW - 2 * m, usableH = shH - 2 * m;
  const fits = cellW <= usableW + 1e-6 && cellH <= usableH + 1e-6;
  const cols = Math.max(1, Math.floor((usableW + gx) / (cellW + gx) + 1e-6));
  const rows = Math.max(1, Math.floor((usableH + gy) / (cellH + gy) + 1e-6));
  return { cols, rows, marginIn, gutterXIn, gutterYIn, fits };
}

export async function replicateFill(primary: Uint8Array, opts: ReplicateOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, degrees, pushGraphicsState, popGraphicsState, moveTo, lineTo, closePath, clip, endPath } = await import('pdf-lib');
  const fit = opts.fit ?? 'contain';

  const srcDoc = await PDFDocument.load(primary, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  if (!srcPages.length) throw new Error('Empty PDF');
  const pIdx = Math.min(srcPages.length, Math.max(1, Math.round(opts.page ?? 1))) - 1;
  const primaryPage = srcPages[pIdx]!;
  const pSize = primaryPage.getSize();

  // Cell = the image's OWN native size (default) — respect the art, don't squish
  // it into a preset card. An explicit cell size is honored only if passed.
  let cellWIn = opts.cellWIn || pSize.width / PT;
  let cellHIn = opts.cellHIn || pSize.height / PT;
  if (opts.autoOrient !== false && opts.cellWIn && opts.cellHIn) {
    [cellWIn, cellHIn] = orientCell(cellWIn, cellHIn, pSize.width > pSize.height);
  }

  // Fill the SELECTED sheet with as many copies as SAFELY fit — reserving room
  // for the margins AND the cut marks (the grid grows the gutters/margin to at
  // least the mark reach), so the count reflects real production spacing.
  const gridOf = (w: number, h: number) => replicateGrid({
    sheetWIn: opts.sheetWIn, sheetHIn: opts.sheetHIn, cellWIn: w, cellHIn: h,
    marginIn: opts.marginIn, gutterXIn: opts.gutterXIn, gutterYIn: opts.gutterYIn,
    ...(opts.addMarks
      ? { markOffIn: opts.markOffIn ?? 0.125, markLenIn: opts.markLenIn ?? 0.43, buttCut: opts.buttCut }
      : {}),
  });
  let upright = gridOf(cellWIn, cellHIn);
  let turned = gridOf(cellHIn, cellWIn);
  // The art doesn't fit the sheet at its native size in EITHER orientation, so
  // ganging it as-is would place nothing. If the tool supplied its own cell size
  // (a label/card preset), gang at that instead and let the fit scale the art in.
  if (!upright.fits && !turned.fits && opts.fallbackCellWIn && opts.fallbackCellHIn) {
    cellWIn = opts.fallbackCellWIn; cellHIn = opts.fallbackCellHIn;
    upright = gridOf(cellWIn, cellHIn);
    turned = gridOf(cellHIn, cellWIn);
  }
  // If rotating the image 90° packs more copies onto the sheet, do it.
  const rotate = opts.autoRotate !== false && turned.cols * turned.rows > upright.cols * upright.rows;
  const grid = rotate ? turned : upright;
  if (rotate) { const t = cellWIn; cellWIn = cellHIn; cellHIn = t; }
  const { cols, rows } = grid;
  const N = cols * rows;
  const shW = opts.sheetWIn * PT, shH = opts.sheetHIn * PT;
  const m = grid.marginIn * PT, gx = grid.gutterXIn * PT, gy = grid.gutterYIn * PT;
  const cellW = cellWIn * PT, cellH = cellHIn * PT;
  // Center the packed block on the sheet (gaps are never less than the margin).
  const blockW = cols * cellW + (cols - 1) * gx, blockH = rows * cellH + (rows - 1) * gy;
  const leftGap = (shW - blockW) / 2, topGap = (shH - blockH) / 2;

  const outDoc = await PDFDocument.create();
  const pg = outDoc.addPage([shW, shH]);
  const [primEmb] = await outDoc.embedPages([primaryPage]);

  // Fill order: extras first (each taking `qty` cells), then the primary fills
  // every remaining cell.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type CellArt = { emb: any; w: number; h: number };
  const order: CellArt[] = [];
  for (const ex of opts.extras ?? []) {
    if (order.length >= N) break;
    try {
      const exDoc = await PDFDocument.load(ex.bytes.slice(), { ignoreEncryption: true });
      const exPages = exDoc.getPages();
      if (!exPages.length) continue;
      const exi = Math.min(exPages.length, Math.max(1, Math.round(ex.page ?? 1))) - 1;
      const exPage = exPages[exi]!;
      const [exEmb] = await outDoc.embedPages([exPage]);
      const es = exPage.getSize();
      const qty = Math.max(1, Math.round(ex.qty ?? 1));
      for (let q = 0; q < qty && order.length < N; q++) order.push({ emb: exEmb, w: es.width, h: es.height });
    } catch { /* skip an unreadable extra */ }
  }
  while (order.length < N) order.push({ emb: primEmb, w: pSize.width, h: pSize.height });

  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  const off = (opts.markOffIn ?? 0.125) * PT;
  /* Clip the mark to the space it has. The grid reserved room for the offset
     plus a short mark, not for the full length, so drawing the full length
     would run marks across the neighboring card. Half a gutter each is right:
     the two marks meet in the middle and read as one cut line. */
  const room = [m - off,
    ...(cols > 1 ? [gx / 2 - off] : []),
    ...(rows > 1 ? [gy / 2 - off] : [])].filter((v) => Number.isFinite(v));
  const len = Math.max(0.06 * PT, Math.min((opts.markLenIn ?? 0.43) * PT, ...room));

  // Draw row-major, top row first (top-down reading order on the sheet).
  for (let i = 0; i < N; i++) {
    const art = order[i]!;
    const col = i % cols, row = Math.floor(i / cols);
    const cellX = leftGap + col * (cellW + gx);
    const cellY = shH - topGap - cellH - row * (cellH + gy);   // PDF bottom-up

    /* Rotate the ARTWORK only when that makes it fill this cell better — which
       is NOT the same question as whether the CELL was turned to pack more per
       sheet, and conflating the two is what put landscape cards on their side.

       Tiling at native size, cell and art are the same shape, so a turned cell
       needs a turned item and this agrees. But when the art is too big to tile
       and falls back to the tool's own cell, the cell may be turned for packing
       while the art already matches its new orientation — turning it as well
       stands it on end and shrinks it to a sliver inside the cell. A landscape
       3 x 5" index card came out reading vertically for exactly this reason. */
    const containScale = (w: number, h: number) => Math.min(cellW / w, cellH / h);
    const turnItem = opts.autoRotate === false
      ? rotate                                        // caller pinned the orientation
      : containScale(art.h, art.w) > containScale(art.w, art.h) * 1.0001;
    // Footprint after the optional 90° rotation (art.w/h are the native dims).
    const fw = turnItem ? art.h : art.w, fh = turnItem ? art.w : art.h;
    let dw = cellW, dh = cellH, dx = cellX, dy = cellY;
    if (fit !== 'stretch') {
      const sc = fit === 'cover' ? Math.max(cellW / fw, cellH / fh) : Math.min(cellW / fw, cellH / fh);
      dw = fw * sc; dh = fh * sc;
      dx = cellX + (cellW - dw) / 2; dy = cellY + (cellH - dh) / 2;
    }
    const needClip = fit === 'cover' && (dw > cellW + 0.5 || dh > cellH + 0.5);
    if (needClip) pg.pushOperators(pushGraphicsState(),
      moveTo(cellX, cellY), lineTo(cellX + cellW, cellY),
      lineTo(cellX + cellW, cellY + cellH), lineTo(cellX, cellY + cellH),
      closePath(), clip(), endPath());
    if (turnItem) {
      // 90° CCW: the native page draws with width=dh, height=dw, anchored so the
      // rotated footprint lands exactly in [dx,dx+dw]×[dy,dy+dh].
      pg.drawPage(art.emb, { x: dx + dw, y: dy, width: dh, height: dw, rotate: degrees(90) });
    } else {
      pg.drawPage(art.emb, { x: dx, y: dy, width: dw, height: dh });
    }
    if (needClip) pg.pushOperators(popGraphicsState());
    if (opts.addMarks) {
      // Marks sit at the TRIM: inset by the bleed the artwork carries. The
      // reach clamp grows by the same amount (the mark may cross its own bleed
      // strip, which is cut away — never a neighbor's art).
      const bl = (opts.bleedIn ?? 0) * PT;
      const reach = {
        l: (col === 0 ? leftGap : gx / 2) + bl,
        r: (col === cols - 1 ? leftGap : gx / 2) + bl,
        t: (row === 0 ? topGap : gy / 2) + bl,
        b: (row === rows - 1 ? topGap : gy / 2) + bl,
      };
      drawCropMarks(pg, rgb, cellX + bl, cellY + bl, cellW - 2 * bl, cellH - 2 * bl, off, len, { ...markStyle, reach });
    }
  }

  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Gang sheet (per-job quantities, shelf packing) ──────────────────────────
// Packs jobs — (source, page, quantity) triples — onto press sheets using
// first-fit-decreasing shelf packing. Jobs that cannot fit even on an empty
// sheet are skipped (the UI warns per job); if nothing fits at all we throw.

export interface GangJob {
  srcIdx: number;          // 0 = the working document, 1+ = extra files
  page: number;            // 1-based page within that source
  qty: number;
  padPt?: number;          // keep-away padding around the item
  allowRotate?: boolean;
}

export interface GangJobsOptions {
  sheetWIn: number; sheetHIn: number;
  marginTopIn: number; marginLeftIn: number; marginRightIn: number; marginBottomIn: number;
  gutterIn: number;        // between jobs
  addMarks: boolean; markLenIn: number; markOffIn: number;
  centerMarks?: boolean; markWeightPt?: number;
}

const GANG_MAX_ITEMS = 3000;

export async function imposeGangJobs(sources: Uint8Array[], jobs: GangJob[], opts: GangJobsOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const outDoc = await PDFDocument.create();
  const srcDocs = await Promise.all(sources.map((b) => PDFDocument.load(b, { ignoreEncryption: true })));
  // Embed each referenced page once, reuse the XObject for every copy.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const embedCache = new Map<string, { emb: any; w: number; h: number }>();
  async function embedOf(srcIdx: number, page: number) {
    const key = `${srcIdx}:${page}`;
    let e = embedCache.get(key);
    if (!e) {
      const src = srcDocs[srcIdx];
      if (!src || page < 1 || page > src.getPageCount()) return null;
      const pg = src.getPage(page - 1);
      const [emb] = await outDoc.embedPages([pg]);
      const { width, height } = pg.getSize();
      e = { emb, w: width, h: height };
      embedCache.set(key, e);
    }
    return e;
  }

  const shW = opts.sheetWIn * PT, shH = opts.sheetHIn * PT;
  const mT = opts.marginTopIn * PT, mL = opts.marginLeftIn * PT, mR = opts.marginRightIn * PT, mB = opts.marginBottomIn * PT;
  const gap = opts.gutterIn * PT;
  const usableW = shW - mL - mR, usableH = shH - mT - mB;
  if (usableW <= 4 || usableH <= 4) throw new Error('The sheet is too small to fit all these jobs.');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Item { emb: any; w: number; h: number; pad: number; rotOk: boolean; }
  const items: Item[] = [];
  let total = 0;
  for (const j of jobs) {
    const e = await embedOf(j.srcIdx, j.page);
    if (!e) continue;
    const qty = Math.max(1, Math.round(j.qty || 1));
    total += qty;
    if (total > GANG_MAX_ITEMS) throw new Error(`Too many copies to gang at once (limit ${GANG_MAX_ITEMS}). Reduce quantities.`);
    for (let q = 0; q < qty; q++) items.push({ emb: e.emb, w: e.w, h: e.h, pad: j.padPt ?? 0, rotOk: !!j.allowRotate });
  }
  // Drop items that can't fit an empty sheet in any allowed orientation.
  const fits = (it: Item) => {
    const bw = it.w + 2 * it.pad, bh = it.h + 2 * it.pad;
    return (bw <= usableW && bh <= usableH) || (it.rotOk && bh <= usableW && bw <= usableH);
  };
  const packable = items.filter(fits);
  if (!packable.length) throw new Error('The sheet is too small to fit all these jobs.');

  packable.sort((a, b) => (b.h + 2 * b.pad) - (a.h + 2 * a.pad));
  interface Placed { emb: Item['emb']; x: number; yTop: number; w: number; h: number; rot: boolean; pad: number; }
  const sheets: Placed[][] = [];
  let cur: Placed[] = [], shelfY = 0, shelfH = 0, cursorX = 0;
  const newSheet = () => { if (cur.length) sheets.push(cur); cur = []; shelfY = 0; shelfH = 0; cursorX = 0; };
  for (const it of packable) {
    // Prefer the orientation whose height is smaller (flatter shelves).
    const orients: { w: number; h: number; rot: boolean }[] = [{ w: it.w + 2 * it.pad, h: it.h + 2 * it.pad, rot: false }];
    if (it.rotOk) orients.push({ w: it.h + 2 * it.pad, h: it.w + 2 * it.pad, rot: true });
    orients.sort((a, b) => a.h - b.h);
    let placed = false;
    for (let attempt = 0; attempt < 2 && !placed; attempt++) {
      for (const o of orients) {
        if (o.w > usableW || o.h > usableH) continue;
        if (cursorX + o.w > usableW + 1e-6) continue;              // no room on this shelf
        if (shelfY + Math.max(shelfH, o.h) > usableH + 1e-6) continue;
        cur.push({ emb: it.emb, x: cursorX, yTop: shelfY, w: o.w, h: o.h, rot: o.rot, pad: it.pad });
        cursorX += o.w + gap;
        shelfH = Math.max(shelfH, o.h);
        placed = true; break;
      }
      if (!placed) {
        // Close the shelf; if a fresh shelf doesn't help, start a new sheet.
        if (shelfH > 0 && shelfY + shelfH + gap < usableH) { shelfY += shelfH + gap; shelfH = 0; cursorX = 0; }
        else newSheet();
      }
    }
  }
  if (cur.length) sheets.push(cur);

  const markStyle: MarkStyle = { center: !!opts.centerMarks, weight: opts.markWeightPt };
  for (const sheet of sheets) {
    const pg = outDoc.addPage([shW, shH]);
    for (const p of sheet) {
      const x = mL + p.x + p.pad, yTop = mT + p.yTop + p.pad;
      const w = p.w - 2 * p.pad, h = p.h - 2 * p.pad;
      const y = shH - yTop - h;
      if (p.rot) pg.drawPage(p.emb, { x: x + w, y, width: h, height: w, rotate: (await import('pdf-lib')).degrees(90) });
      else pg.drawPage(p.emb, { x, y, width: w, height: h });
      if (opts.addMarks) drawCropMarks(pg, rgb, x, y, w, h, opts.markOffIn * PT, opts.markLenIn * PT, markStyle);
    }
  }
  await carryColorContext(srcDocs[0], outDoc);
  return outDoc.save();
}

// ── Fold-and-cut zine ────────────────────────────────────────────────────────
// One-sheet zines: Half (1/2 · 2 panels), Quarter (1/4 · 4 panels) and the
// classic Mini (1/8 · 8 panels, single-sided, cut a center slit and fold).
// Pages nest from both ends so one folded stack reads in order.

export type ZineFormat = 'half' | 'quarter' | 'mini';
export interface ZineCell { page: number; rot: boolean; }   // page 0 = blank

export function zinePanels(format: ZineFormat): { cols: number; rows: number; perSheet: number } {
  return format === 'mini' ? { cols: 4, rows: 2, perSheet: 8 }
    : format === 'quarter' ? { cols: 2, rows: 2, perSheet: 4 }
    : { cols: 2, rows: 1, perSheet: 2 };
}

// Layout for sheet `s` (0-based) of a document padded to `M` pages.
// Rows are top-to-bottom, columns left-to-right; `rot` = printed upside-down.
export function zineSheetLayout(format: ZineFormat, M: number, s: number, flipBackCover = false): ZineCell[][] {
  const at = (n: number): number => (n >= 1 && n <= M ? n : 0);
  if (format === 'mini') {
    const a = 4 * s;                       // pages a+1..a+4 from the front
    const top = [at(M - a - 3), at(a + 4), at(a + 3), at(a + 2)].map((p) => ({ page: p, rot: true }));
    const bottom = [at(M - a - 2), at(M - a - 1), at(M - a), at(a + 1)].map((p) => ({ page: p, rot: false }));
    if (flipBackCover && s === 0) top[0] = { ...top[0]!, rot: false };
    return [top, bottom];
  }
  if (format === 'quarter') {
    const a = 2 * s;
    return [
      [{ page: at(M - a - 1), rot: true }, { page: at(a + 2), rot: true }],
      [{ page: at(M - a), rot: false }, { page: at(a + 1), rot: false }],
    ];
  }
  // half: alternating booklet flats — sheet 2k = Side A, 2k+1 = Side B.
  const k = Math.floor(s / 2), back = s % 2 === 1;
  const L = back ? 2 * k + 2 : M - 2 * k, R = back ? M - 2 * k - 1 : 2 * k + 1;
  return [[{ page: at(L), rot: false }, { page: at(R), rot: false }]];
}

export interface FoldZineOptions {
  format: ZineFormat;
  sheetWIn: number; sheetHIn: number;
  flipBackCover?: boolean;
  signatureSheets?: number;    // 0 = one nested booklet; N = stacked signatures
  guides?: { margin?: boolean; center?: boolean; fold?: boolean };
  guideWeights?: { margin?: number; center?: number; fold?: number };   // pt
}

export async function imposeFoldZine(bytes: Uint8Array, opts: FoldZineOptions): Promise<Uint8Array> {
  const { PDFDocument, rgb, degrees } = await import('pdf-lib');
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const srcPages = srcDoc.getPages();
  const N = srcPages.length;
  const { cols, rows, perSheet } = zinePanels(opts.format);
  const sigPages = opts.signatureSheets && opts.signatureSheets > 0 ? opts.signatureSheets * perSheet : Math.ceil(Math.max(1, N) / perSheet) * perSheet;
  const outDoc = await PDFDocument.create();
  const embeds = await outDoc.embedPages(srcPages);
  const shW = opts.sheetWIn * PT, shH = opts.sheetHIn * PT;
  const cellW = shW / cols, cellH = shH / rows;
  const orange = rgb(0.96, 0.62, 0.09), violet = rgb(0.48, 0.42, 0.95);

  for (let start = 1; start <= Math.max(1, N); start += sigPages) {
    const M = sigPages;
    const numSheets = Math.ceil(M / perSheet);
    for (let s = 0; s < numSheets; s++) {
      const grid = zineSheetLayout(opts.format, M, s, opts.flipBackCover);
      const pg = outDoc.addPage([shW, shH]);
      grid.forEach((row, r) => row.forEach((cell, c) => {
        const gp = cell.page ? start - 1 + cell.page : 0;
        if (!gp || gp > N) return;
        const emb = embeds[gp - 1]!;
        const { width: pw, height: ph } = srcPages[gp - 1]!.getSize();
        const sc = Math.min(cellW / pw, cellH / ph);
        const dw = pw * sc, dh = ph * sc;
        const cx = c * cellW + (cellW - dw) / 2;
        const cy = shH - (r + 1) * cellH + (cellH - dh) / 2;
        if (cell.rot) pg.drawPage(emb, { x: cx + dw, y: cy + dh, width: dw, height: dh, rotate: degrees(180) });
        else pg.drawPage(emb, { x: cx, y: cy, width: dw, height: dh });
      }));
      // Guides
      const gw = opts.guideWeights ?? {};
      if (opts.guides?.fold) {
        for (let c = 1; c < cols; c++) pg.drawLine({ start: { x: c * cellW, y: 0 }, end: { x: c * cellW, y: shH }, thickness: gw.fold ?? 0.75, color: violet, dashArray: [5, 4] });
        for (let r = 1; r < rows; r++) pg.drawLine({ start: { x: 0, y: r * cellH }, end: { x: shW, y: r * cellH }, thickness: gw.fold ?? 0.75, color: violet, dashArray: [5, 4] });
      }
      if (opts.guides?.center && opts.format === 'mini') {
        // The cut slit: center horizontal, spanning the middle two column pairs.
        pg.drawLine({ start: { x: cellW, y: shH / 2 }, end: { x: shW - cellW, y: shH / 2 }, thickness: gw.center ?? 1.1, color: orange });
      }
      if (opts.guides?.margin) {
        const m = 9;
        pg.drawRectangle({ x: m, y: m, width: shW - 2 * m, height: shH - 2 * m, borderColor: orange, borderWidth: gw.margin ?? 0.5, borderDashArray: [2, 3] });
      }
    }
  }
  await carryColorContext(srcDoc, outDoc);
  return outDoc.save();
}

// ── Job info → PDF document properties ──────────────────────────────────────

export interface PdfJobInfo {
  jobName?: string; jobNumber?: string; client?: string; salesperson?: string;
  date?: string; createdBy?: string; description?: string; tags?: string;
}

export async function setPdfJobInfo(bytes: Uint8Array, info: PdfJobInfo): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const subject = [info.jobNumber && `Job ${info.jobNumber}`, info.client && `Client: ${info.client}`,
    info.salesperson && `Sales: ${info.salesperson}`, info.description]
    .filter(Boolean).join(' — ');
  if (info.jobName) doc.setTitle(info.jobName);
  if (subject) doc.setSubject(subject);
  if (info.createdBy) doc.setAuthor(info.createdBy);
  if (info.tags) doc.setKeywords(info.tags.split(',').map((t) => t.trim()).filter(Boolean));
  doc.setCreator('ImpositionPDF');
  doc.setProducer('ImpositionPDF Editor');
  if (info.date) { const d = new Date(info.date); if (!Number.isNaN(d.getTime())) doc.setCreationDate(d); }
  doc.setModificationDate(new Date());
  return doc.save();
}

// ── Download helper ─────────────────────────────────────────────────────────

export function downloadFile(bytes: Uint8Array, filename: string, mime = 'application/octet-stream') {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
/* Every PDF leaving the app goes through the finisher first: a thumbnail so the
   job previews in the spooler, a classic cross-reference table, a file
   identifier and real Info metadata. See pdf-finish.ts for what was measured
   against a reference Adobe file and why each part is there. */
/* Every PDF this app hands out goes through the finisher on its way to the
 * download. `finish` lets a caller override the thumbnail settings — PDF Repair
 * exposes them to the operator, and without this that choice would be silently
 * re-rendered back to the defaults here, since this pass runs last. */
export async function downloadPdf(
  bytes: Uint8Array, filename: string,
  finish?: Partial<import('./pdf-finish').FinishOptions>,
) {
  let out = bytes;
  try {
    const { finalizePdfForExport } = await import('./pdf-finish');
    out = await finalizePdfForExport(bytes, { creator: 'ImpositionPDF', ...finish });
  } catch { /* hand over the unfinished file rather than nothing */ }
  downloadFile(out, filename, 'application/pdf');
}

export function downloadMultiple(files: Uint8Array[], baseName: string) {
  files.forEach((bytes,i) => downloadPdf(bytes,`${baseName}-part${i+1}.pdf`));
}
