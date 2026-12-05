/* Divinity Pens — one PDF for the pen jig: text and/or a logo in every pen's
 * print zone, in the color chosen, with a W1 white under-base so it reads on
 * a dark barrel. Geometry lives in fit/divinity-pens.ts.
 *
 * The page is the jig (or the bed, with the jig offset on it), so the file
 * lands on the flatbed 1:1 the way the Divinity Box does. Everything is
 * vector except an uploaded raster logo. Column-B pens point the other way,
 * so their content is turned 180° and reads the same way along the pen.
 *
 * W1 follows rule 8: a REAL plate drawn as Separation "W1" — the text as the
 * same glyphs in W1 under the colored glyphs (never a rectangle), a raster
 * logo as its own alpha plane (or its full box when it has no alpha, since an
 * opaque logo needs white under all of it). Nothing floods the zone.        */

import { penZones, penJigProblems, PEN_JIG_DEFAULTS, type PenJigSpec, type PenZone } from './fit/divinity-pens.ts';
import { ensureSeparation, addContentStream, type SepCache } from './impose.ts';

export type PenFont = 'Helvetica' | 'Helvetica-Bold' | 'Times-Roman' | 'Times-Bold' | 'Courier-Bold';

export interface PenArt { bytes: Uint8Array; name?: string; }

export interface DivinityPensOptions {
  jig?: Partial<PenJigSpec>;
  /** One line for every pen, or (with `perPen`) one line per pen in the order
   *  A1..A25 then B1..B25; a short list repeats. */
  text?: string;
  perPen?: boolean;
  font?: PenFont;
  /** Text color, hex "#rrggbb". */
  color?: string;
  /** Font size in pt; 0/undefined = fit the zone. */
  sizePt?: number;
  /** Optional logo: PNG, JPEG or a one-page PDF. */
  image?: PenArt | null;
  imagePos?: 'left' | 'right' | 'only';
  /** The logo's share of the zone length (0.1–0.9, default 0.3). */
  imageFrac?: number;
  /** Which way the text reads along the pen (default toward the tip). */
  readToward?: 'tip' | 'clip';
  /** Column B's pens point the other way; turning their content 180° makes
   *  every pen read the same way along itself (default ON). Off lays all the
   *  text the same way on the sheet instead. */
  turnB?: boolean;
  /** Content alignment within the zone when it does not fill it. */
  align?: 'left' | 'center' | 'right';
  /** W1 under-base under every mark (default ON). */
  whiteUnder?: boolean;
  /** Outline every zone, the pen axes and row numbers — for honing the jig. */
  testGrid?: boolean;
  /** Put the jig on a larger bed: page = bed, jig at (jigX, jigY) from the top-left. */
  bed?: { wMm: number; hMm: number; jigXMm: number; jigYMm: number } | null;
}

const MM = 72 / 25.4;
const F = (v: number) => v.toFixed(3);

function hexToRgb(hex: string | undefined): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Escape a string for a PDF literal. */
function pdfStr(hex: string): string { return `<${hex}>`; }

export function penLines(text: string | undefined, perPen: boolean | undefined, count: number): string[] {
  const raw = (text ?? '').replace(/\r/g, '');
  if (!perPen) return Array.from({ length: count }, () => raw.split('\n')[0] ?? '');
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l.length);
  if (!lines.length) return Array.from({ length: count }, () => '');
  return Array.from({ length: count }, (_, i) => lines[i % lines.length]!);
}

/** Decode a PNG/JPEG to its alpha plane (0..255) for the W1 image plate.
 *  Browser only; returns null elsewhere or when the image has no transparency. */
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

export interface PensResult { bytes: Uint8Array; pens: number; problems: string[]; }

export async function imposeDivinityPens(opts: DivinityPensOptions): Promise<PensResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const PL: any = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFRawStream, PDFDict, StandardFonts, rgb, degrees } = PL;
  const spec: PenJigSpec = { ...PEN_JIG_DEFAULTS, ...(opts.jig ?? {}) };
  const problems = penJigProblems(spec);
  const zones = penZones(spec);
  const bed = opts.bed ?? null;
  const pageW = (bed ? bed.wMm : spec.jigWMm) * MM, pageH = (bed ? bed.hMm : spec.jigLMm) * MM;
  const ox = (bed ? bed.jigXMm : 0) * MM, oyTop = (bed ? bed.jigYMm : 0) * MM;
  // jig mm → page pt (PDF y up)
  const px = (xMm: number) => ox + xMm * MM;
  const py = (yMm: number) => pageH - oyTop - yMm * MM;

  const doc = await PDFDocument.create();
  const page = doc.addPage([pageW, pageH]);
  const ctx = doc.context;
  const fontName: PenFont = opts.font ?? 'Helvetica-Bold';
  const std = {
    'Helvetica': StandardFonts.Helvetica, 'Helvetica-Bold': StandardFonts.HelveticaBold,
    'Times-Roman': StandardFonts.TimesRoman, 'Times-Bold': StandardFonts.TimesRomanBold, 'Courier-Bold': StandardFonts.CourierBold,
  }[fontName] ?? StandardFonts.HelveticaBold;
  const font = await doc.embedFont(std);
  const fontKey = page.node.newFontDictionary(font.name, font.ref);
  const [cr, cg, cb] = hexToRgb(opts.color);
  const whiteUnder = opts.whiteUnder !== false;
  const sep: SepCache = new Map();
  const w1 = whiteUnder ? ensureSeparation(PL, doc, page, 'W1', { r: 1, g: 1, b: 1 }, sep) : null;

  // Logo, embedded once.
  let logo: { ref: unknown; name: string; w: number; h: number; aspect: number; form: boolean } | null = null;
  let logoAlpha: { name: string; w: number; h: number } | null = null;
  if (opts.image?.bytes?.length) {
    const b = opts.image!.bytes;
    const isPng = b[0] === 0x89 && b[1] === 0x50, isJpg = b[0] === 0xff && b[1] === 0xd8;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let emb: any = null;
    if (isPng) emb = await doc.embedPng(b);
    else if (isJpg) emb = await doc.embedJpg(b);
    else { try { [emb] = await doc.embedPdf(b, [0]); } catch { emb = null; } }
    if (emb) {
      const name = `Logo`;
      page.node.normalize();
      const res = page.node.Resources();
      let xo = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (!xo) { xo = ctx.obj({}); res.set(PDFName.of('XObject'), xo); }
      xo.set(PDFName.of(name), emb.ref);
      logo = { ref: emb.ref, name, w: emb.width, h: emb.height, aspect: emb.width / emb.height, form: !(isPng || isJpg) };
      if (w1 && (isPng || isJpg)) {
        const ap = isPng ? await alphaPlane(b, 'image/png') : null;
        if (ap && ap.any) {
          /* The image's /ColorSpace is the Separation ARRAY itself (by ref), not
             the page-resource name: a named resource is only defined for inline
             images, and pdf.js rejects it on an XObject ("Unrecognized
             ColorSpace") and paints the plate as gray — a black box round the
             logo in any pdf.js preview. */
          const dict: Record<string, unknown> = { Type: 'XObject', Subtype: 'Image', Width: ap.w, Height: ap.h, BitsPerComponent: 8, ColorSpace: sep.get('W1') };
          // Ink level = alpha (255 = full white). The Separation tint is 1 at
          // 255 after Decode default [0 1], which is what we want.
          const ref = ctx.register(PDFRawStream.of(ctx.obj(dict), ap.a));
          xo.set(PDFName.of('LogoW1'), ref);
          logoAlpha = { name: 'LogoW1', w: ap.w, h: ap.h };
        }
      }
    }
  }

  const lines = penLines(opts.text, opts.perPen, zones.length);
  const pos = opts.imagePos ?? 'left';
  const imageFrac = Math.min(0.9, Math.max(0.1, opts.imageFrac ?? 0.3));
  const readToward = opts.readToward ?? 'tip';
  const align = opts.align ?? 'center';
  const gapMm = 1.5;

  let under = '';   // W1 plate, prepended
  let over = '';    // color, appended
  let pens = 0;

  for (let i = 0; i < zones.length; i++) {
    const z = zones[i]!;
    const text = lines[i] ?? '';
    const hasLogo = !!logo;
    const hasText = pos !== 'only' && text.length > 0;
    if (!hasLogo && !hasText) continue;
    pens++;
    // Layout along the zone in mm, left to right in the PEN's own frame
    // (stylus → tip). `flip` later turns the whole thing 180° for column B;
    // `readToward: 'clip'` turns it the other way for both.
    const zoneW = z.w, zoneH = z.h;
    let logoW = 0, logoH = 0;
    if (hasLogo) {
      logoH = zoneH;
      logoW = Math.min(zoneW * imageFrac, logoH * logo!.aspect);
      logoH = logoW / logo!.aspect;
    }
    let textW = 0, size = 0;
    if (hasText) {
      const availW = zoneW - (hasLogo ? logoW + gapMm : 0);
      // Fit: cap height ~0.72 em; use 80% of the band for the glyph box.
      const sizeByH = (zoneH * 0.8 * MM) / 0.72;
      const wAt1 = font.widthOfTextAtSize(text, 1) / MM;   // mm per pt
      const sizeByW = wAt1 > 0 ? (availW * MM) / wAt1 / MM : sizeByH;
      size = opts.sizePt && opts.sizePt > 0 ? Math.min(opts.sizePt, sizeByW) : Math.min(sizeByH, sizeByW);
      textW = wAt1 * size;
    }
    const contentW = (hasLogo ? logoW : 0) + (hasLogo && hasText ? gapMm : 0) + textW;
    const slack = Math.max(0, zoneW - contentW);
    const startX = align === 'left' ? 0 : align === 'right' ? slack : slack / 2;
    // Items in pen frame: [x0, w] in mm from the zone's stylus-side edge.
    const items: { kind: 'logo' | 'text'; x: number; w: number }[] = [];
    let cur = startX;
    if (hasLogo && pos !== 'right') { items.push({ kind: 'logo', x: cur, w: logoW }); cur += logoW + (hasText ? gapMm : 0); }
    if (hasText) { items.push({ kind: 'text', x: cur, w: textW }); cur += textW + (hasLogo && pos === 'right' ? gapMm : 0); }
    if (hasLogo && pos === 'right') items.push({ kind: 'logo', x: cur, w: logoW });

    // The pen frame → jig: column A runs +X from z.x; column B runs −X from
    // z.x + z.w (its stylus is on the right). A 180° turn about the zone's
    // center does both the direction and the upside-down.
    const turned = (z.flip && opts.turnB !== false) !== (readToward === 'clip');
    const cx = z.x + z.w / 2, cy = z.axisY;
    // Matrix mapping pen-frame mm (u along the pen from the zone's stylus
    // end, v up from the axis) to page pt.
    const place = (u: number, v: number): [number, number] => {
      const jx = turned ? (cx + (z.w / 2 - u)) : (z.x + u);
      const jy = turned ? (cy + v) : (cy - v);
      return [px(jx), py(jy)];
    };
    const sgn = turned ? -1 : 1;
    for (const it of items) {
      if (it.kind === 'text') {
        // Baseline so the cap height sits centered on the axis.
        const capMm = (size * 0.72) / MM;
        const [bx, by] = place(it.x, -capMm / 2);
        const hex = font.encodeText(text).toString().replace(/[<>]/g, '');
        const tm = `${F(sgn)} 0 0 ${F(sgn)} ${F(bx)} ${F(by)} Tm`;
        const body = `BT /${fontKey.toString().slice(1)} ${F(size)} Tf ${tm} ${pdfStr(hex)} Tj ET`;
        if (w1) under += `q /${w1} cs 1 scn ${body} Q\n`;
        over += `q ${F(cr)} ${F(cg)} ${F(cb)} rg ${body} Q\n`;
      } else {
        // Image box: in pen frame from (it.x, -logoH/2) to (it.x+w, +logoH/2).
        const [x0, y0] = place(it.x, -logoH / 2);
        const wPt = it.w * MM, hPt = logoH * MM;
        // An IMAGE XObject is a unit square, so the matrix is its size; a PDF
        // page is a FORM XObject drawn at its own point size, so the matrix
        // is the scale onto the box. Drawing a form with the image matrix
        // blew a vector logo up by its width in points — hundreds of times —
        // across the whole jig.
        const unit = `${F(sgn * wPt)} 0 0 ${F(sgn * hPt)} ${F(x0)} ${F(y0)} cm`;
        const cm = logo!.form ? `${F(sgn * wPt / logo!.w)} 0 0 ${F(sgn * hPt / logo!.h)} ${F(x0)} ${F(y0)} cm` : unit;
        over += `q ${cm} /${logo!.name} Do Q\n`;
        if (w1) {
          if (logoAlpha) under += `q ${unit} /${logoAlpha.name} Do Q\n`;
          else under += `q /${w1} cs 1 scn ${unit} 0 0 1 1 re f Q\n`;
        }
      }
    }
  }

  if (opts.testGrid) {
    const g = rgb(0.2, 0.2, 0.2);
    // Jig outline and center line.
    page.drawRectangle({ x: px(0), y: py(spec.jigLMm), width: spec.jigWMm * MM, height: spec.jigLMm * MM, borderColor: g, borderWidth: 0.5 });
    page.drawLine({ start: { x: px(spec.jigWMm / 2), y: py(0) }, end: { x: px(spec.jigWMm / 2), y: py(spec.jigLMm) }, color: g, thickness: 0.25, dashArray: [3, 3] });
    const lab = await doc.embedFont(StandardFonts.Helvetica);
    for (const z of zones) {
      page.drawRectangle({ x: px(z.x), y: py(z.y + z.h), width: z.w * MM, height: z.h * MM, borderColor: g, borderWidth: 0.35 });
      // Pen axis across the zone and 3 mm beyond each end.
      page.drawLine({ start: { x: px(z.x - 3), y: py(z.axisY) }, end: { x: px(z.x + z.w + 3), y: py(z.axisY) }, color: g, thickness: 0.25 });
      // Row label at the jig's outer margin, beside the stylus end.
      const lx = z.col === 0 ? px(2) : px(spec.jigWMm - 2) - lab.widthOfTextAtSize(z.id, 6);
      page.drawText(z.id, { x: lx, y: py(z.axisY) - 2, size: 6, font: lab, color: g });
    }
    page.drawText(`Divinity Pens test grid — ${spec.jigWMm} × ${spec.jigLMm} mm, ${spec.rows} rows @ ${spec.pitchMm} mm from ${spec.firstRowMm}, zone ${spec.zoneStartMm}+${spec.zoneLenMm} × ${spec.zoneHMm} from stylus at ${spec.penStartMm}`,
      { x: px(2), y: py(spec.jigLMm) + 2, size: 5, font: lab, color: g, rotate: degrees(0) });
  }

  if (under) addContentStream(PL, ctx, page, `\n${under}`, true);
  if (over) addContentStream(PL, ctx, page, `\n${over}`, false);
  page.setTrimBox(0, 0, pageW, pageH);
  doc.setTitle('Divinity Pens');
  return { bytes: await doc.save({ useObjectStreams: false }), pens, problems };
}

/* ── TIFF for the flatbed ──────────────────────────────────────────────────────
 * The UV printer takes the same file as the box (rules 1–6, 8, 10): 8-bit RGB
 * + a named transparency + spot channels W1 and V1, uncompressed, interleaved,
 * Photoshop polarity (0 = full ink). The pens PDF is rendered by pdf.js with a
 * transparent background, so the alpha IS the ink coverage: W1 mirrors it
 * (choked `chokePx` so misregistration never shows a white halo past a glyph —
 * small text, so a lighter choke than the box's 3), V1 mirrors it unchoked as
 * the sealant. Nothing is flooded: an empty pen zone is alpha 0 and gets no
 * white, no varnish, no color. */

export interface PensTiffOptions extends DivinityPensOptions {
  dpi?: number;         // default 300
  chokePx?: number;     // W1 choke in px at that dpi (default 2)
  varnish?: boolean;    // V1 plate (default ON)
}

/** RGBA → R,G,B,A,W1,V1 planes, ink level (255 = full), then inverted to
 *  Photoshop polarity. Pure, so it is unit-testable; the renderer feeds it. */
export function pensPlanesFromRgba(
  rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, opts: { chokePx?: number; varnish?: boolean; white?: boolean } = {},
): { spp: number; buf: Uint8Array } {
  const spp = 6;
  const buf = new Uint8Array(w * h * spp);
  const alpha = new Uint8Array(w * h);
  for (let i = 0, p = 0, q = 0; i < w * h; i++, p += 4, q += spp) {
    // Seam guard at the extremes only (rule 6): snap 250–255 → 255, 0–5 → 0.
    const ra = rgba[p + 3]!;
    const a = ra >= 250 ? 255 : ra <= 5 ? 0 : ra;
    alpha[i] = a;
    // No ink → RGB WHITE, not whatever the transparent canvas pixel held (0,0,0).
    // The RIP's preview paints the color channels without the transparency,
    // so black there showed as black patches over the sheet ("that doesn't
    // look right"); and white is the safe value if a RIP ever ignored the
    // alpha, since white RGB lays down no CMYK. W1/V1 still say nothing.
    if (a === 0) { buf[q] = 255; buf[q + 1] = 255; buf[q + 2] = 255; }
    else { buf[q] = rgba[p]!; buf[q + 1] = rgba[p + 1]!; buf[q + 2] = rgba[p + 2]!; }
    buf[q + 3] = a;
  }
  const white = opts.white !== false, varnish = opts.varnish !== false;
  let w1: Uint8Array = alpha;
  if (white && (opts.chokePx ?? 2) > 0) {
    w1 = chokeSync(alpha, w, h, Math.round(opts.chokePx ?? 2));
  }
  for (let i = 0, q = 4; i < w * h; i++, q += spp) {
    buf[q] = 255 - (white ? w1[i]! : 0);          // W1, inverted: 0 = full ink
    buf[q + 1] = 255 - (varnish ? alpha[i]! : 0); // V1, inverted, unchoked
  }
  return { spp, buf };
}

// Separable min filter, same as impose.ts chokePlane (kept local so the pure
// plane builder has no runtime dependency on the big module).
function chokeSync(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src;
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let mn = (x - r < 0 || x + r > w - 1) ? 0 : 255;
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

/** The flatbed file: the pens page rendered at `dpi` with the W1/V1 plates
 *  from its own coverage. Browser only (pdf.js + canvas). */
export async function divinityPensTiff(opts: PensTiffOptions): Promise<Uint8Array> {
  const dpi = opts.dpi ?? 300;
  // Render WITHOUT the vector W1 separation: a composite renderer would paint
  // it white into the RGB. The plates come from the alpha instead.
  const { bytes } = await imposeDivinityPens({ ...opts, whiteUnder: false });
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
  const { buf } = pensPlanesFromRgba(img, W, H, { chokePx: opts.chokePx ?? 2, varnish: opts.varnish !== false, white: opts.whiteUnder !== false });
  const { encodeRgbSpotTiff } = await import('./tiff.ts');
  const { srgbProfile } = await import('./srgb-profile.ts');
  return encodeRgbSpotTiff({ width: W, height: H, interleaved: buf, spotNames: ['W1', 'V1'], alpha: true, iccProfile: srgbProfile(), dpi });
}
