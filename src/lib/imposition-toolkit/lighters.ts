/* Divinity Lighter Case — art and/or text on the face of a brushed-metal
 * lighter case, printed FACE-UP on the UV flatbed. Geometry lives in
 * fit/divinity-lighters.ts.
 *
 * The page is the jig (or the bed, with the jig offset on it) 1:1, as the box
 * and the pens are. Every face in the grid gets the same art, cover-fitted
 * (or contained) into the face minus its safe inset and CLIPPED to the
 * rounded corners, and the text in the chosen color over it; an optional
 * fill color floods the face under both. Nothing is drawn outside a face.
 *
 * W1 follows rule 8 in the PDF: a REAL plate drawn as Separation "W1" — the
 * text as the same glyphs in W1 under the colored glyphs, a raster image as
 * its own alpha plane (or its clipped box when it has no alpha), the fill as
 * the same rounded shape. The flatbed file is ONE TIFF (owner: "varnish layer
 * will be uniform and go on top so I think we only need one file. Regular
 * white on bottom"): the page rendered with a transparent background so the
 * alpha is the ink coverage, then R,G,B,A,W1,V1 per rules 1–6 and 10 — W1
 * choked under everything, V1 unchoked over everything (or the whole face
 * when `varnishFace` is on). No mirror: the case is printed as it is seen. */

import { lighterFaces, lighterProblems, LIGHTER_DEFAULTS, type LighterSpec, type LighterFace } from './fit/divinity-lighters.ts';
import { ensureSeparation, addContentStream, type SepCache } from './impose.ts';
import { pensPlanesFromRgba } from './pens.ts';

export type LighterFont = 'Helvetica' | 'Helvetica-Bold' | 'Times-Roman' | 'Times-Bold' | 'Courier-Bold';

export interface LighterArt { bytes: Uint8Array; name?: string; }

export interface DivinityLightersOptions {
  spec?: Partial<LighterSpec>;
  /** The art: PNG, JPEG or a one-page PDF, the same on every face. */
  image?: LighterArt | null;
  /** How the art meets the face (default cover: fills it, clipped; contain: whole art inside it). */
  fit?: 'cover' | 'contain';
  /** Text; several lines stack on the face. With `perFace`, one line per face in A1, A2, … order. */
  text?: string;
  perFace?: boolean;
  font?: LighterFont;
  /** Text color, hex "#rrggbb". */
  color?: string;
  /** Font size in pt; 0/undefined = fit the face width. */
  sizePt?: number;
  /** Where the text block sits on the face. */
  textPos?: 'top' | 'middle' | 'bottom';
  /** Text turned 90° to read up the long side. */
  textVertical?: boolean;
  /** Optional fill of the whole face (inside the inset) in hex; null = the metal shows. */
  fillColor?: string | null;
  /** W1 under-base in the PDF under every mark (default ON). The TIFF always builds its plates from coverage. */
  whiteUnder?: boolean;
  /** Outline every face and its inset with its label — for honing the figures against the metal. */
  testGrid?: boolean;
  /** Put the jig on a larger bed: page = bed, jig at (jigX, jigY) from the top-left. */
  bed?: { wMm: number; hMm: number; jigXMm: number; jigYMm: number } | null;
  /** Internal: draw only the faces as solid shapes (the varnish-face mask). */
  facesOnly?: boolean;
}

const MM = 72 / 25.4;
const F = (v: number) => v.toFixed(3);
const K = 0.5523;   // bezier circle constant

export function hexToRgb01(hex: string | undefined | null): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Rounded-rectangle path ops (no paint) in page pt, (x, y) the lower-left. */
export function roundedRectOps(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (r <= 0) return `${F(x)} ${F(y)} ${F(w)} ${F(h)} re`;
  const k = K * r;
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
  ].join(' ');
}

/** The lines each face gets: all lines on every face, or one line per face repeating. */
export function faceLines(text: string | undefined, perFace: boolean | undefined, count: number): string[][] {
  const lines = (text ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter((l) => l.length);
  if (!lines.length) return Array.from({ length: count }, () => []);
  if (!perFace) return Array.from({ length: count }, () => lines);
  return Array.from({ length: count }, (_, i) => [lines[i % lines.length]!]);
}

/** Decode a PNG to its alpha plane for the W1 image plate (browser only). */
async function alphaPlane(bytes: Uint8Array, mime: string): Promise<{ w: number; h: number; a: Uint8Array; any: boolean } | null> {
  try {
    if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const a = new Uint8Array(bmp.width * bmp.height);
    let any = false;
    for (let i = 0, p = 3; i < a.length; i++, p += 4) { a[i] = d[p]!; if (d[p]! < 255) any = true; }
    return { w: bmp.width, h: bmp.height, a, any };
  } catch { return null; }
}

export interface LightersResult { bytes: Uint8Array; faces: number; printed: number; problems: string[]; }

export async function imposeDivinityLighters(opts: DivinityLightersOptions): Promise<LightersResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const PL: any = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFRawStream, PDFDict, StandardFonts, rgb } = PL;
  const spec: LighterSpec = { ...LIGHTER_DEFAULTS, ...(opts.spec ?? {}) };
  const problems = lighterProblems(spec);
  const faces = lighterFaces(spec);
  const bed = opts.bed ?? null;
  const pageW = (bed ? bed.wMm : spec.jigWMm) * MM, pageH = (bed ? bed.hMm : spec.jigLMm) * MM;
  const ox = (bed ? bed.jigXMm : 0) * MM, oyTop = (bed ? bed.jigYMm : 0) * MM;
  const px = (xMm: number) => ox + xMm * MM;
  const py = (yMm: number) => pageH - oyTop - yMm * MM;

  const doc = await PDFDocument.create();
  const page = doc.addPage([pageW, pageH]);
  const ctx = doc.context;
  const fontName: LighterFont = opts.font ?? 'Helvetica-Bold';
  const std = {
    'Helvetica': StandardFonts.Helvetica, 'Helvetica-Bold': StandardFonts.HelveticaBold,
    'Times-Roman': StandardFonts.TimesRoman, 'Times-Bold': StandardFonts.TimesRomanBold, 'Courier-Bold': StandardFonts.CourierBold,
  }[fontName] ?? StandardFonts.HelveticaBold;
  const font = await doc.embedFont(std);
  const fontKey = page.node.newFontDictionary(font.name, font.ref).toString().slice(1);
  const color = hexToRgb01(opts.color) ?? [1, 1, 1];
  const fill = opts.facesOnly ? [0, 0, 0] as [number, number, number] : hexToRgb01(opts.fillColor);
  const whiteUnder = opts.whiteUnder !== false && !opts.facesOnly;
  const sep: SepCache = new Map();
  const w1 = whiteUnder ? ensureSeparation(PL, doc, page, 'W1', { r: 1, g: 1, b: 1 }, sep) : null;

  // Art, embedded once.
  let art: { name: string; w: number; h: number; form: boolean } | null = null;
  let artAlpha: { name: string } | null = null;
  if (opts.image?.bytes?.length && !opts.facesOnly) {
    const b = opts.image.bytes;
    const isPng = b[0] === 0x89 && b[1] === 0x50, isJpg = b[0] === 0xff && b[1] === 0xd8;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let emb: any = null;
    if (isPng) emb = await doc.embedPng(b);
    else if (isJpg) emb = await doc.embedJpg(b);
    else { try { [emb] = await doc.embedPdf(b, [0]); } catch { emb = null; } }
    if (emb) {
      page.node.normalize();
      const res = page.node.Resources();
      let xo = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (!xo) { xo = ctx.obj({}); res.set(PDFName.of('XObject'), xo); }
      xo.set(PDFName.of('Art'), emb.ref);
      art = { name: 'Art', w: emb.width, h: emb.height, form: !(isPng || isJpg) };
      if (w1 && isPng) {
        const ap = await alphaPlane(b, 'image/png');
        if (ap && ap.any) {
          // ColorSpace is the Separation ARRAY by ref — never the resource name (pdf.js rejects it on an XObject).
          const dict: Record<string, unknown> = { Type: 'XObject', Subtype: 'Image', Width: ap.w, Height: ap.h, BitsPerComponent: 8, ColorSpace: sep.get('W1') };
          xo.set(PDFName.of('ArtW1'), ctx.register(PDFRawStream.of(ctx.obj(dict), ap.a)));
          artAlpha = { name: 'ArtW1' };
        }
      }
    } else problems.push('The art could not be read (PNG, JPEG or a one-page PDF).');
  }

  const linesPer = opts.facesOnly ? faces.map(() => []) : faceLines(opts.text, opts.perFace, faces.length);
  const fitMode = opts.fit ?? 'cover';
  const textPos = opts.textPos ?? 'bottom';
  const vertical = !!opts.textVertical;
  const padMm = 2.5;
  const inset = Math.max(0, spec.insetMm);

  let under = '', over = '', printed = 0;

  const faceClip = (f: LighterFace) => {
    const x = px(f.x + inset), y = py(f.y + f.h - inset);
    return roundedRectOps(x, y, (f.w - 2 * inset) * MM, (f.h - 2 * inset) * MM, Math.max(0, f.r - inset) * MM);
  };

  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]!;
    const lines = linesPer[i] ?? [];
    const hasArt = !!art, hasText = lines.length > 0, hasFill = !!fill;
    if (!hasArt && !hasText && !hasFill) continue;
    printed++;
    const clip = `${faceClip(f)} W n`;
    const iw = f.w - 2 * inset, ih = f.h - 2 * inset;   // the printable face in mm
    const ix = f.x + inset, iy = f.y + inset;

    if (hasFill) {
      over += `q ${F(fill![0])} ${F(fill![1])} ${F(fill![2])} rg ${faceClip(f)} f Q\n`;
      if (w1) under += `q /${w1} cs 1 scn ${faceClip(f)} f Q\n`;
    }
    if (hasArt) {
      const s = fitMode === 'cover' ? Math.max(iw / art!.w, ih / art!.h) : Math.min(iw / art!.w, ih / art!.h);
      const dw = art!.w * s, dh = art!.h * s;                 // drawn size in mm
      const x0 = ix + (iw - dw) / 2, y0 = iy + (ih - dh) / 2; // top-left in jig mm
      const bx = px(x0), by = py(y0 + dh), wPt = dw * MM, hPt = dh * MM;
      // An IMAGE is a unit square (matrix = its size); a PDF page is a FORM at
      // its own point size (matrix = the scale onto the box).
      const unit = `${F(wPt)} 0 0 ${F(hPt)} ${F(bx)} ${F(by)} cm`;
      const cm = art!.form ? `${F(wPt / art!.w)} 0 0 ${F(hPt / art!.h)} ${F(bx)} ${F(by)} cm` : unit;
      over += `q ${clip} ${cm} /${art!.name} Do Q\n`;
      if (w1 && !hasFill) {
        if (artAlpha) under += `q ${clip} ${unit} /${artAlpha.name} Do Q\n`;
        else under += `q ${clip} /${w1} cs 1 scn ${unit} 0 0 1 1 re f Q\n`;
      }
    }
    if (hasText) {
      // Text frame: along = the reading direction, across = the line stack.
      const alongMm = (vertical ? ih : iw) - 2 * padMm;
      const acrossMm = (vertical ? iw : ih) - 2 * padMm;
      const widest = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, 1))) / MM; // mm per pt
      const sizeByW = widest > 0 ? alongMm / widest : 72;
      const sizeByH = (acrossMm * MM) / (lines.length * 1.2);                           // the stack must fit across
      const size = opts.sizePt && opts.sizePt > 0 ? Math.min(opts.sizePt, sizeByW, sizeByH) : Math.min(sizeByW, sizeByH, (12 / 0.72) * MM);
      const lineMm = (size * 1.2) / MM, capMm = (size * 0.72) / MM;
      const blockMm = lines.length * lineMm - (lineMm - capMm);   // first cap top to last baseline
      // Offset of the block's start (first cap top) from the frame's near edge, across.
      const slack = Math.max(0, acrossMm - blockMm);
      const start = textPos === 'top' ? 0 : textPos === 'middle' ? slack / 2 : slack;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li]!;
        const wMm = (font.widthOfTextAtSize(line, size)) / MM;
        const alongOff = (alongMm - wMm) / 2;                   // centered along
        const baseAcross = start + capMm + li * lineMm;          // baseline from the near edge, across
        let tm: string;
        if (!vertical) {
          // Reading left→right, stack top→bottom: near edge = top.
          const bx = px(ix + padMm + alongOff), by = py(iy + padMm + baseAcross);
          tm = `1 0 0 1 ${F(bx)} ${F(by)} Tm`;
        } else {
          // Reading bottom→top up the long side (90° CCW), stack right→left: near edge = right.
          const bx = px(ix + iw - padMm - baseAcross), by = py(iy + ih - padMm - alongOff);
          tm = `0 1 -1 0 ${F(bx)} ${F(by)} Tm`;
        }
        const hex = font.encodeText(line).toString().replace(/[<>]/g, '');
        const body = `BT /${fontKey} ${F(size)} Tf ${tm} <${hex}> Tj ET`;
        if (w1 && !hasFill) under += `q ${clip} /${w1} cs 1 scn ${body} Q\n`;
        over += `q ${clip} ${F(color[0])} ${F(color[1])} ${F(color[2])} rg ${body} Q\n`;
      }
    }
  }

  if (opts.testGrid && !opts.facesOnly) {
    const g = rgb(0.2, 0.2, 0.2);
    const lab = await doc.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({ x: px(0), y: py(spec.jigLMm), width: spec.jigWMm * MM, height: spec.jigLMm * MM, borderColor: g, borderWidth: 0.5 });
    let grid = '';
    for (const f of faces) {
      grid += `q 0.2 0.2 0.2 RG 0.5 w ${roundedRectOps(px(f.x), py(f.y + f.h), f.w * MM, f.h * MM, f.r * MM)} S Q\n`;
      if (inset > 0) grid += `q 0.2 0.2 0.2 RG 0.25 w [2 2] 0 d ${faceClip(f)} S Q\n`;
      page.drawText(f.id, { x: px(f.x) + 2, y: py(f.y) - 8, size: 6, font: lab, color: g });
    }
    addContentStream(PL, ctx, page, `\n${grid}`, false);
    page.drawText(`Divinity Lighter Case test grid — face ${spec.faceWMm} × ${spec.faceHMm} r${spec.radiusMm}, inset ${spec.insetMm}; ${spec.cols} × ${spec.rows} at ${spec.pitchXMm} / ${spec.pitchYMm} from ${spec.originXMm}, ${spec.originYMm} on ${spec.jigWMm} × ${spec.jigLMm} mm`,
      { x: px(2), y: py(spec.jigLMm) + 2, size: 5, font: lab, color: g });
  }

  if (under) addContentStream(PL, ctx, page, `\n${under}`, true);
  if (over) addContentStream(PL, ctx, page, `\n${over}`, false);
  page.setTrimBox(0, 0, pageW, pageH);
  doc.setTitle('Divinity Lighter Case');
  return { bytes: await doc.save({ useObjectStreams: false }), faces: faces.length, printed, problems };
}

/* ── TIFF for the flatbed ──────────────────────────────────────────────────────
 * ONE file, as the box (rules 1–6, 8, 10): 8-bit RGB + the named transparency
 * + spot channels W1 and V1, uncompressed, interleaved, Photoshop polarity.
 * Rendered with a transparent background so the alpha IS the ink coverage:
 * W1 = alpha choked `chokePx` (default 3, as the box) — the white under
 * everything; V1 = alpha unchoked over everything, or, with `varnishFace`,
 * the whole rounded face so the varnish is one uniform coat over the case
 * whether or not the art covers it. Not mirrored. */

export interface LightersTiffOptions extends DivinityLightersOptions {
  dpi?: number;          // default 300
  chokePx?: number;      // W1 choke in px at that dpi (default 3)
  varnish?: boolean;     // V1 plate (default ON)
  varnishFace?: boolean; // V1 over the whole face, not only the ink (default OFF)
}

async function renderFirstPage(bytes: Uint8Array, dpi: number): Promise<{ W: number; H: number; img: Uint8ClampedArray }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist');
  try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundler resolves worker */ }
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pg = await doc.getPage(1);
  const vp = pg.getViewport({ scale: dpi / 72 });
  const W = Math.max(1, Math.round(vp.width)), H = Math.max(1, Math.round(vp.height));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvas: any = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H)
    : Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await pg.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, 0, 0], background: 'rgba(0,0,0,0)' }).promise;
  const img = ctx.getImageData(0, 0, W, H).data as Uint8ClampedArray;
  try { await doc.destroy(); } catch { /* ignore */ }
  return { W, H, img };
}

/** Lay the face mask into V1 (channel 5 of 6, inverted) in place. Pure. */
export function varnishFacePlanes(buf: Uint8Array, faceRgba: Uint8ClampedArray | Uint8Array, n: number): void {
  for (let i = 0, p = 3, q = 5; i < n; i++, p += 4, q += 6) {
    const ra = faceRgba[p]!;
    const a = ra >= 250 ? 255 : ra <= 5 ? 0 : ra;
    buf[q] = 255 - a;
  }
}

/** The flatbed file. Browser only (pdf.js + canvas). */
export async function divinityLightersTiff(opts: LightersTiffOptions): Promise<Uint8Array> {
  const dpi = opts.dpi ?? 300;
  // Render WITHOUT the vector W1: a composite renderer would paint it white into the RGB.
  const { bytes } = await imposeDivinityLighters({ ...opts, whiteUnder: false, testGrid: false });
  const { W, H, img } = await renderFirstPage(bytes, dpi);
  const { buf } = pensPlanesFromRgba(img, W, H, { chokePx: opts.chokePx ?? 3, varnish: opts.varnish !== false, white: true });
  if (opts.varnish !== false && opts.varnishFace) {
    const mask = await imposeDivinityLighters({ ...opts, whiteUnder: false, testGrid: false, facesOnly: true });
    const m = await renderFirstPage(mask.bytes, dpi);
    if (m.W === W && m.H === H) varnishFacePlanes(buf, m.img, W * H);
  }
  const { encodeRgbSpotTiff } = await import('./tiff.ts');
  const { srgbProfile } = await import('./srgb-profile.ts');
  return encodeRgbSpotTiff({ width: W, height: H, interleaved: buf, spotNames: ['W1', 'V1'], alpha: true, iccProfile: srgbProfile(), dpi });
}
