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
   *  A1..A26 then B1..B26; a short list repeats. */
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
  let logo: { ref: unknown; name: string; w: number; h: number; aspect: number } | null = null;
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
      logo = { ref: emb.ref, name, w: emb.width, h: emb.height, aspect: emb.width / emb.height };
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
    const turned = z.flip !== (readToward === 'clip');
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
        const cm = `${F(sgn * wPt)} 0 0 ${F(sgn * hPt)} ${F(x0)} ${F(y0)} cm`;
        over += `q ${cm} /${logo!.name} Do Q\n`;
        if (w1) {
          if (logoAlpha) under += `q ${cm} /${logoAlpha.name} Do Q\n`;
          else under += `q /${w1} cs 1 scn ${cm} 0 0 1 1 re f Q\n`;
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
