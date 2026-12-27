'use client';
// Workflow model for the press editor: an ordered list of steps, each backed by
// an engine function in the imposition toolkit. The pipeline feeds the source
// PDF through every enabled step in order — exactly what Download/Print export.

import {
  imposeBooklet, fieryBooklet, stampSerialNumber, serialLabel, imposeNUp, imposeNUpBook, shufflePages, rotatePdf, flipPdf,
  mergePdfs, splitPdf, splitPdfParts, type SplitPart, cropPdf, resizePdf, overlayPdf, distortPdf, generateBleed,
  addHeaderFooter, addPressColorBar, addCutterMarks, addJobSlug, addFoldMarks,
  addCollatingMarks, addOmrMarks, addGatheringMarks, addLayMarks, addTextWatermark,
  addPageNumbers, imposeGangJobs, imposeFoldZine, imposeCustomGrid, getPdfInfo,
  nestPdf, imposeCalendar, insertPages as insertPagesOp, mixPdfs, nudgePdf,
  addBackdropFile, applyColorEffects, applyColorManagement, addBarcodeStamp,
  addDimensions, addWhiteVarnish, addBraille, optimizePdf, repairPdf, decryptPdf, setLayers,
  replicateFill, imposeDivinityBox, trimToArtwork, removeBackground, imposePerfectCover, computeNUpGrid,
  RAISED_METAL_DEFAULTS,
} from '@/lib/imposition-toolkit/impose';
import type { PdfJobInfo, GangJob, CustomCell, LayerState } from '@/lib/imposition-toolkit/impose';

export type StepType =
  | 'cards' | 'booklet' | 'zine' | 'shuffle' | 'grid' | 'nupbook' | 'cutstack' | 'perfectbound' | 'datamerge'
  | 'trading' | 'bookmark' | 'flyer'
  | 'business' | 'postcard' | 'rackcard' | 'hangtag' | 'label' | 'namebadge' | 'ticket' | 'coupon' | 'placecard' | 'greeting'
  | 'comic' | 'magazine' | 'catalog' | 'program' | 'notebook' | 'hymnal'
  | 'trifold' | 'zfold' | 'gatefold' | 'menu'
  | 'doorhanger' | 'envelope' | 'coaster' | 'contact' | 'compslip'
  | 'poster' | 'banner' | 'rollbanner' | 'featherflag' | 'yardsign'
  | 'boxcarton' | 'presfolder'
  | 'preflight' | 'gangsheet' | 'cuttermarks' | 'layers' | 'customimpose' | 'pdftools'
  | 'resize' | 'rotate' | 'crop' | 'split' | 'flip' | 'merge' | 'overlay' | 'distort'
  | 'bleed' | 'headerfooter' | 'colorbar' | 'slugline' | 'foldmarks' | 'regmarks'
  | 'collating' | 'omr' | 'gathering' | 'laymarks' | 'watermark' | 'pagenumbers'
  | 'stickers' | 'calendar' | 'insertpages' | 'mix' | 'nudge' | 'backdrop'
  | 'coloreffects' | 'colormanage' | 'barcode' | 'dimensions' | 'whitevarnish'
  | 'braille' | 'editpdf' | 'pdfx' | 'fierybooklet' | 'fieryserial' | 'replicate' | 'indexcard' | 'artprint' | 'prooflabel' | 'removebg' | 'pbcover' | 'raisedmetal' | 'divinitybox' | 'pdfrepair' | 'mediafix' | 'divinitycards' | 'a4bizcards' | 'flatten' | 'divinitypens' | 'divinitystickers' | 'divinitylighters' | 'replacepages' | 'divinitycalendar' | 'artprinttc';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StepSettings = Record<string, any>;

export interface WorkflowStep {
  id: string;
  type: StepType;
  enabled: boolean;
  collapsed: boolean;
  s: StepSettings;
}

let nextId = 1;
export function makeStepId(): string { return `st${Date.now().toString(36)}${(nextId++).toString(36)}`; }

// ── Defaults ─────────────────────────────────────────────────────────────────

const MARKS = { addMarks: true, centerMarks: true, markLenIn: 0.43, markOffIn: 0.125, markWeightPt: 0.25, fourColorBlack: true, knockout: false };

// Base N-Up settings for the domain "preset" layout tools (business cards,
// postcards, hang tags…). Each tool just overrides size/count.
const nupPreset = (o: StepSettings): StepSettings => ({
  sheetWIn: 8.5, sheetHIn: 11, cellWIn: 3.5, cellHIn: 2,
  marginIn: 0.25, gutterIn: 0.125, gutterYIn: 0.125, order: 'sequential', duplex: false,
  autoscale: true, preserveAspect: true, ...MARKS, bleedMode: 'doc', bleedIn: 0.125, ...o,
  // Every gang tool starts as a single 1×1 copy — the user raises columns/rows
  // (or ticks Replicate) to gang up. This keeps the preset's cell SIZE while
  // never tiling the sheet on its own.
  cols: 1, rows: 1,
});
// Base Booklet settings for book/magazine "preset" tools. Each overrides trim/sheet.
const bookletPreset = (o: StepSettings): StepSettings => ({
  sheetWIn: 16.54, sheetHIn: 11.69, landscape: true, autoscale: true, preserveAspect: true,
  rtl: false, signatureSheets: 0, fillLastSaddle: true, marginIn: 0.2, marginTopIn: 0.2,
  gutterIn: 0, creepIn: 0.007, creepOutward: true, centerOutput: true, ...MARKS,
  bleedMode: 'doc', bleedIn: 0.125, rotatePages: false, ...o,
});
// Large-format single-piece (no crop marks on wide-format signage).
const signPreset = (o: StepSettings): StepSettings =>
  nupPreset({ cols: 1, rows: 1, marginIn: 0, gutterIn: 0, gutterYIn: 0, ...o, addMarks: false });

export function defaultSettings(type: StepType): StepSettings {
  switch (type) {
    case 'zine':
      return {
        format: 'mini', sheetWIn: 11, sheetHIn: 8.5, flipBackCover: true,
        signatureSheets: 0,
        guides: { margin: false, center: true, fold: false },
        guideWeights: { margin: 4.5, center: 2.25, fold: 1.5 },
        showSheet: 0,
      };
    case 'customimpose':
      return {
        cols: 2, rows: 2, sheetWIn: 12.6, sheetHIn: 17.72, marginIn: 0.25, gutterIn: 0.125,
        preset: 'sequential',
        cells: [{ page: 1, rot: 0 }, { page: 2, rot: 0 }, { page: 3, rot: 0 }, { page: 4, rot: 0 }],
        ...MARKS, addMarks: false,
      };
    case 'gangsheet':
      return {
        sheetWIn: 11, sheetHIn: 8.5,
        workStyle: 'sheetwise', makeready: 0, spoilagePct: 0,
        marginTopIn: 0.2, marginLeftIn: 0.2, marginRightIn: 0.2, marginBottomIn: 0.2,
        gutterIn: 0.2, ...MARKS, addMarks: false, bleedMode: 'doc', bleedIn: 0.125,
        jobs: [], files: [], docPages: 0,
      };
    case 'pdftools':
      return { op: 'optimize', useObjectStreams: true, removeUnused: true, stripMetadata: false, removeAnnotations: false, removeJavaScript: true };
    case 'layers':
      return { states: [] };
    case 'stickers':
      return { sheetWIn: 11, sheetHIn: 8.5, roll: false, fillSheet: true, copies: 20, paddingIn: 0, marginTopIn: 0.2, marginLeftIn: 0.2, marginRightIn: 0.2, marginBottomIn: 0.2, allowRotate: true };
    case 'calendar':
      return { halfSheet: false, rotateBack: true, ...MARKS, addMarks: false };
    case 'insertpages':
      return { file: null, fileName: '', mode: 'at', position: 1, everyN: 1, count: 1 };
    case 'divinitycalendar':
      /* The top-fold wall calendar (divinity-calendar.ts): 10.25 × 8.5
         landscape pages, saddle-stitched along the top edge. The file is ONE
         PDF, covers included, every page spun 90° left (owner). Default output
         is FIERY-STYLE ("just like the Fiery Booklet one") — single pages, the
         spine bleed trimmed left/right alternating, the booklet maker folds;
         'flat' imposes 10.25 × 17 leaves on a 12 × 18 sheet here. The cover
         (first 2 + last 2 pages by default) is its own PDF either way. */
      return { mode: 'fiery', coverFrom: 'file4', trimWIn: 10.25, trimHIn: 8.5, bleedIn: 0.125, sheet: '12x18', flip: 'long',
        cover: null, addMarks: true, foldTicks: true, markLenIn: 0.43, markOffIn: 0.125, markWeightPt: 0.25 };
    case 'artprinttc':
      /* Art Print to TC (art-print-to-card.ts): the 11 × 17 art is cut out of
         its 12 × 18 canvas (the page's TrimBox, else the typed size centred)
         and COVER-fitted into a 2.5 × 3.5 card plus a 1/8" bleed; the output
         page is the bleed box with TrimBox = the card. */
      return { artWIn: 11, artHIn: 17, cardWIn: 2.5, cardHIn: 3.5, bleedIn: 0.125, fit: 'cover', autoRotate: true };
    case 'replacepages':
      /* Swap chosen pages for pages from uploaded PDFs (replace-pages.ts).
         Rows: which page, which upload, which page of it (or all of it). The
         step keeps the rows, so Batch runs the same replacements on every
         file; a page a file does not have is left alone. */
      return { items: [{ page: 1, file: null, fileName: '', filePages: 0, srcPage: 1, whole: false }] };
    case 'mix':
      return { second: null, secondName: '', reverseB: false };
    case 'nudge':
      return { dxIn: 0, dyIn: 0, rotateDeg: 0, stepIn: 0.2, rotStepDeg: 2, pages: 'all' };
    case 'backdrop':
      return { file: null, fileName: '', repeat: true, offsetXPt: 0, offsetYPt: 0, scalePct: 100, opacity: 100, pages: 'all' };
    case 'coloreffects':
      return { brightness: 100, contrast: 100, saturation: 100, grayscale: 0, warmTone: 0, invert: 0, hueRotate: 0, dpi: 300, pages: 'all' };
    case 'colormanage':
      return { sourceProfile: 'sRGB (built-in)', destProfile: '', intent: 'relative', dpi: 300, convert: true, gamutWarning: false, pages: 'all' };
    case 'barcode':
      return { text: 'Hello World', symbology: 'qr', scale: 3, quietZone: 4, barHeightMm: 15, position: 'br', marginPt: 18, xOffsetPt: 18, yOffsetPt: 18, rotationDeg: 0, transparent: false, showText: true, pages: 'all' };
    case 'dimensions':
      return {};
    case 'pbcover':
      // Softcover wrap: back | spine | front on one sheet. Spine width comes
      // from the page count and the stock's caliper (0.0025"/page ≈ 60# offset,
      // 400 PPI). Binders want at least ~0.125" of spine for the glue to hold.
      return {
        trimWIn: 6, trimHIn: 9, pages: 200, caliperPerPageIn: 0.0025,
        coverAllowanceIn: 0, bleedIn: 0.125, frontPage: 1, backPage: 2,
        /* THE PRESS SHEET, set by default. Leaving this unset makes the page
           the wrap itself — a size no press has in its trays — and the RIP then
           decides where the cover lands, which a Fiery answers by rotating and
           scaling to taste. That is how a batch of finished covers came back
           the wrong size. Set to the shop's default media; change it per job. */
        mediaWIn: 11, mediaHIn: 17, mediaOrient: 'auto',
        spineText: '', addMarks: true, hingeIn: 6 / 25.4,   // reading crease, 6 mm
        // Crease positions in mm along the top, inside the bleed — for whoever
        // sets the creaser, and trimmed off the finished cover.
        creaseLabels: true, creaseLabelPt: 4,
        markLenIn: 0.25, markOffIn: 0.125, markWeightPt: 0.25,
        front: null, back: null, spineArt: null,
        insideFront: null, insideBack: null, mirrorInside: true, spineGlueClearIn: 0,
        trimSpineBleed: true, spineHasBleed: false, spineFromArt: true,
      };
    case 'raisedmetal':
      // Two-pass raised metal: a varnish-only plate built from the artwork's
      // line art plus a slight gray tone, then the color + white printed on
      // top of the cured relief.
      // From RAISED_METAL_DEFAULTS, so the panel, the engine and this agree.
      return { ...RAISED_METAL_DEFAULTS };
    case 'divinitycards':
      /* An 89 x 63 cell — the machine's own programmed card, read off its
         panel — eight to a Letter, the block doubled onto 11 x 17 that cuts
         into two Letters. NO gutters are stored here: each stock carries its
         own template in fit/divinity-cards.ts, and an untyped gap takes the
         stock's figure. Storing one stock's numbers here is what once made
         the test stock open on another stock's margins. */
      return { sheet: 'letter', page: 1, backPage: 2, backs: true, flip: 'long', spinBacks: false,
        blackBg: false, addMarks: true };
    case 'a4bizcards':
      /* The card cutter's namecard template: 89 x 54 cards in 92 x 57 file
         boxes, cuts 10 apart across and 6 apart down, tiled from the top
         edge with the 10 x 3 mark; centered across. Doubled onto A3 (20) and
         11 x 17 (two Letter halves of 8). No gutters are stored: an untyped
         gap takes the template's figure for the stock. */
      return { sheet: 'a4', front: null, back: null, page: 1, backPage: 2, backs: true, spinBacks: false, addMarks: true, regMark: true };
    case 'divinitypens':
      /* The pen jig (fit/divinity-pens.ts): text and/or a logo in every pen's
         print zone, W1 under it. Jig figures come from PEN_JIG_DEFAULTS unless
         typed here; the test grid is for honing them. */
      return { text: '', perPen: false, font: 'Helvetica-Bold', color: '#ffffff', sizePt: 0,
        image: null, imagePos: 'left', imageFrac: 0.3, readToward: 'tip', align: 'center',
        whiteUnder: true, testGrid: false, jig: {} };
    case 'divinitylighters':
      /* The lighter-case jig (fit/divinity-lighters.ts): art cover-fitted and
         clipped to every rounded face, text over it, W1 under. Face figures
         come from LIGHTER_DEFAULTS unless typed here; the test grid hones them. */
      return { image: null, fit: 'cover', text: '', perFace: false, font: 'Helvetica-Bold', color: '#ffffff', sizePt: 0,
        textPos: 'bottom', textVertical: false, fillColor: null, whiteUnder: true, testGrid: false, spec: {},
        tiffDpi: 300, chokePx: 3, varnish: true, varnishFace: false };
    case 'divinitystickers':
      /* A sticker sheet for the flatbed (stickers.ts): W1 under every sticker's
         exact shape, the white page background knocked out from the edges,
         out as the X600 TIFF. The step passes the sheet through untouched;
         the TIFF comes from the panel's Download. */
      return { page: 1, tiffDpi: 300, chokePx: 3, varnish: true, whiteBg: true, mirror: false };
    case 'flatten':
      /* Render every page flat and write it back as one image per page: no
         soft masks, groups, blend modes or wrapper XObjects can survive. 300
         dpi JPEG 92 is the print default; PNG for line art. See flatten.ts. */
      return { dpi: 300, format: 'jpeg', quality: 92 };
    case 'mediafix':
      /* Center a FINISHED file on the sheet it actually prints on. Scaling is
         off by default — silently shrinking a cover to fit is the failure this
         tool exists to prevent, not a convenience. */
      return { mediaWIn: 11, mediaHIn: 17, orient: 'auto', rotateArt: false,
        shrinkOversize: false, centerArt: false, alignX: 'center', alignY: 'center' };
    case 'pdfrepair':
      /* Repairs a finished PDF for the RIP WITHOUT touching the layout. This
         exists because the only other way to run the finisher over an existing
         file was to send it through some other tool, and that tool then
         re-imposed it — which destroys a job that was already right. */
      return { thumbnails: true, thumbPx: 128, maxThumbPages: 32 };
    case 'removebg':
      // Cut the subject out of the artwork and drop everything else to
      // transparent (MobileSAM, in-browser). Falls through untouched when the
      // models aren't installed — see scripts/fetch-sam.sh.
      return { dpi: 300, featherPx: 1, page: 1 };
    case 'whitevarnish':
      return { layerType: 'white', spotName: 'White', coverage: 'trim', tint: 1, pages: 'all' };
    case 'braille':
      return { text: '', position: 'bl', dotDiaPt: 4.25, pages: 'all' };
    case 'pdfx':
      // CMYK conversion is OFF by default: RIPs/Fiery do their own color
      // management, so converting here is usually wrong. The generic bundled
      // profile is used unless you upload your press's ICC.
      return { standard: 'x-4', convertCmyk: false, iccSource: 'bundled', intent: 'relative', dpi: 300, conditionName: 'Generic CMYK', icc: null, iccName: '' };
    case 'fierybooklet':
      // Single-page output for a Fiery/DFE booklet maker; spine-side bleed is
      // trimmed per page. Fiery bleed is always 1/8".
      return { rtl: false, coverIsPage1: true, setTrimBox: true };
    case 'fieryserial':
      // Fiery Booklet (spine-bleed trim, single pages) PLUS a limited-edition
      // serial number stamped on page 1 only, bottom-right, 3/4" insets. On
      // export it emits the whole run as separate numbered files (1/total …).
      return {
        rtl: false, coverIsPage1: true, setTrimBox: true,
        total: 200, start: 1, end: 0, template: '{n}/{total}',
        fontSizePt: 12, bold: true, insetRightIn: 0.75, insetBottomIn: 0.75,
      };
    case 'replicate':
      // Fills the SELECTED sheet with as many copies of the image as safely fit.
      // cellWIn/cellHIn of 0 means "use the image's own size". Extra images/PDFs
      // drop into leftover cells. Single-sheet items only.
      return {
        sheetWIn: 8.5, sheetHIn: 11, cellWIn: 0, cellHIn: 0, page: 1,
        marginIn: 0.25, gutterXIn: 0.125, gutterYIn: 0.125, fit: 'contain',
        extras: [], ...MARKS,
      };
    case 'indexcard':
      // Index cards, 3 wide × 5 tall. Turned 90° when that yields more (10 on a
      // tabloid vs 9 upright) — the panel says so. Starts as a 1×1 copy; raise
      // columns/rows (or tick Replicate) to gang up.
      return nupPreset({ buttCut: true, cellWIn: 3, cellHIn: 5 });
    case 'prooflabel':
      // 30-up proof labels, measured from the shop's 8.5x11in30up template:
      // 2.625 x 1" labels, 3 cols x 10 rows, column pitch 2.7431" (0.1181"
      // gutter), row pitch 1" (no gutter). Centering the block reproduces the
      // template's margins (0.194" sides, 0.5" top/bottom) within 0.004".
      // This tool is DESIGNED to gang 30-up, so it overrides the usual 1x1
      // default. Marks are OFF: the stock is die-cut, and mark clearance would
      // grow the gutters and push the count below 30.
      return { ...nupPreset({
        sheetWIn: 8.5, sheetHIn: 11, cellWIn: 2.625, cellHIn: 1,
        marginIn: 0.19, gutterIn: 0.1181, gutterYIn: 0,
        addMarks: false, bleedMode: 'none', bleedIn: 0,
        // Repeat page 1 into all 30 cells: a proof-label sheet is 30 copies of
        // ONE label, so a single upload fills the sheet. Switch Page Order to
        // Sequential to lay out 30 different labels instead.
        order: 'repeat',
        // Label art is usually exported from a template at full sheet size with
        // the design in one slot. Crop to the artwork so the LABEL is ganged,
        // not the empty sheet around it.
        trimArt: true,
        // OWNER SPEC: fill the label cell — stretch the artwork to the sticker's
        // 2.625 x 1" cell rather than preserving its proportions and leaving
        // white space. This tool deliberately overrides the app-wide CONTAIN
        // default (the die-cut label is the target size, not the art).
        fit: 'stretch',
      }), cols: 3, rows: 10 };
    case 'artprint':
      // Art prints on a 12×18 sheet. Sizes INCLUDE the 0.125" bleed on every
      // side: comic book 6.88×10.5 (trim 6.63×10.25) or 11×17 with standard
      // bleed (11.25×17.25). Cut marks sit at the trim (inset by the bleed).
      // Replicate is ON by owner spec: comic-size art prints 2-up on 12×18
      // (rotated, stacked); 11×17 art yields 1-up. The fill is calculated from
      // the art's native size with margins/marks reserved — never assumed.
      return { ...nupPreset({ sheetWIn: 12, sheetHIn: 18, cellWIn: 6.88, cellHIn: 10.5, bleedMode: 'fixed' }), replicate: true };
    case 'divinitybox':
      // Fixed 306×575 mm box flat (trim 300 + 3 mm bleed L+R) with four
      // printable panels (A–D), a 2 mm top offset and 5 mm hard no-art breaks. Each panel
      // takes its own uploaded art; a white under-base (W1) prints behind every
      // panel because the box is black, with optional gloss varnish (V1).
      // foldMarks default OFF: this is a borderless, zero-bleed box — no crop,
      // cut, registration, or fold marks on the artwork unless explicitly asked.
      // layout 'folded' (owner, 2026-12-27): the box is printed FOLDED in the
      // jig, one panel per file — A (old B, 210), B (old D, 208), C (45); the
      // old A side gets a crystal sticker. 'flat' keeps the legacy 306 × 575.
      return { layout: 'folded', sideBleed: true, a: null, b: null, c: null, d: null, fit: 'cover', whiteUnder: true, varnish: false, foldMarks: false, knockoutBlack: true, knockoutMinAreaFrac: 0.02, protectSubject: true };
    case 'editpdf':
      return {};
    case 'booklet':
      return {
        sheetWIn: 16.54, sheetHIn: 11.69,           // A3 landscape
        landscape: true, autoscale: true, preserveAspect: true,
        rtl: false, signatureSheets: 0, fillLastSaddle: true,
        marginIn: 0.2, marginTopIn: 0.2, gutterIn: 0, creepIn: 0.007, creepOutward: true,
        centerOutput: false, ...MARKS,
        bleedMode: 'doc', bleedIn: 0.125, rotatePages: false,
      };
    case 'cards':
    case 'grid':
    case 'cutstack':
      return {
        sheetWIn: 12.6, sheetHIn: 17.72, cols: 1, rows: 1,
        marginIn: 0.25, gutterIn: 0.125, gutterYIn: 0.125,
        order: type === 'cards' ? 'repeat' : type === 'cutstack' ? 'cutstack' : 'sequential',
        duplex: false, autoscale: true, preserveAspect: true, ...MARKS,
        bleedMode: 'doc', bleedIn: 0.125,
      };
    case 'perfectbound':
      // Perfect-bound trade paperback: sequential 2-up, printed duplex and laid
      // out cut-and-stack so leaves fall into reading order (page 2 backs page 1).
      // Trim defaults to 6x9 (US trade paperback) — NOT Letter. Two 6x9 pages
      // fall on a 17x11 sheet with room for trim marks; the Book Size picker
      // re-runs the fit whenever the trim or sheet changes.
      return {
        sheetWIn: 17, sheetHIn: 11, cols: 2, rows: 1, cellWIn: 6, cellHIn: 9,
        marginIn: 0, gutterIn: 0, gutterYIn: 0, order: 'cutstack', duplex: true,
        duplexFlip: 'long', autoscale: true, preserveAspect: true, ...MARKS,
        bleedMode: 'doc', bleedIn: 0.125,
        // Book pages must never be cropped — fit inside the cell, don't cover-crop.
        fit: 'contain',
      };
    case 'comic':
      // Single-issue comic: saddle-stitch booklet on tabloid, pages centered on
      // the sheet so duplex fronts/backs register. 2-up per side.
      return {
        sheetWIn: 17, sheetHIn: 11, landscape: true, autoscale: true, preserveAspect: true,
        rtl: false, signatureSheets: 0, fillLastSaddle: true,
        marginIn: 0.2, marginTopIn: 0.2, gutterIn: 0, creepIn: 0.007, creepOutward: true,
        centerOutput: true, ...MARKS, bleedMode: 'doc', bleedIn: 0.125, rotatePages: false,
        // Digital single issue: bleed to the sheet edge, no paper margin.
        fitSheetToSpread: true, addMarks: false,
      };
    case 'trading':
      // Standard trading/sports cards (2.5×3.5") on Letter. Starts 1×1; raise
      // columns/rows (or tick Replicate) to gang up.
      return {
        sheetWIn: 8.5, sheetHIn: 11, cols: 1, rows: 1, cellWIn: 2.5, cellHIn: 3.5, buttCut: true,
        marginIn: 0.25, gutterIn: 0.1, gutterYIn: 0.1, order: 'sequential', duplex: false,
        autoscale: true, preserveAspect: true, ...MARKS, bleedMode: 'doc', bleedIn: 0.125,
      };
    case 'bookmark':
      // Bookmarks (2×6") on Letter. Starts 1×1; raise columns/rows to gang up.
      return {
        sheetWIn: 8.5, sheetHIn: 11, cols: 1, rows: 1, cellWIn: 2, cellHIn: 6, buttCut: true,
        marginIn: 0.25, gutterIn: 0.125, gutterYIn: 0.125, order: 'sequential', duplex: false,
        autoscale: true, preserveAspect: true, ...MARKS, bleedMode: 'doc', bleedIn: 0.125,
      };
    case 'flyer':
      // Full-bleed flyer prep (8.5×11"), 1-up with crop marks.
      return {
        sheetWIn: 8.5, sheetHIn: 11, cols: 1, rows: 1, cellWIn: 8.5, cellHIn: 11, buttCut: true,
        marginIn: 0, gutterIn: 0, gutterYIn: 0, order: 'sequential', duplex: false,
        autoscale: true, preserveAspect: true, ...MARKS, bleedMode: 'doc', bleedIn: 0.125,
      };
    // ── Domain N-Up preset tools ────────────────────────────────────────────
    case 'business':  return nupPreset({ buttCut: true, cols: 2, rows: 5, cellWIn: 3.5, cellHIn: 2 });                 // 10-up business cards, Letter
    case 'postcard':  return nupPreset({ buttCut: true, cols: 1, rows: 2, cellWIn: 6, cellHIn: 4, duplex: true, duplexFlip: 'long' }); // 2-up 6×4, duplex
    case 'rackcard':  return nupPreset({ buttCut: true, sheetWIn: 11, sheetHIn: 17, cols: 2, rows: 1, cellWIn: 4, cellHIn: 9 });       // 2-up 4×9 on tabloid
    case 'hangtag':   return nupPreset({ buttCut: true, sheetWIn: 11, sheetHIn: 17, cols: 2, rows: 4, cellWIn: 2.5, cellHIn: 4 });     // 8-up tags on tabloid
    case 'label':     return nupPreset({ buttCut: true, cols: 2, rows: 3, cellWIn: 4, cellHIn: 3.33 });                 // 6-up labels, Letter
    case 'namebadge': return nupPreset({ buttCut: true, cols: 2, rows: 4, cellWIn: 3.5, cellHIn: 2.25 });               // 8-up name badges
    case 'ticket':    return nupPreset({ buttCut: true, cols: 2, rows: 4, cellWIn: 4, cellHIn: 2.5 });                  // 8-up event tickets
    case 'coupon':    return nupPreset({ buttCut: true, cols: 2, rows: 5, cellWIn: 3.5, cellHIn: 2 });                  // 10-up coupons
    case 'placecard': return nupPreset({ buttCut: true, cols: 2, rows: 4, cellWIn: 3.5, cellHIn: 2 });                  // 8-up place cards
    case 'greeting':  return nupPreset({ buttCut: true, cols: 1, rows: 1, cellWIn: 5, cellHIn: 7 });                    // single-fold 5×7 greeting
    // ── Flat extras ─────────────────────────────────────────────────────────
    case 'doorhanger': return nupPreset({ cols: 2, rows: 1, cellWIn: 3.875, cellHIn: 8.75 });            // 2-up door hangers, Letter
    case 'envelope':   return nupPreset({ sheetWIn: 11, sheetHIn: 17, cols: 1, rows: 4, cellWIn: 9.5, cellHIn: 4.125 }); // #10 flats 4-up
    case 'coaster':    return nupPreset({ sheetWIn: 11, sheetHIn: 17, cols: 2, rows: 3, cellWIn: 4, cellHIn: 4 });       // round coasters 6-up
    case 'contact':    return nupPreset({ buttCut: true, cols: 2, rows: 4, cellWIn: 3.75, cellHIn: 2.4 });              // 8-up photo contact sheet
    case 'compslip':   return nupPreset({ buttCut: true, sheetWIn: 8.86, sheetHIn: 12.6, cols: 1, rows: 3, cellWIn: 8.27, cellHIn: 3.9 }); // DL comp slips 3-up
    // ── Folds (impose the flat; add fold marks as a step) ───────────────────
    case 'trifold':   return nupPreset({ sheetWIn: 11, sheetHIn: 8.5, cols: 1, rows: 1, cellWIn: 11, cellHIn: 8.5 });
    case 'zfold':     return nupPreset({ sheetWIn: 17, sheetHIn: 11, cols: 1, rows: 1, cellWIn: 17, cellHIn: 11 });
    case 'gatefold':  return nupPreset({ sheetWIn: 11, sheetHIn: 8.5, cols: 1, rows: 1, cellWIn: 11, cellHIn: 8.5 });
    case 'menu':      return nupPreset({ sheetWIn: 17, sheetHIn: 11, cols: 1, rows: 1, cellWIn: 17, cellHIn: 11 });
    // ── Large format (single piece, no marks) ───────────────────────────────
    case 'poster':      return signPreset({ sheetWIn: 24, sheetHIn: 36, cellWIn: 24, cellHIn: 36 });
    case 'banner':      return signPreset({ sheetWIn: 24, sheetHIn: 72, cellWIn: 24, cellHIn: 72 });
    case 'rollbanner':  return signPreset({ sheetWIn: 33, sheetHIn: 80, cellWIn: 33, cellHIn: 80 });
    case 'featherflag': return signPreset({ sheetWIn: 30, sheetHIn: 100, cellWIn: 30, cellHIn: 100 });
    case 'yardsign':    return signPreset({ sheetWIn: 24, sheetHIn: 18, cellWIn: 24, cellHIn: 18 });
    // ── Packaging (die flats) ───────────────────────────────────────────────
    case 'boxcarton':  return nupPreset({ sheetWIn: 11, sheetHIn: 17, cols: 1, rows: 1, cellWIn: 9, cellHIn: 14 });
    case 'presfolder': return nupPreset({ sheetWIn: 11, sheetHIn: 17, cols: 1, rows: 1, cellWIn: 9, cellHIn: 12 });
    // ── Books / magazines (saddle or perfect-bound signatures) ──────────────
    case 'magazine': return bookletPreset({ sheetWIn: 16.54, sheetHIn: 11.69, signatureSheets: 4 });
    case 'catalog':  return bookletPreset({ sheetWIn: 16, sheetHIn: 8 });
    case 'program':  return bookletPreset({ sheetWIn: 11.69, sheetHIn: 8.27 });
    case 'notebook': return bookletPreset({ sheetWIn: 11.69, sheetHIn: 8.27 });
    case 'hymnal':   return bookletPreset({ sheetWIn: 11.69, sheetHIn: 8.27, signatureSheets: 4 });
    case 'nupbook':
      return { nUp: 4, sheetWIn: 11, sheetHIn: 17, marginIn: 0.2, gutterIn: 0, creepIn: 0, rtl: false, signatureSheets: 4, ...MARKS };
    case 'shuffle': return { pattern: 'all' };
    case 'rotate': return { angle: 90, pages: 'all' };
    case 'flip': return { dir: 'h', pages: 'all' };
    case 'crop': return { top: 0, right: 0, bottom: 0, left: 0, pages: 'all' };
    case 'resize': return { mode: 'fit', scalePct: 100, targetWIn: 8.27, targetHIn: 11.69, pages: 'all' };
    case 'split':
      /* Split the OUTPUT at download: one file per page by default. The old
         default was an empty ranges box, and with nothing typed the step did
         nothing — Download handed over the whole PDF ("it should split the
         pages"). The parts come down as ONE zip: a browser blocks a burst of
         separate downloads after the first. */
      return { mode: 'each', every: 2, ranges: '' };
    case 'merge': return { files: [] };
    case 'overlay': return { stamp: null, stampName: '', opacity: 1, mode: 'center' };
    case 'distort': return { factorPct: 100, direction: 'circ', pages: 'all' };
    case 'bleed': return { bleedIn: 0.125 };
    case 'headerfooter': return { header: '', footer: '', fontSizePt: 9, marginPt: 18, align: 'center' };
    case 'colorbar':
      return {
        location: 'top', marginAlongIn: 0.25, marginAcrossIn: 0.25, pages: 'all',
        sizeIn: 0.25, colors: true, spotColors: true,
        shapes: { solid: true, diagonal: true, tint: true, rings: true, starburst: true, target: true },
        repeat: true, layer: '',
      };
    case 'cuttermarks':
      return {
        cutTypes: ['thru'], shape: 'circle', sizeIn: 0.25, placement: 'inside', refBox: 'media',
        marginIn: 0.25, cornersAndEdges: false, keySlot: 1, keyDistIn: 2, layer: 'Regmark',
        pages: 'all', addDielines: false, removeArtwork: false,
      };
    case 'regmarks':
      return {
        cutTypes: [], shape: 'circle', sizeIn: 0.2, placement: 'inside', refBox: 'media',
        marginIn: 0.2, cornersAndEdges: true, keySlot: -1, keyDistIn: 2, layer: '',
        pages: 'all', addDielines: false, removeArtwork: false,
      };
    case 'slugline': return { text: '[file-name] · [date] · [page-count]pp', position: 'bottom', fontSizePt: 7 };
    case 'foldmarks': return { scheme: 'half', orientation: 'vertical', edge: 'both', style: 'dashed', pages: 'all' };
    case 'collating': return { edge: 'left', pagesPerSig: 16 };
    case 'omr': return { edge: 'left', encoding: 'binary', program: 1, bitCount: 8, pages: 'all' };
    case 'gathering': return { edge: 'bottom' };
    case 'laymarks': return { markType: 'arrow', edges: 'both', gripperEdge: 'bottom', sideGuideSide: 'left', pages: 'all' };
    case 'watermark': return { text: 'PROOF', opacity: 0.16, angleDeg: 45, fontSizePt: 96 };
    case 'pagenumbers': return { position: 'bottom-center', startAt: 1, prefix: '', suffix: '', fontSizePt: 10, marginPt: 24 };
    case 'preflight': case 'datamerge': return {};
  }
}

export function makeStep(type: StepType): WorkflowStep {
  return { id: makeStepId(), type, enabled: true, collapsed: false, s: defaultSettings(type) };
}

// ── Pipeline ─────────────────────────────────────────────────────────────────

function bookletOpts(s: StepSettings) {
  return {
    rtl: !!s.rtl, marginIn: s.marginIn, marginTopIn: s.marginTopIn, gutterIn: s.gutterIn,
    creepIn: s.creepIn, creepOutward: s.creepOutward !== false, centerOutput: !!s.centerOutput,
    addMarks: !!s.addMarks, centerMarks: !!s.centerMarks, markLenIn: s.markLenIn,
    markOffIn: s.markOffIn, markWeightPt: s.markWeightPt,
    fourColorBlack: !!s.fourColorBlack, knockout: !!s.knockout,
    signatureSheets: s.signatureSheets || 0, fillLastSaddle: s.fillLastSaddle !== false,
    sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn,
    autoscale: s.autoscale !== false, preserveAspect: s.preserveAspect !== false,
    bleedIn: s.bleedMode === 'fixed' ? s.bleedIn : 0, bleedFromDoc: s.bleedMode === 'doc',
    keepSpineBleed: !!s.keepSpineBleed,   // default false → drop inner bleed at the fold
    fitSheetToSpread: !!s.fitSheetToSpread,
    rotatePages: !!s.rotatePages,
  };
}
/* The gang tools whose typed card size IS the product: the art fills that
   size (stretch) unless the step chooses otherwise, and a doc-bleed PDF's trim
   is scaled onto it. The owner selected 2.5 x 3.5 landscape, got the right
   height and the wrong width — the app-wide CONTAIN default had kept the
   art's own proportions inside the card. Folded pieces, signage, art prints
   and the free grid keep CONTAIN: there the art is a whole layout or a photo
   and distorting it is worse than a margin. */
export const CARD_SIZE_TOOLS = new Set<StepType>([
  'cards', 'trading', 'bookmark', 'flyer', 'indexcard', 'business', 'postcard', 'rackcard', 'hangtag',
  'label', 'namebadge', 'ticket', 'coupon', 'placecard', 'greeting', 'doorhanger', 'coaster', 'contact', 'compslip',
]);
export function cellIsTarget(s: StepSettings, type?: StepType): boolean {
  return !!type && CARD_SIZE_TOOLS.has(type) && (s.cellWIn ?? 0) > 0 && (s.cellHIn ?? 0) > 0;
}
/** The fit an N-up step runs with: what it stores, else STRETCH for a card tool
 *  with a card size, else CONTAIN. The panel shows this same value. */
export function effectiveFit(s: StepSettings, type?: StepType): 'contain' | 'cover' | 'stretch' {
  const f = s.fit as 'contain' | 'cover' | 'stretch' | undefined;
  return f ?? (cellIsTarget(s, type) ? 'stretch' : 'contain');
}

function nupOpts(s: StepSettings, type?: StepType) {
  return {
    fitTrimToCell: cellIsTarget(s, type),
    cols: s.cols, rows: s.rows, sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn,
    cellWIn: s.cellWIn || undefined, cellHIn: s.cellHIn || undefined,
    autoOrient: s.autoOrient !== false,   // orient the cell to the artwork by default
    duplexFlip: s.duplexFlip, rtl: !!s.rtl,
    marginIn: s.marginIn, gutterIn: s.gutterIn, gutterYIn: s.gutterYIn,
    repeatFirst: s.order === 'repeat', cutStack: s.order === 'cutstack', snake: !!s.snake,
    duplex: !!s.duplex, addMarks: !!s.addMarks, markLenIn: s.markLenIn, markOffIn: s.markOffIn,
    centerMarks: !!s.centerMarks, markWeightPt: s.markWeightPt,
    bleedIn: s.bleedMode === 'fixed' ? s.bleedIn : 0,
    /* 'doc' means the pages carry their own bleed: crop each to its TrimBox so
       the TRIM lands 1:1 in the cell. This flag was being DROPPED here — only
       the fixed-bleed number was forwarded — so a bleed page was contained into
       a trim cell and the whole book came out 3.6% small. */
    bleedFromDoc: s.bleedMode === 'doc',
    fit: effectiveFit(s, type), imageZoom: s.imageZoom, imageOffsetX: s.imageOffsetX, imageOffsetY: s.imageOffsetY,
    // The crop dialog stores per-image {fit,zoom,offsetX,offsetY}; map it to the
    // engine's {fit,imageZoom,imageOffsetX,imageOffsetY} shape.
    perImage: s.perImage
      ? Object.fromEntries(Object.entries(s.perImage as Record<string, { fit?: 'cover' | 'contain' | 'stretch'; zoom?: number; offsetX?: number; offsetY?: number }>)
          .map(([k, v]) => [k, { fit: v.fit, imageZoom: v.zoom, imageOffsetX: v.offsetX, imageOffsetY: v.offsetY }])) as Record<number, { fit?: 'cover' | 'contain' | 'stretch'; imageZoom?: number; imageOffsetX?: number; imageOffsetY?: number }>
      : undefined,
  };
}

// Map a step's settings onto the replicateFill engine options. N-up tools store
// the gutter as gutterIn/gutterYIn; the dedicated Replicate tool uses
// gutterXIn/gutterYIn — accept whichever is present.
function replicateOpts(s: StepSettings) {
  return {
    // Replicate fills the SELECTED sheet with as many copies as safely fit,
    // and tiles the image at its OWN NATIVE SIZE (no cellWIn/cellHIn passed).
    // Respecting the image size is the whole point — fixed card sizes are the
    // job of the normal N-up tools instead.
    sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn, page: s.page ?? 1,
    // Butt-cut work shares one cut between neighbors, so it needs no gutter —
    // forcing one throws away a whole row. See fit/types.ts.
    buttCut: !!s.buttCut,
    marginIn: s.marginIn,
    gutterXIn: s.gutterXIn ?? s.gutterIn ?? 0,
    gutterYIn: s.gutterYIn ?? s.gutterIn ?? 0,
    fit: (s.fit ?? 'contain') as 'contain' | 'cover' | 'stretch',
    // Only used when the art is too big to gang natively (see replicateFill).
    fallbackCellWIn: s.cellWIn || undefined, fallbackCellHIn: s.cellHIn || undefined,
    extras: ((s.extras ?? []) as { bytes: Uint8Array; page?: number; qty?: number }[])
      .filter((e) => e && e.bytes),
    addMarks: !!s.addMarks, markLenIn: s.markLenIn, markOffIn: s.markOffIn,
    centerMarks: !!s.centerMarks, markWeightPt: s.markWeightPt,
    // Same semantics as nupOpts: only a FIXED bleed insets the marks to trim.
    bleedIn: s.bleedMode === 'fixed' ? (s.bleedIn ?? 0) : 0,
  };
}

// Insert file B into the pipeline document at a position (or every N pages).
async function mergeInsert(a: Uint8Array, bFile: Uint8Array, s: StepSettings): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(a, { ignoreEncryption: true });
  const ins = await PDFDocument.load(bFile.slice(), { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const aPages = await out.copyPages(doc, doc.getPageIndices());
  const bPages = await out.copyPages(ins, ins.getPageIndices());
  const every = s.mode === 'everyN' ? Math.max(1, Math.round(s.everyN)) : 0;
  const at = Math.max(1, Math.round(s.position));
  const pushB = () => bPages.forEach((p) => out.addPage(p));
  if (!every && at <= 1) pushB();
  aPages.forEach((p, i) => {
    if (!every && i + 1 === at && at > 1) pushB();
    out.addPage(p);
    if (every && (i + 1) % every === 0) pushB();
  });
  if (!every && at > aPages.length) pushB();
  return out.save();
}

/** Divinity Calendar engine options from the step (shared with the panel's cover download). */
export function calendarOpts(s: StepSettings, withCover: boolean): import('@/lib/imposition-toolkit/divinity-calendar').DivinityCalendarOptions {
  const sheets: Record<string, [number, number] | null> = { '12x18': [12, 18], '13x19': [13, 19], '11x17': [11, 17], flat: null };
  const sh = sheets[s.sheet ?? '12x18'] ?? [12, 18];
  const cover = s.cover as { bytes?: Uint8Array } | null;
  return {
    mode: s.mode === 'flat' ? 'flat' : 'fiery',
    coverFrom: (['file4', 'file2', 'upload', 'none'] as const).find((v) => v === s.coverFrom) ?? 'file4',
    trimWIn: s.trimWIn ?? 10.25, trimHIn: s.trimHIn ?? 8.5, bleedIn: s.bleedIn ?? 0.125,
    sheetWIn: sh ? sh[0] : null, sheetHIn: sh ? sh[1] : null, flip: s.flip === 'short' ? 'short' : 'long',
    cover: withCover && s.coverFrom === 'upload' && cover?.bytes ? cover.bytes : null,
    addMarks: s.addMarks !== false, foldTicks: s.foldTicks !== false,
    markLenIn: s.markLenIn ?? 0.43, markOffIn: s.markOffIn ?? 0.125, markWeightPt: s.markWeightPt ?? 0.25,
  };
}

// Map the 4-corner braille position choice onto engine x/y (1" inset).
function braillePos(pos: string): { xPt?: number; yPt?: number } {
  // The engine anchors at top-left; corners other than tl need page size, which
  // it resolves internally when x/y are omitted — bottom-left default there.
  if (pos === 'tl') return { xPt: 72, yPt: 72 };
  return {};
}

// Runs every enabled step. `split` and `preflight` are pass-through here — the
// export path handles split's multi-file output separately. Encryption only
// applies on export (`forExport`) so the live preview can still rasterize.
export async function runPipeline(bytes: Uint8Array, steps: WorkflowStep[], forExport = false): Promise<Uint8Array> {
  let b = bytes;
  for (const step of steps) {
    if (!step.enabled) continue;
    const s = step.s;
    if (step.type === 'pdftools' && s.op === 'encrypt' && !forExport) continue;
    switch (step.type) {
      case 'booklet': case 'comic': case 'magazine': case 'catalog': case 'program': case 'notebook': case 'hymnal':
        b = await imposeBooklet(b, bookletOpts(s)); break;
      case 'fierybooklet':
        // Fiery bleed is always 1/8".
        b = await fieryBooklet(b, {
          bleedIn: 0.125, bleedFromDoc: false,
          rtl: !!s.rtl, coverIsPage1: s.coverIsPage1 !== false, setTrimBox: s.setTrimBox !== false,
        }); break;
      case 'fieryserial': {
        // Same spine-bleed trim as Fiery Booklet. The per-copy numbering happens
        // at export (one file per serial number) — see runSerial(). For the live
        // PREVIEW only, stamp the first number so the corner is visible.
        b = await fieryBooklet(b, {
          bleedIn: 0.125, bleedFromDoc: false,
          rtl: !!s.rtl, coverIsPage1: s.coverIsPage1 !== false, setTrimBox: s.setTrimBox !== false,
        });
        if (!forExport) {
          b = await stampSerialNumber(b, {
            text: serialLabel(s.template, Math.max(1, Math.round(s.start ?? 1)), Math.max(1, Math.round(s.total ?? 1))),
            page: 1, insetRightIn: s.insetRightIn ?? 0.75, insetBottomIn: s.insetBottomIn ?? 0.75,
            fontSizePt: s.fontSizePt ?? 12, bold: s.bold !== false,
          });
        }
        break;
      }
      case 'zine': b = await imposeFoldZine(b, {
        format: s.format, sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn,
        flipBackCover: !!s.flipBackCover, signatureSheets: s.signatureSheets || 0,
        guides: s.guides ?? {}, guideWeights: s.guideWeights,
      }); break;
      case 'customimpose': {
        const cells = (s.cells ?? []) as { page: number; rot: 0 | 90 | 180 | 270 }[];
        const perSheet = Math.max(1, ...cells.map((c) => c.page || 0));
        const info = await getPdfInfo(b);
        const numSheets = Math.max(1, Math.ceil(info.count / perSheet));
        const sheets: (CustomCell | null)[][] = Array.from({ length: numSheets }, (_, sh) =>
          cells.map((c) => (c.page ? { page: sh * perSheet + c.page, rotation: c.rot } : null)));
        b = await imposeCustomGrid(b, {
          cols: s.cols, rows: s.rows, sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn,
          marginIn: s.marginIn, gutterIn: s.gutterIn, sheets, addMarks: !!s.addMarks,
        });
        break;
      }
      case 'perfectbound': {
        // STRUCTURAL to this tool — never read from stored settings:
        //  * cut-and-stack ordering (pile n = cellIdx*numSheets + sheet)
        //  * duplex, so a leaf is page N front / page N+1 back
        //  * as many up as SAFELY fit the sheet once marks and bleed are
        //    reserved. A stale 1x1 (or an old sheet size) must never quietly
        //    turn a book block into one page per sheet.
        const o = nupOpts(s);
        const g = computeNUpGrid({ ...o, cols: 99, rows: 99 });
        b = await imposeNUp(b, { ...o, cols: g.cols, rows: g.rows, cutStack: true, repeatFirst: false, duplex: true });
        break;
      }
      case 'cards': case 'grid': case 'cutstack':
      case 'trading': case 'bookmark': case 'flyer': case 'indexcard': case 'prooflabel':
      case 'business': case 'postcard': case 'rackcard': case 'hangtag': case 'label':
      case 'namebadge': case 'ticket': case 'coupon': case 'placecard': case 'greeting':
      case 'doorhanger': case 'envelope': case 'coaster': case 'contact': case 'compslip':
      case 'trifold': case 'zfold': case 'gatefold': case 'menu':
      case 'poster': case 'banner': case 'rollbanner': case 'featherflag': case 'yardsign':
      case 'boxcarton': case 'presfolder':
        // Art exported from a template sits on a full-size sheet; crop to the
        // artwork first so the gang places the design, not the empty paper.
        if (s.trimArt) b = await trimToArtwork(b, { page: s.page ?? 1 });
        // Single-sheet gang tools can opt into Replicate (auto-sized sheet +
        // copies + extra art); otherwise the normal fixed-sheet N-up runs.
        b = s.replicate ? await replicateFill(b, replicateOpts(s)) : await imposeNUp(b, nupOpts(s, step.type)); break;
      case 'artprint':
        // Art print sizes INCLUDE the 0.125" bleed by shop spec, ALWAYS — force
        // the fixed bleed here so cut marks sit at the trim even on steps whose
        // stored settings predate the bleedMode fix (step settings persist from
        // when the step was created; a stale 'doc' mode passed bleed 0 and put
        // the marks on the art's outer edge).
        b = s.replicate
          ? await replicateFill(b, { ...replicateOpts(s), bleedIn: 0.125 })
          : await imposeNUp(b, { ...nupOpts(s), bleedIn: 0.125 });
        break;
      case 'replicate': b = await replicateFill(b, replicateOpts(s)); break;
      case 'pbcover': b = await imposePerfectCover(b, {
        front: s.front?.bytes ? { bytes: s.front.bytes } : null,
        back: s.back?.bytes ? { bytes: s.back.bytes } : null,
        spineArt: s.spineArt?.bytes ? { bytes: s.spineArt.bytes } : null,
        insideFront: s.insideFront?.bytes ? { bytes: s.insideFront.bytes } : null,
        insideBack: s.insideBack?.bytes ? { bytes: s.insideBack.bytes } : null,
        insidePage: s.insidePage, mirrorInside: s.mirrorInside !== false,
        spineGlueClearIn: s.spineGlueClearIn ?? 0, trimSpineBleed: s.trimSpineBleed !== false, spineHasBleed: !!s.spineHasBleed, spineFromArt: s.spineFromArt !== false,
        trimWIn: s.trimWIn ?? 6, trimHIn: s.trimHIn ?? 9, pages: s.pages ?? 0,
        caliperPerPageIn: s.caliperPerPageIn ?? 0.0025, coverAllowanceIn: s.coverAllowanceIn ?? 0,
        bleedIn: s.bleedIn ?? 0.125, frontPage: s.frontPage ?? 1, backPage: s.backPage ?? 2,
        spineText: s.spineText || undefined, addMarks: s.addMarks !== false,
        markLenIn: s.markLenIn, markOffIn: s.markOffIn, markWeightPt: s.markWeightPt,
        hingeIn: s.hingeIn ?? 6 / 25.4,
        /* 0/absent is a deliberate choice in the panel ("Cover size"), so it is
           passed through as-is rather than defaulted here — otherwise the panel
           could not turn the sheet off. New steps get 11x17 above. */
        mediaWIn: s.mediaWIn ?? 0, mediaHIn: s.mediaHIn ?? 0, mediaOrient: s.mediaOrient ?? 'auto',
        creaseLabels: s.creaseLabels !== false, creaseLabelPt: s.creaseLabelPt ?? 4,
      }); break;
      case 'a4bizcards': {
        const { imposeBusinessCards } = await import('@/lib/imposition-toolkit/impose');
        const art = (v: { bytes?: Uint8Array } | null | undefined) => (v?.bytes ? v.bytes : null);
        b = await imposeBusinessCards(b, {
          sheet: ['a4', 'a3', 'letter', 'tabloid'].includes(s.sheet) ? s.sheet : 'a4',
          front: art(s.front), back: art(s.back),
          page: s.page ?? 1, backPage: s.backPage ?? 2, backs: s.backs !== false,
          spinBacks: !!s.spinBacks,
          marginXMm: s.marginXMm, marginTopMm: s.marginTopMm,
          gutterXMm: s.gutterXMm, gutterYMm: s.gutterYMm, cardWMm: s.cardWMm,
          regMark: s.regMark !== false, regMarkInsetMm: s.regMarkInsetMm,
          addMarks: s.addMarks !== false, showCuts: !!s.showCuts,
        });
        break;
      }
      case 'divinitycards': {
        const { imposeDivinityCards } = await import('@/lib/imposition-toolkit/impose');
        b = await imposeDivinityCards(b, {
          /* 'letterreg' (the Letter Test) was promoted to 'letter'; a saved job
             that still says it falls through to Letter here. */
          sheet: ['letter', 'tabloid', 'a4', 'a3'].includes(s.sheet) ? s.sheet : 'letter',
          page: s.page ?? 1,
          backPage: s.backPage ?? 2, backs: s.backs !== false,
          flip: s.flip === 'short' ? 'short' : 'long',
          spinBacks: !!s.spinBacks,
          marginXMm: s.marginXMm, marginTopMm: s.marginTopMm,
          gutterXMm: s.gutterXMm,
          gutterEMm: s.gutterEMm, gutterFMm: s.gutterFMm, gutterGMm: s.gutterGMm,
          blackBg: !!s.blackBg,
          regMarks: s.regMarks, regShape: s.regShape,
          regSizeMm: s.regSizeMm, regInsetMm: s.regInsetMm,
          regEdge: s.regEdge, regBarLenMm: s.regBarLenMm, regBarDepthMm: s.regBarDepthMm,
          addMarks: s.addMarks !== false,
        });
        break;
      }
      case 'divinitypens': {
        // Self-contained like the box: builds from the step's own text and
        // logo and ignores the pipeline input.
        const { imposeDivinityPens } = await import('@/lib/imposition-toolkit/pens');
        const img = s.image as { bytes?: Uint8Array; name?: string } | null;
        b = (await imposeDivinityPens({
          jig: s.jig ?? {}, text: s.text ?? '', perPen: !!s.perPen, font: s.font ?? 'Helvetica-Bold',
          color: s.color ?? '#ffffff', sizePt: s.sizePt ?? 0,
          image: img?.bytes ? { bytes: img.bytes, name: img.name } : null,
          imagePos: s.imagePos ?? 'left', imageFrac: s.imageFrac ?? 0.3,
          readToward: s.readToward ?? 'tip', align: s.align ?? 'center', turnB: s.turnB !== false,
          whiteUnder: s.whiteUnder !== false, testGrid: !!s.testGrid,
          bed: s.bed ?? null,
        })).bytes;
        break;
      }
      case 'divinitylighters': {
        // Self-contained like the pens: builds from the step's own art and text.
        const { imposeDivinityLighters } = await import('@/lib/imposition-toolkit/lighters');
        const img = s.image as { bytes?: Uint8Array; name?: string } | null;
        b = (await imposeDivinityLighters({
          spec: s.spec ?? {}, image: img?.bytes ? { bytes: img.bytes, name: img.name } : null,
          fit: s.fit === 'contain' ? 'contain' : 'cover', text: s.text ?? '', perFace: !!s.perFace,
          font: s.font ?? 'Helvetica-Bold', color: s.color ?? '#ffffff', sizePt: s.sizePt ?? 0,
          textPos: s.textPos ?? 'bottom', textVertical: !!s.textVertical, fillColor: s.fillColor ?? null,
          whiteUnder: s.whiteUnder !== false, testGrid: !!s.testGrid, bed: s.bed ?? null,
        })).bytes;
        break;
      }
      case 'divinitystickers': break;   // pass-through: the TIFF is built by the panel's Download
      case 'flatten': {
        const { flattenPdf } = await import('@/lib/imposition-toolkit/flatten');
        /* The PREVIEW re-renders on every change, so it flattens at screen
           resolution; the EXPORT renders at the file resolution chosen. */
        b = await flattenPdf(b, {
          dpi: forExport ? (s.dpi ?? 300) : Math.min(s.dpi ?? 300, 72),
          format: s.format === 'png' ? 'png' : 'jpeg', quality: s.quality ?? 92,
        });
        break;
      }
      case 'mediafix': {
        const { imposeOnMedia } = await import('@/lib/imposition-toolkit/impose');
        b = (await imposeOnMedia(b, {
          mediaWIn: s.mediaWIn ?? 11, mediaHIn: s.mediaHIn ?? 17,
          orient: s.orient ?? 'auto', rotateArt: !!s.rotateArt,
          shrinkOversize: !!s.shrinkOversize, centerArt: !!s.centerArt,
          alignX: s.alignX ?? 'center', alignY: s.alignY ?? 'center',
        })).bytes;
        break;
      }
      case 'pdfrepair': {
        // Layout untouched: boxes restated, preview added, written the
        // conservative way. See pdf-finish.ts for what each part is for.
        const { finalizePdfForExport } = await import('@/lib/imposition-toolkit/pdf-finish');
        b = await finalizePdfForExport(b, {
          creator: 'ImpositionPDF',
          /* Thumbnails cost one render per page. The PREVIEW does not show them
             and re-renders on every settings change, so only the export builds
             them — the box normalization, which is what the preview would show,
             runs either way. */
          noThumbnails: s.thumbnails === false || !forExport,
          thumbPx: s.thumbPx ?? 128, maxThumbPages: s.maxThumbPages ?? 32,
        });
        break;
      }
      case 'removebg': b = await removeBackground(b, {
        page: s.page ?? 1, dpi: s.dpi ?? 300, featherPx: s.featherPx ?? 1,
      }); break;
      case 'divinitybox': {
        // Self-contained: builds the box flat from the four uploaded panels and
        // ignores the pipeline input entirely.
        const art = (v: { bytes?: Uint8Array } | null | undefined) => (v?.bytes ? { bytes: v.bytes } : null);
        b = await imposeDivinityBox({
          // A job saved before the folded workflow has no `layout`: it runs
          // folded too — the shop no longer prints the flat.
          layout: s.layout === 'flat' ? 'flat' : 'folded', sideBleed: s.sideBleed !== false,
          a: art(s.a), b: art(s.b), c: art(s.c), d: art(s.d),
          fit: (s.fit ?? 'cover') as 'cover' | 'contain' | 'stretch',
          whiteUnder: s.whiteUnder !== false, varnish: !!s.varnish, foldMarks: s.foldMarks !== false,
          /* The W1/V1 plates come from the full compositor (renders, knockout,
             subject segmentation) — export only; the live preview skips them.
             Same knockout settings as the TIFF so the plates agree. */
          spotPlates: forExport,
          knockoutBlack: s.knockoutBlack !== false, knockoutMinAreaFrac: s.knockoutMinAreaFrac ?? 0.02,
          protectSubject: s.protectSubject !== false, whiteBg: s.whiteBg ?? {},
        });
        break;
      }
      case 'nupbook': b = await imposeNUpBook(b, {
        nUp: s.nUp, sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn, marginIn: s.marginIn,
        gutterIn: s.gutterIn, creepIn: s.creepIn, rtl: !!s.rtl, signatureSheets: s.signatureSheets,
        addMarks: !!s.addMarks, markLenIn: s.markLenIn, markOffIn: s.markOffIn,
      }); break;
      case 'gangsheet': {
        const files = (s.files ?? []) as { bytes: Uint8Array }[];
        const jobs = ((s.jobs ?? []) as GangJob[]).filter((j) => j.qty > 0);
        if (jobs.length) {
          b = await imposeGangJobs([b, ...files.map((f) => f.bytes)], jobs, {
            sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn,
            marginTopIn: s.marginTopIn, marginLeftIn: s.marginLeftIn,
            marginRightIn: s.marginRightIn, marginBottomIn: s.marginBottomIn,
            gutterIn: s.gutterIn, addMarks: !!s.addMarks,
            markLenIn: s.markLenIn, markOffIn: s.markOffIn,
            centerMarks: !!s.centerMarks, markWeightPt: s.markWeightPt,
          });
        }
        break;
      }
      case 'pdftools': {
        if (s.op === 'optimize') b = await optimizePdf(b, { objectStreams: s.useObjectStreams !== false, removeUnused: s.removeUnused !== false });
        else if (s.op === 'linearize') b = await (await import('./wasm-engines')).linearizePdf(b);
        else if (s.op === 'encrypt') {
          if (s.userPassword?.trim()) b = await (await import('./wasm-engines')).encryptPdfAes(b, s.userPassword, s.ownerPassword);
        } else if (s.op === 'decrypt') {
          b = s.password?.trim()
            ? await (await import('./wasm-engines')).decryptPdfWithPassword(b, s.password)
            : await decryptPdf(b);
        } else b = await repairPdf(b, { reserialize: true, stripMetadata: !!s.stripMetadata, removeAnnotations: !!s.removeAnnotations, removeJavaScript: !!s.removeJavaScript });
        break;
      }
      case 'layers': {
        const states = ((s.states ?? []) as LayerState[]).filter((st2) => st2.state !== 'default');
        if (states.length) b = await setLayers(b, s.states as LayerState[]);
        break;
      }
      case 'stickers': b = await nestPdf(b, {
        sheetWIn: s.sheetWIn, sheetHIn: s.sheetHIn, roll: !!s.roll, paddingIn: s.paddingIn,
        marginIn: Math.max(s.marginTopIn, s.marginLeftIn, s.marginRightIn, s.marginBottomIn),
        allowRotate: !!s.allowRotate, copies: s.copies ?? 1, fillSheet: !!s.fillSheet,
      }); break;
      case 'calendar': b = await imposeCalendar(b, {
        halfSheet: !!s.halfSheet, rotateBack: !!s.rotateBack,
        addMarks: !!s.addMarks, markLenIn: s.markLenIn, markOffIn: s.markOffIn,
        centerMarks: !!s.centerMarks, markWeightPt: s.markWeightPt,
      }); break;
      case 'insertpages': if (s.file) b = await mergeInsert(b, s.file, s); break;
      case 'divinitycalendar': {
        // The pipeline carries the INTERIOR; the cover PDF is the panel's own download.
        const { imposeDivinityCalendar } = await import('@/lib/imposition-toolkit/divinity-calendar');
        b = (await imposeDivinityCalendar(b, calendarOpts(s, false))).interior;
        break;
      }
      case 'artprinttc': {
        const { artPrintToCard } = await import('@/lib/imposition-toolkit/art-print-to-card');
        b = (await artPrintToCard(b, {
          artWIn: s.artWIn ?? 11, artHIn: s.artHIn ?? 17, cardWIn: s.cardWIn ?? 2.5, cardHIn: s.cardHIn ?? 3.5,
          bleedIn: s.bleedIn ?? 0.125, fit: s.fit === 'contain' || s.fit === 'stretch' ? s.fit : 'cover', autoRotate: s.autoRotate !== false,
        })).bytes;
        break;
      }
      case 'replacepages': {
        const items = (Array.isArray(s.items) ? s.items : []) as { page: number; file: Uint8Array | null; srcPage?: number; whole?: boolean }[];
        const reps = items.filter((it) => it.file?.length).map((it) => ({ page: it.page, file: it.file!, srcPage: it.srcPage, whole: !!it.whole }));
        if (reps.length) { const { replacePages } = await import('@/lib/imposition-toolkit/replace-pages'); b = (await replacePages(b, reps)).bytes; }
        break;
      }
      case 'mix': if (s.second) b = await mixPdfs(b, s.second, !!s.reverseB); break;
      case 'nudge': b = await nudgePdf(b, { dxIn: s.dxIn, dyIn: s.dyIn, rotateDeg: s.rotateDeg, pages: s.pages }); break;
      case 'backdrop': if (s.file) b = await addBackdropFile(b, s.file, {
        offsetXPt: s.offsetXPt, offsetYPt: s.offsetYPt, scalePct: s.scalePct,
        opacity: (s.opacity ?? 100) / 100, repeat: s.repeat !== false, pages: s.pages,
      }); break;
      case 'coloreffects': b = await applyColorEffects(b, {
        brightness: s.brightness, contrast: s.contrast, saturation: s.saturation,
        grayscale: s.grayscale, warmTone: s.warmTone, invert: s.invert,
        hueRotate: s.hueRotate, dpi: s.dpi, pages: s.pages,
      }); break;
      case 'colormanage': {
        if (s.icc && s.convert) {
          // Real LittleCMS proofing transform through the uploaded ICC profile.
          b = await (await import('./wasm-engines')).applyIccColorManagement(b, s.icc as Uint8Array, {
            intent: s.intent, dpi: s.dpi, gamutWarning: !!s.gamutWarning,
            blackPointComp: s.blackPointComp !== false, pages: s.pages,
          });
        } else {
          b = await applyColorManagement(b, {
            sourceProfile: s.sourceProfile, destProfile: s.destProfile, intent: s.intent,
            dpi: s.dpi, convert: !!s.convert, gamutWarning: !!s.gamutWarning, pages: s.pages,
          });
        }
        break;
      }
      case 'barcode': b = await addBarcodeStamp(b, {
        text: s.text || ' ', symbology: s.symbology, scale: s.scale, quietZone: s.quietZone,
        barHeightMm: s.barHeightMm, position: s.position, marginPt: s.marginPt,
        xOffsetPt: s.xOffsetPt, yOffsetPt: s.yOffsetPt, rotationDeg: s.rotationDeg,
        transparent: !!s.transparent, showText: !!s.showText, pages: s.pages,
      }); break;
      case 'dimensions': b = await addDimensions(b); break;
      case 'whitevarnish': b = await addWhiteVarnish(b, {
        spotName: s.spotName || (s.layerType === 'varnish' ? 'Varnish' : 'White'),
        coverage: s.coverage, tint: s.tint, under: s.layerType === 'white', pages: s.pages,
      }); break;
      case 'pdfx': {
        const { exportPdfX } = await import('@/lib/imposition-toolkit/pdfx');
        // Use the uploaded profile if any, else the bundled generic CMYK one.
        let icc = s.icc as Uint8Array | null;
        if (!icc || s.iccSource !== 'upload') {
          const res = await fetch('/icc/generic-cmyk.icc');
          icc = new Uint8Array(await res.arrayBuffer());
        }
        b = await exportPdfX(b, {
          standard: s.standard === 'x-1a' ? 'x-1a' : 'x-4',
          icc, convertCmyk: !!s.convertCmyk, intent: s.intent, dpi: s.dpi,
          conditionName: s.iccSource === 'upload' ? (s.iccName || 'Custom CMYK') : 'Generic CMYK',
        });
        break;
      }
      case 'braille': if (s.text?.trim()) b = await addBraille(b, {
        text: s.text, dotDiaPt: s.dotDiaPt, pages: s.pages,
        ...(braillePos(s.position)),
      }); break;
      case 'shuffle': b = await shufflePages(b, s.pattern || 'all'); break;
      case 'rotate': b = await rotatePdf(b, s.angle, s.pages); break;
      case 'flip': b = await flipPdf(b, s.dir, s.pages); break;
      case 'crop': b = await cropPdf(b, { top: s.top, right: s.right, bottom: s.bottom, left: s.left }, s.pages); break;
      case 'resize': b = await resizePdf(b, { mode: s.mode, scalePct: s.scalePct, targetWIn: s.targetWIn, targetHIn: s.targetHIn }, s.pages); break;
      case 'merge': if (Array.isArray(s.files) && s.files.length) b = await mergePdfs([b, ...s.files.map((f: { bytes: Uint8Array }) => f.bytes)]); break;
      case 'overlay': if (s.stamp) b = await overlayPdf(b, s.stamp, { opacity: s.opacity, mode: s.mode }); break;
      case 'distort': b = await distortPdf(b, { factorPct: s.factorPct, direction: s.direction, pages: s.pages }); break;
      case 'bleed': b = await generateBleed(b, { bleedIn: s.bleedIn }); break;
      case 'headerfooter': b = await addHeaderFooter(b, { header: s.header, footer: s.footer, fontSizePt: s.fontSizePt, marginPt: s.marginPt, align: s.align }); break;
      case 'colorbar': b = await addPressColorBar(b, {
        location: s.location, marginAlongIn: s.marginAlongIn, marginAcrossIn: s.marginAcrossIn,
        pages: s.pages, sizeIn: s.sizeIn, colors: !!s.colors, spotColors: !!s.spotColors,
        shapes: s.shapes ?? {}, repeat: !!s.repeat, layer: s.layer,
      }); break;
      case 'cuttermarks': case 'regmarks': b = await addCutterMarks(b, {
        cutTypes: s.cutTypes ?? [], shape: s.shape, sizeIn: s.sizeIn, placement: s.placement,
        refBox: s.refBox, marginIn: s.marginIn, cornersAndEdges: !!s.cornersAndEdges,
        keySlot: s.keySlot, keyDistIn: s.keyDistIn, layer: s.layer, pages: s.pages,
        addDielines: !!s.addDielines, removeArtwork: !!s.removeArtwork,
      }); break;
      case 'slugline': b = await addJobSlug(b, { text: s.text, position: s.position, fontSizePt: s.fontSizePt, fileName: s.fileName }); break;
      case 'foldmarks': b = await addFoldMarks(b, { scheme: s.scheme, orientation: s.orientation, edge: s.edge, style: s.style, positions: s.positions, pages: s.pages }); break;
      case 'collating': b = await addCollatingMarks(b, { edge: s.edge, pagesPerSig: s.pagesPerSig }); break;
      case 'omr': b = await addOmrMarks(b, { edge: s.edge, encoding: s.encoding, program: s.program, bitCount: s.bitCount, pages: s.pages }); break;
      case 'gathering': b = await addGatheringMarks(b, { edge: s.edge }); break;
      case 'laymarks': b = await addLayMarks(b, { markType: s.markType, edges: s.edges, gripperEdge: s.gripperEdge, sideGuideSide: s.sideGuideSide, pages: s.pages }); break;
      case 'watermark': b = await addTextWatermark(b, { text: s.text, opacity: s.opacity, angleDeg: s.angleDeg, fontSizePt: s.fontSizePt }); break;
      case 'pagenumbers': b = await addPageNumbers(b, { position: s.position, startAt: s.startAt, prefix: s.prefix, suffix: s.suffix, fontSizePt: s.fontSizePt, marginPt: s.marginPt }); break;
      case 'split': case 'preflight': case 'datamerge': break;
    }
  }
  return b;
}

export function splitStep(steps: WorkflowStep[]): WorkflowStep | undefined {
  return steps.find((st) => st.enabled && st.type === 'split'
    && (st.s.mode === 'each' || st.s.mode === 'every' || (st.s.mode ?? 'ranges') === 'ranges' && st.s.ranges?.trim()));
}
/** The parts of a split step, named by the pages they hold. A step saved before
 *  modes existed (ranges only) still splits by its ranges. */
export async function runSplit(bytes: Uint8Array, step: WorkflowStep): Promise<SplitPart[]> {
  const mode: 'each' | 'every' | 'ranges' = step.s.mode === 'every' ? 'every' : step.s.mode === 'each' ? 'each' : 'ranges';
  return splitPdfParts(bytes, mode, { size: step.s.every ?? 2, ranges: step.s.ranges ?? '' });
}

// ── Fiery Serial Booklet: numbered edition output ────────────────────────────
// The export path calls this instead of a single download when a fieryserial
// step is enabled. `base` is the already-trimmed booklet (forExport pipeline,
// NOT yet numbered). We stamp page 1 with each serial number and hand the caller
// one file at a time via `onCopy`, so peak memory stays at ~one book — never a
// giant concatenated PDF that could exceed the browser's limits.
export function serialStep(steps: WorkflowStep[]): WorkflowStep | undefined {
  return steps.find((st) => st.enabled && st.type === 'fieryserial');
}
export function serialRange(s: StepSettings): { start: number; end: number; total: number } {
  const total = Math.max(1, Math.round(s.total ?? 1));
  const start = Math.min(total, Math.max(1, Math.round(s.start ?? 1)));
  const end = Math.min(total, Math.max(start, Math.round(s.end || total)));
  return { start, end, total };
}
export async function runSerial(
  base: Uint8Array,
  step: WorkflowStep,
  onCopy: (bytes: Uint8Array, n: number, total: number) => Promise<void> | void,
): Promise<void> {
  const s = step.s;
  const { start, end, total } = serialRange(s);
  for (let n = start; n <= end; n++) {
    const copy = await stampSerialNumber(base, {
      text: serialLabel(s.template, n, total), page: 1,
      insetRightIn: s.insetRightIn ?? 0.75, insetBottomIn: s.insetBottomIn ?? 0.75,
      fontSizePt: s.fontSizePt ?? 12, bold: s.bold !== false,
    });
    await onCopy(copy, n, total);
  }
}

// ── JDF ticket (CIP4 JDF 1.2, Cutting) ───────────────────────────────────────
// Mirrors the ticket the reference app emits: one Layout/Signature/Sheet per
// physical press sheet plus CuttingParams CutBlocks sized to the cut area.

export function buildJdf(opts: {
  fileName: string;
  sheets: { wPt: number; hPt: number }[];
  cutMarginPt: number;
  agentVersion?: string;
}): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const job = `Cut ${opts.fileName}`;
  const ts = new Date().toISOString().replace(/\.\d+Z$/, '');
  const fronts = opts.sheets.filter((_, i) => i % 2 === 0);
  const layouts: string[] = [], cuts: string[] = [], links: string[] = [];
  fronts.forEach((sh, i) => {
    const n = i + 1, sheetName = `Sheet${i * 2 + 1}`;
    layouts.push(
      `    <Layout ID="Layout${n}" Class="Parameter" Status="Available" PartIDKeys="SheetName">\n` +
      `      <Signature Name="Signature${n}">\n` +
      `        <Sheet Name="${sheetName}">\n` +
      `          <Surface Side="Front" SurfaceContentsBox="0 0 ${sh.wPt.toFixed(2)} ${sh.hPt.toFixed(2)}" />\n` +
      `        </Sheet>\n      </Signature>\n    </Layout>`);
    const m = opts.cutMarginPt;
    cuts.push(
      `    <CuttingParams ID="CuttingParams${n}" Class="Parameter" Status="Available" PartIDKeys="SheetName">\n` +
      `      <Part SheetName="${sheetName}" />\n` +
      `      <CutBlock BlockName="Block${n}" BlockSize="${(sh.wPt - 2 * m).toFixed(4)} ${(sh.hPt - 2 * m).toFixed(2)}" BlockTrf="1 0 0 1 ${m.toFixed(1)} ${m.toFixed(1)}" BlockType="CutBlock" />\n` +
      `    </CuttingParams>`);
    links.push(`    <CuttingParamsLink rRef="CuttingParams${n}" Usage="Input" />`);
  });
  fronts.forEach((_, i) => links.push(`    <LayoutLink rRef="Layout${i + 1}" Usage="Input" />`));
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<JDF ID="${esc(job)}" xmlns="http://www.CIP4.org/JDFSchema_1_1" Version="1.2" Type="Cutting" Status="Waiting" JobID="${esc(job)}" JobPartID="CutOnly_Sheets">\n` +
    `  <AuditPool>\n    <Created AgentName="ImpositionPDF" AgentVersion="${opts.agentVersion ?? '1.0'}" TimeStamp="${ts}" />\n  </AuditPool>\n` +
    `  <ResourcePool>\n${layouts.join('\n')}\n${cuts.join('\n')}\n  </ResourcePool>\n` +
    `  <ResourceLinkPool>\n${links.join('\n')}\n  </ResourceLinkPool>\n` +
    `</JDF>\n`;
}

// ── Output naming ────────────────────────────────────────────────────────────

export interface NamingCtx { fileName: string; tool: string; pages: number; paperSize: string; custom: string; }

export function resolveName(template: string, ctx: NamingCtx): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const map: Record<string, string> = {
    fileName: ctx.fileName.replace(/\.pdf$/i, ''),
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}${pad(now.getMinutes())}`,
    tool: ctx.tool, pages: String(ctx.pages), paperSize: ctx.paperSize, custom: ctx.custom,
  };
  const out = template.replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k]! : m))
    .replace(/[\\/:*?"<>|]/g, '-').trim();
  return (out || 'output') + '.pdf';
}

// ── Persistence ──────────────────────────────────────────────────────────────

export interface SavedWorkflow { name: string; savedAt: number; steps: Array<{ type: StepType; s: StepSettings }>; }
const WF_KEY = 'pp_workflows';

// Strip runtime byte buffers (merge/overlay attachments) before serializing.
function stripBytes(s: StepSettings): StepSettings {
  const c: StepSettings = { ...s };
  if (Array.isArray(c.files)) c.files = [];
  if (Array.isArray(c.extras)) c.extras = [];
  if (c.stamp) { c.stamp = null; c.stampName = ''; }
  for (const k of ['a', 'b', 'c', 'd', 'front', 'back', 'spineArt', 'insideFront', 'insideBack'] as const) if (c[k] && (c[k] as { bytes?: Uint8Array }).bytes) c[k] = null;
  return c;
}

export function listWorkflows(): SavedWorkflow[] {
  try { return JSON.parse(localStorage.getItem(WF_KEY) || '[]'); } catch { return []; }
}
export function saveWorkflow(name: string, steps: WorkflowStep[]) {
  const all = listWorkflows().filter((w) => w.name !== name);
  all.unshift({ name, savedAt: Date.now(), steps: steps.map((st) => ({ type: st.type, s: stripBytes(st.s) })) });
  try { localStorage.setItem(WF_KEY, JSON.stringify(all.slice(0, 50))); } catch { /* full */ }
}
export function deleteWorkflow(name: string) {
  try { localStorage.setItem(WF_KEY, JSON.stringify(listWorkflows().filter((w) => w.name !== name))); } catch { /* noop */ }
}
export function workflowToSteps(w: SavedWorkflow): WorkflowStep[] {
  return w.steps.map((st) => ({ id: makeStepId(), type: st.type, enabled: true, collapsed: true, s: { ...defaultSettings(st.type), ...st.s } }));
}
