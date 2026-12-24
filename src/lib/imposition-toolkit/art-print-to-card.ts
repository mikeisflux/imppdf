/* Art Print to TC — an art print that sits as an 11 × 17 on a 12 × 18 canvas
 * (the shop's Art Prints output: the art centred on the sheet, cut marks
 * around it) is cut OUT of the canvas and turned into a trading card with a
 * small bleed.
 *
 * Per page: the ART box is the page's TrimBox when it has one that is smaller
 * than the page, else a box of the typed art size (default 11 × 17) centred
 * on the page. Only that box is embedded (pdf-lib's bounding box clips the
 * form), so nothing of the canvas, its marks or its margins comes through.
 * The art is then fitted into the card-plus-bleed box (default 2.5 × 3.5 +
 * 1/8" all round = 2.75 × 3.75) — COVER by default: scaled to fill the
 * box and centred, so an 11 × 17 (0.647) loses a little off its long ends to
 * the 0.724 box and the bleed is real art, never white; CONTAIN keeps the
 * whole picture inside the box with the card's own margins; STRETCH fills
 * the box exactly. The output page is the bleed box, TrimBox = the card, so
 * the card tools pick the trim up as the cell. Every page of the file is a
 * card; /Rotate is honoured. */

export interface ArtPrintToCardOptions {
  artWIn?: number;      // the art's size on the canvas when it has no TrimBox (default 11)
  artHIn?: number;      // (default 17)
  cardWIn?: number;     // default 2.5
  cardHIn?: number;     // default 3.5
  bleedIn?: number;     // default 0.125 (owner: "make it 1/8 inch")
  fit?: 'cover' | 'contain' | 'stretch';
  /** Turn the art 90° when that matches the card's orientation better (default true). */
  autoRotate?: boolean;
}

export interface ArtPrintToCardResult {
  bytes: Uint8Array;
  pages: number;
  problems: string[];
}

const PT = 72;

export async function artPrintToCard(bytes: Uint8Array, opts: ArtPrintToCardOptions = {}): Promise<ArtPrintToCardResult> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const problems: string[] = [];
  const artW = (opts.artWIn ?? 11) * PT, artH = (opts.artHIn ?? 17) * PT;
  const cardW = (opts.cardWIn ?? 2.5) * PT, cardH = (opts.cardHIn ?? 3.5) * PT, B = Math.max(0, opts.bleedIn ?? 0.125) * PT;
  const boxW = cardW + 2 * B, boxH = cardH + 2 * B;
  const fit = opts.fit ?? 'cover';
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const pages = src.getPages();
  let boxWarned = false;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]!;
    const m = p.getMediaBox();
    const rot = ((Math.round(p.getRotation().angle / 90) * 90) % 360 + 360) % 360;
    // The art box in MEDIA coordinates: the page's own trim, else the typed
    // size centred on the page (swapped when the page is displayed turned).
    let art: { x: number; y: number; w: number; h: number } | null = null;
    try {
      const t = p.getTrimBox();
      if (t.width > 1 && t.height > 1 && (t.width < m.width - 0.5 || t.height < m.height - 0.5) && t.x >= m.x - 0.5 && t.y >= m.y - 0.5) art = { x: t.x, y: t.y, w: t.width, h: t.height };
    } catch { /* no trim box */ }
    if (!art) {
      // The typed art box follows the print's orientation as displayed (a
      // landscape canvas carries the art landscape), then goes back to media space.
      const dispW = rot % 180 ? m.height : m.width, dispH = rot % 180 ? m.width : m.height;
      const [adW, adH] = (dispW > dispH) !== (artW > artH) && Math.abs(artW - artH) > 1 ? [artH, artW] : [artW, artH];
      const aw = rot % 180 ? adH : adW, ah = rot % 180 ? adW : adH;
      if (aw > m.width + 0.5 || ah > m.height + 0.5) {
        if (!boxWarned) { boxWarned = true; problems.push(`Page ${i + 1} is ${(m.width / PT).toFixed(2)} × ${(m.height / PT).toFixed(2)}", smaller than the ${(artW / PT).toFixed(2)} × ${(artH / PT).toFixed(2)}" art box — the whole page is used.`); }
        art = { x: m.x, y: m.y, w: m.width, h: m.height };
      } else art = { x: m.x + (m.width - aw) / 2, y: m.y + (m.height - ah) / 2, w: aw, h: ah };
    }
    // Only the art box is embedded; everything outside it (canvas, marks) is clipped away.
    const emb = await out.embedPage(p, { left: art.x, bottom: art.y, right: art.x + art.w, top: art.y + art.h });
    // The art as DISPLAYED (after /Rotate), then turned a further 90° if that
    // suits the card better (a landscape print onto a portrait card).
    let cw = rot;                                      // clockwise turn to apply to the embedded box
    let dw = rot % 180 ? art.h : art.w, dh = rot % 180 ? art.w : art.h;
    if (opts.autoRotate !== false && (dw > dh) !== (boxW > boxH) && Math.abs(dw - dh) > 1) {
      // Turn whichever way brings the media's own orientation back (a portrait
      // design saved with /Rotate 90 comes out as drawn), else clockwise.
      cw = (cw + 270) % 360 === 0 ? 0 : (cw + 90) % 360; [dw, dh] = [dh, dw];
    }
    const sx = boxW / dw, sy = boxH / dh;
    const s = fit === 'cover' ? Math.max(sx, sy) : fit === 'contain' ? Math.min(sx, sy) : 0;
    const scaleX = s || sx, scaleY = s || sy;            // stretch: independent axes
    const drawnW = dw * scaleX, drawnH = dh * scaleY;    // as displayed
    const bx = (boxW - drawnW) / 2, by = (boxH - drawnH) / 2;   // centred in the bleed box
    const page = out.addPage([boxW, boxH]);
    // pdf-lib rotates counter-clockwise about the draw point; anchor so the turned box lands at (bx, by).
    const ccw = (360 - cw) % 360;
    const ew = (ccw % 180 ? drawnH : drawnW), eh = (ccw % 180 ? drawnW : drawnH);   // embedded box's own width/height after scaling
    const anchor = ccw === 0 ? { x: bx, y: by } : ccw === 90 ? { x: bx + drawnW, y: by } : ccw === 180 ? { x: bx + drawnW, y: by + drawnH } : { x: bx, y: by + drawnH };
    page.drawPage(emb, { x: anchor.x, y: anchor.y, width: ew, height: eh, rotate: degrees(ccw) });
    page.setTrimBox(B, B, cardW, cardH);
    if (B > 0) page.setBleedBox(0, 0, boxW, boxH);
  }
  out.setTitle('Art Print to TC');
  return { bytes: await out.save(), pages: pages.length, problems };
}
