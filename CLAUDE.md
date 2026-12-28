# ImpositionPDF — project rules

## Divinity Box — INVARIANTS, DO NOT CHANGE

These are production requirements from the shop's UV workflow (Epson X600).
Breaking any of them produces files the RIP rejects or prints wrong.

1. **Spot channel names are exactly `W1` (white) and `V1` (varnish).**
   Never rename, reorder, or drop them. The RIP reads channels by these names.
2. **Channel order is fixed: R, G, B, (transparency), W1, V1.**
   The RIP only reads RGB + W + V; the transparency slot must be NAMED
   (see `photoshopChannelNames`) or Photoshop shifts the spot names off by one
   (W1 becomes "V1", V1 becomes "Alpha 3").
3. **W1/V1 are SPOT channels** (Photoshop DisplayInfo resource 1007, kind=2),
   not anonymous alpha channels. **Both channel colors are BLACK
   100,100,100,100 — never white, yellow, or anything else.**
4. **TIFF format: 8-bit RGB (Photometric 2), uncompressed, interleaved.**
   NEVER Separated/CMYK (Photometric 5) — that is "unsupported color space"
   in Photoshop and the RIP.
5. **White (W1) and varnish (V1) print ONLY where the artwork has ink**
   (alpha > 0). No flooding. Empty panels, panel gaps, the non-printable
   flap ("panel E"), and transparent areas around logos get NO white, NO
   varnish, NO color — the black box shows through.
6. **Spot-channel polarity is INVERTED (Photoshop layer-mask style):
   0/black = 100% ink, 255/white = no ink.** The shop builds these by
   filling a layer mask with 100,100,100,100 black over the art and naming
   the channel W1/V1. Storing 255-at-art (uninverted) reads backwards and
   dumps white/varnish onto every empty space. Applies to BOTH W1 and V1.
   **And W1/V1 mirror the artwork's alpha EXACTLY — "treat it like any
   other image."** No thresholds, no contour tracing, no reprocessing:
   opaque art = solid 100% ink, edges keep the image's own anti-aliasing
   (identical to the RGB edges), transparent = nothing. Re-thresholding
   the alpha stair-steps soft/upscaled edges ("pixelated my logo").
   Ink AMOUNT on press is set in the RIP (density/Percent/layers), not by
   the file. ONE permitted exception: the seam guard snaps alpha ≥250→255
   and ≤5→0, and the pdf.js render translate is integer-rounded — browser
   canvas tile seams otherwise leave ~250-254 alpha rows inside solid art
   that print as horizontal lines in the white ("tons of lines"). Never
   widen that guard into a mid-range threshold. Owner-requested BLACK
   KNOCKOUT (`blackSwathKeepMask`, default ON) also scales alpha down so
   the substrate shows and no ink is wasted, but ONLY for **large swaths
   of black** (connected regions ≥2% of the panel by default). Blacks on
   the character, line art, shadows and bounded background elements are
   NEVER knocked out; MobileSAM (`subjectMask`) additionally shields the
   subject so a black costume can't be read as background. Within a
   qualifying swath it is a smooth luminance RAMP (full at ≤10, none at
   ≥34), never a hard threshold, so edges stay anti-aliased — and the ramp
   reads a LOCALLY SMOOTHED luminance (`boxMeanPlane`, radius `smoothPx`,
   default 1/300 of the panel's short side ≈ 0.7 mm), never the raw pixel:
   a photo's black carries ±5-10 levels of grain and the 24-level ramp
   multiplied it ten-fold into the alpha, which printed as a speckled,
   banded image ("grainy and liney"). Never read the ramp per pixel. The owner's
   second exception is the PER-PANEL **"White background is transparent"**
   switch (`whiteBg`, default OFF): an upload that sits on a flat white page
   is knocked out by the same machinery with the luminance mirrored
   (`light: true` — full at ≥245, none at ≤221), same large-swath rule,
   same subject protection, so the open white expanse gets no color, no W1
   and no V1 and the box shows through, while a small white highlight or a
   white shirt on the subject still prints. Never make it global or default.
7. **THE BOX IS PRINTED FOLDED, ONE PANEL PER FILE (owner, 2026-12-27).**
   Printing the flat blank is over — its surface was never consistent and a
   head was lost to it. The boxes are folded up, ready to ship, and printed
   one face at a time in the owner's 3D-printed jig (interlocking tiles with
   bowtie keys, two jigs lock together for two boxes a pass; the jig files
   are the owner's and are NOT kept in this repo — owner, 2026-12-27). **The box goes in ERECTED**
   (owner, 2026-12-27), 300 × 210 × 45 outside: face jig for A and B (box on
   a big face, print surface 51 mm up). **Only the two big faces are
   printed** (owner: "we will not be printing face C at all, we will print a
   sheet of stickers for that") — NEITHER 45 mm side goes under the heads,
   so there is no spine tray and no C file. The faces are RENAMED:
   **A = the old B (306 × 210), B = the old D (306 × 208)**; the old A and C
   sides take crystal stickers, E is the glue tab.
   `layout: 'folded'` is the default (`DIVINITY_BOX_FOLDED_PANELS`; a saved
   job with no `layout` runs folded): one page per panel in the PDF, one TIFF
   per panel (`divinityBoxTiff({ panel })`, `divinityBoxFoldedTiffs`, zipped
   from the panel), each EXACTLY the panel — 306 wide with the 3 mm side
   bleed, 300 with `sideBleed` off — composited by the SAME compositor as the
   flat (`composeDivinityBoxPanel` → `composeDivinityLayout`), so rules 1–6
   and 8–10 hold unchanged per panel. The storage slots keep the old keys
   (b, d, c) so saved art stays attached. `layout: 'flat'` keeps the legacy
   flat below, on the switch; never remove it, never make it the default.
   **Legacy flat geometry (owner spec, 2026-09-30, supersedes the 572 mm sheet and its
   bleed into the fold zones): sheet 306 × 575 mm = trim 300 × 575 + 3 mm
   bleed LEFT+RIGHT only. A 2 mm no-art OFFSET at the top, then panels
   45 / 210 / 45 / 208 / 45 with 5 mm HARD BREAKS between them that carry
   NO ART** → offset 0–2, breaks 47–52, 262–267, 312–317, 525–530 (top = 0);
   fold ticks sit on the break centers 49.5 / 264.5 / 314.5 / 527.5.
   Sections: A 2–47, B 52–262, C 267–312, D 317–525, E 530–575 no-print.
   **The art is exactly the section — no top/bottom bleed anywhere.** The vector PDF clips every panel to its rectangle whatever
   the fit; the raster outputs render each panel into a panel-sized canvas;
   so nothing can land in a break (`DIVINITY_BOX_BREAKS_MM`, tested). No
   crop, cut, registration, or fold marks on the artwork. Fold ticks
   default OFF.
8. **The white plate is choked 3 px** (`DBOX_WHITE_CHOKE_PX`) inside the art
   edges so misregistration never shows a white halo. Color/alpha keep full
   extent, **and so does the varnish: V1 is NEVER choked** — it is the
   sealant over the print and must reach its edge (owner: "choking the
   white is fine, not the varnish"). **Every output carries REAL plates:**
   the TIFF, the proof PDF and the layout PDF all take W1/V1 from the same
   compositor (`composeDivinityBox`, drawn into the PDFs as Separation
   images by `drawDivinitySpotPlate`). The layout PDF once flooded W1/V1 as
   panel rectangles — never again; where no canvas exists the plates are
   omitted, not flooded.
9. **Rasterize each panel with a SINGLE direct pdf.js render into the
   panel-sized canvas (centering transform).** Never render-then-drawImage-crop:
   that flattens alpha to opaque in some canvas engines and floods W1 white.
10. **File resolution default 300 dpi.** The X600's 720×1440 is the head/RIP
   screening resolution, not the file's.

## Fiery Booklet — DO NOT EDIT FUNCTIONALITY

`fieryBooklet` outputs SINGLE pages (never joined spreads); it only trims the
spine-side bleed per page (p1 right, p2 right, p3 left, alternating). This is
by explicit owner instruction — do not "fix" it to combine pages.

## General

- All N-up tools default to 1 column × 1 row unless the tool is specifically
  designed otherwise, and default image fit is CONTAIN (never crop/stretch).
  EXCEPTION (owner, 2026-10-29): **the card tools fill the typed card size**
  (`CARD_SIZE_TOOLS` / `effectiveFit` in steps.ts — trading cards, business
  cards, postcards, index cards, tags, tickets, labels and the rest of the
  card family): with a card size set, the art is STRETCHED to it unless the
  step chooses Contain or Cover, and a doc-bleed PDF whose TrimBox is some
  other size is scaled so its TRIM is the cell (`fitTrimToCell`). The owner
  selected 2.5 × 3.5 landscape and the cards came out the right height and
  the wrong width — contain had kept the art's own proportions inside the
  card, and the doc-bleed rule placed a PDF at its own trim. "When I select
  the image size, export the image at that size." Folded pieces, signage,
  art prints and the free grid keep CONTAIN; books keep the 1:1 doc-bleed
  rule (a book must never be rescaled — see perfect-bound-bleed.test.ts).
  EXCEPTION (owner): **Divinity Trading Cards** is 2×4 and STRETCHES the art.
  **The cell is the card AS THE BLADES CUT IT** — **91 / 90.5 × 63 on Letter**
  (left column / right column), where the red cut lines showed where the four
  blades actually are (see below); 89 × 63 off the 2102-F's panel on A4/A3,
  never honed. Near enough a
  2.5 × 3.5" card (88.9 × 63.5) either way, but the machine's figure governs
  because the machine is what cuts — and the blade governs over the panel. **The art is stretched to the manufacturer's
  LAYOUT SIZE, 92 × 66 (`LAYOUT_*`), and to NOTHING ELSE, EVER.** Their template
  says so in as many words: *"card size 89×63, layout size 92×66"* — 1.5 past
  the cut on every side, the same on every card and every edge, so every card is
  cropped identically. Stretching the art to any other box is a crop the owner
  did not ask for: a lopsided box (wide outside, narrow inside) pulled the
  picture a different way in each column and ran the cut into the heading on
  one side; a symmetric 8 mm box took 8 mm off every edge of every card ("that's
  not going to work"). It is drawn OUTSIDE the cells and moves NO cut line — the
  gutters still place the cuts and both chains still close on the sheet.
  **OUTSIDE the block the art's EDGE is carried across the margin to
  `OUTER_BLEED_MM` (8), clamped to the paper there** — a separate draw of the
  outermost `STREAK_MM` sliver, so a card border just comes out wider if an
  blade lands a little out. It does not move or rescale the art. Between two
  cards the same carry runs to the MIDDLE of the gap from each side (3 mm
  each into Letter's 9 mm column gap), so a lateral shift up to half the
  gap shows no white on any card; where the gap is only the 3 mm groove the
  layout boxes already meet and there is nothing to carry.
  EXCEPTION (owner): **30-Up Proof Labels** defaults to 1×1-overriding 3×10 AND
  to STRETCH — the die-cut label cell is the target size, so the art fills the
  cell instead of sitting proportionally inside it. It also defaults to
  `trimArt` (crop the upload to its artwork) because label art is exported from
  a template at full sheet size.
- **Nothing from Divinity Trading Cards comes out LANDSCAPE** (owner). The
  doubled stocks are reasoned about landscape — two blocks side by side with the
  guillotine cut between them — and the finished PAGE is then stood up a quarter
  turn, so 11×17 is 279.4×431.8 and A3 is 297×420. Do this by pushing ONE
  transformation matrix (`0 1 -1 0 pageW 0`) before anything is drawn, so the
  flood, the cards and the marks are all carried round together and no gutter or
  cell changes. Never re-lay the block to fit a portrait sheet, and never do it
  with a `/Rotate` on the page dictionary — that is metadata a RIP may ignore.
- **The shop's cutter is a SLITTER, not a camera plotter** — a 2102-F
  "multifunctional card cutting machine", straight full-width cuts only, with
  exactly two modes on the panel: **frontal** (index off the paper's leading
  edge, cut at programmed distances — no mark) and **mark**. Mark mode is ONE
  optical eye at the throat that sees paper, then black, and indexes every cut
  off that step, so what it reads is a single black BAR on the leading edge. Four
  corner marks are for a camera machine and this will not see them. (The corner
  shapes remain in the code for a future camera cutter; `bar` is the default on
  the mark stock.)
- The Divinity Cards **`letter`** stock is **the manufacturer's A4 template
  converted for Letter stock in a cutter that is hard-wired for A4, then honed
  with the red cut lines.** It was the "Letter" stock while being honed;
  once honed the owner had it promoted to THE Letter stock and the shop's
  hand-measured template (A 17.45 / B 3 / D 7.6 / E F G 3) retired — A4 and A3
  still start from those figures as `DEF_*`, never having been honed. **11 × 17
  is two of these side by side** and carries the same template and cells, so
  each half cuts as a Letter sheet. Their drawing: layout boxes 92 × 66 at 8 mm from the A4
  edge with **10 mm between the two columns' boxes**, cut lines 89 × 63 inside
  them, **6 mm between the row cut lines**. Across, that drawing IS the blades —
  fixed hardware at **±6.5 and ±95.5 from the machine's centre line**
  (`BLADE_INNER_MM` / `BLADE_OUTER_MM`) — so a Letter sheet centred on the same
  line would meet them at 12.45 / 101.45 / 114.45 / 203.45: **B is 13, not the
  panel's 3-mm groove.** Reading the groove as the column gap is what put the
  outer blades 5 mm outside the art and the inner ones 5 mm into it — 10 mm of
  missing gap, halved. **The blade set then sits 3 mm RIGHT of centre**
  (`BLADE_OFFSET_MM`, measured off the first test cut of this template: 1.5 mm
  of white on the left column's inner edge, the right column's inner cut 3 mm
  into its art, nothing on either outer edge — only a whole-set shift does
  that). **Then the blades cut the cards WIDER than the panel's 89, and the
  two pairs are not the same width** — the drawing's ±6.5 / ±95.5 is kept as
  `TEMPLATE_BLADE_*`, and the blades as they ARE on a Letter sheet are simply
  recorded: **`LETTER_BLADES_MM` = 15.45 / 106.45 / 115.45 / 205.95**, from
  which the cells (91, 90.5 — `MACHINE_CARD_W_AS_CUT_MM`, per column via
  `cellWMm`), the gap (9, `MACHINE_COL_GAP_MM`) and A (15.45) fall out. The tell, off the 1 mm
  red lines: a sheet had ~1 mm of red down every LEFT edge; the block was
  moved 1 mm left; the next sheet had ~1 mm of red down every RIGHT edge. A
  shift cannot do that — only a card cut wider than the cell can — so the
  Letter's cell is the card as cut (`cellWMm` on the stock; A4/A3 keep 89). Three sheets then pinned the LEFT blades exactly on 15.45 and
  115.45 (red there only when a line was moved off them), so a hair of red
  down a RIGHT edge alone is that card wider still, never a shift — and when
  it stayed on the LEFT column's inner edge only, the two pairs differed.
  Blades are mounted one by one; they need not match. So **A = 15.45, cells
  91 and 90.5, B = 9, C = 9.95** (`LETTER_MARGIN_X_MM` is the first blade);
  each layout box is its cell + 1.5, 94 × 66 and 93.5 × 66. **A BACK SHEET IS
  ALWAYS MIRRORED, cell by cell** (`sheetW − (x + w)` per cell, so the 90.5
  cell sits on the back's left at 9.95 and the 91 cell on its right), ticked
  or not — with A ≠ C an unmirrored back is 6 mm off its front. The mirror
  was on the SPIN BACKS switch once, when A = C = 17.45 made it invisible;
  now **SPIN BACKS is the 180° turn of the art and only that.** The mirror
  axis is the duplex flip's (`flip`): long-edge on a portrait page mirrors
  across; on the stood-up 11 × 17 page x is layout y, so long-edge mirrors
  each block top to bottom (D ↔ H) and the blocks do not swap, while
  short-edge swaps them. Lateral registration and blade spacing
  are hardware, and a test cut with the red lines on is exactly how they are
  measured; a pitch is not. **The sheet is held by lock rails on both sides —
  placement is NOT a variable** (owner), so every red edge is the machine and
  goes straight into the file.
  Down, the leading edge is the reference: **D is 5.9 and E = F = G = 3.2,
  pitch 66.2** (`MACHINE_FRONT_AS_CUT_MM`, `MACHINE_GROOVE_AS_CUT_MM`) — not
  the panel's 7.6 / 3 / 66 and NOT the template's 6. The red lines on a sheet
  cut at 6.4 / 66 showed 0.5 along the TOP of row 1, thinner on rows 2 and 3,
  none on row 4, and then red along the BOTTOM of row 4 only: tops shrinking
  down the sheet while a bottom appears at the end is the signature of a
  pitch a fraction LONGER than the file's (0.5 − 0.2r on the tops, −0.5 +
  0.2r on the bottoms) — 66.2 a row from 5.9. The three earlier moves of D
  (7.6 → 6.9 → 6.4) were that same thing read as a shift. A sheet cut at the
  template's 69 had come back with the white growing 1.5 / 3 / 3-plus-a-sliver
  down the rows, 3 mm of pitch error compounding the other way. H falls out at
  11.9. The red-line signature is a pitch MEASUREMENT and is allowed; what the
  rule below forbids is measuring the art against the cut and feeding the
  difference back as a gutter, which chases drift.
  **No mark** (owner: "not needed") — the machine runs frontal and the bar is
  OFF on every stock; it stays on the switch. **The RED CUT LINES
  (`CUT_LINE_MM` 1 mm, `showCuts`) are the honing diagnostic and are now OFF
  on every stock** (owner, once Letter was honed: "remove the red at this point
  … as good as we can get it"); `imposeDivinityCards({ showCuts: true })` brings them
  back if the machine is ever re-bladed. How they read: a band just outside
  the cell with its inner edge ON the cut line, full width/height like the
  blade, drawn over the art — so a blade on the line leaves NO red on the
  card, red left on a card is the blade landing outside the line by exactly
  that width (past 1 mm the carried art edge shows beyond it), and art
  missing off an edge is it landing inside. (Centred on the line it left 1.5
  on every edge of a perfect cut, which had to be subtracted by eye; 3 wide
  it only said "some" once the error was under a millimetre.)
  **Honing rule: read the red, put it in.** With the lock rails the sheet
  cannot move, so a red edge is the machine: red down a LEFT edge on every
  card = take that off A (and D for a TOP edge); red down a RIGHT edge = add
  it; red on BOTH sides of a card, or the red changing sides after a move =
  the card is cut wider than the cell; red on one column's edge only = that
  pair of blades differs from the other; red on the TOPS shrinking down the
  sheet with a BOTTOM appearing on the last row = the pitch is longer than
  the file's (and the mirror image, shorter). Stop at half a millimetre —
  that is blade mounting tolerance, and the carried edge covers it. Each
  stock carries its OWN template (`sheetDefaults`), the step stores no
  gutters, and switching stocks clears anything typed — storing one stock's
  numbers in the step is what once made the test stock open on another's
  margins. A saved job that still says `letterreg` falls through to `letter`.
  If the bar IS turned on: it is drawn LAST, its white pad appears ONLY when the
  black background is on (on plain paper the pad paints over the bleed and shows
  as a white band on the cut cards), bar + pad + inset is `REG_HEAD_MM` 7.5 and
  the head must clear that. Bar length, depth, inset and feed edge are settable.
- **The cutter steps ONE CONSTANT PITCH and the file must step the same.** It is
  a slitter: it advances card-length + gutter per row and repeats, so E, F and G
  have to be equal — the 3.2 the red lines measured on Letter (the panel's 3
  on A4/A3, never honed); the manufacturer's template draws 6 and this
  machine does not cut 6. Unequal row
  gutters cannot describe what it does and the disagreement COMPOUNDS — a file
  stepping 65.5 / 66.2 / 66.2 against a machine stepping 68.5 put the blade
  7.6 mm into the art by row 4. The panel warns when the three differ.
  **Never derive the gutters by measuring its output.** The 0 / 0.7 / 0.7 set
  came from measuring cut sheets, but what was being measured was the drift
  between file and machine, not any gutter the machine cut — feeding it back in
  chases a moving target and never settles. Build the file FROM the machine's
  program (leading margin, card length, gutter) instead.
- **THE CUTTER'S PROGRAM IS THE SOURCE OF TRUTH**, read off its panel and mirrored
  in `MACHINE_*` in fit/divinity-cards.ts. Change these only when the machine is
  changed:
      Norm sel     Frontal  indexes off the leading edge   -> no mark
      Front len    7.6 mm   leading edge to the first cut  -> D
      Card len      63 mm   the feed direction             -> cell height
      Card       89 x 63 mm                                -> the cell
      Groove len   3.0 mm                                  -> A4/A3's B and E F G
      all four "comp" offsets +0.000; Cut pieces 0010
  **The panel does not know where its own slitting blades are** — that is
  hardware, and the manufacturer's template is the drawing of it (see the
  Letter stock above): the cards 91 and 90.5 wide as cut against the panel's
  89, 13 mm between the inner pair as drawn and 9 as cut, never the groove;
  and the feed lands at 5.9 and steps 66.2 against the panel's 7.6 and 66. Do NOT
  measure its output and feed that back in — that measures the drift between
  file and machine, not the machine.
- **`Cut pieces` on the panel is 10 and cannot be changed.** At a 63 mm card five
  rows need 334.6 mm, over Letter (279.4) AND over A4 (297), so after the eight
  that fit the machine hunts for a fifth row that cannot exist on any sheet it
  takes. It does not harm the eight — do not try to "fix" it in the file.
- **A4 Business Card Cutter** (`fit/a4-business-cards.ts`) is the card
  cutter's NAMECARD template (its manual, page 16), a different machine from
  the 2102-F: 89 × 54 cards in 92 × 57 file boxes (1.5 bleed), two columns
  with the cards 10 apart (cuts 11 / 100 / 110 / 199 on A4), five rows with
  the cards 6 apart and the file boxes TILING THE SHEET FROM THE TOP EDGE
  (5 × 57 + 4 × 3 = 297: first cut 1.5, pitch 60), and a 10 × 3 black mark at
  the top centered in the column gap for the machine's eye (default ON; the
  85 / 89 / 90 widths the machine takes are selectable). ACROSS the block is
  CENTERED on whatever sheet is in the machine (the slit blades sit either
  side of its center line and the rails center the sheet). DOWN it is NEVER
  centered: the machine indexes off the leading edge and the A4 program, so
  on a Letter half off an 11 × 17 the rows sit exactly where they do on A4,
  hung from the top edge, and the row that would run off the foot is NOT
  PRINTED AT ALL (owner) — four rows on Letter, blank tail. Backs mirror
  ACROSS only (rows must stay at the program's distances from the back's own
  leading edge), so the press flip is long-edge on A4/Letter and SHORT-edge
  on the stood-up A3/11 × 17; the tool offers no flip choice. Red cut lines
  are on a switch for honing, same reading as the trading cards.
- **Divinity Pens** (`pens.ts`, geometry in `fit/divinity-pens.ts`, step
  `divinitypens`) is the shop's pen jig on the UV flatbed: a 3D-printed jig
  of four numbered quadrants, **25 rows of stylus pens — 12 in the first
  half, 13 in the second, 50 pens (owner) — at ~16.3 mm pitch** from 17 mm
  down the ~425 mm side (the seam at ~206 mm, the pitch running through it), two columns across the ~330 mm side with the pens pointing at
  each other (chrome tips meet at the center seam, stylus ends at the outer
  edges). The print zone is the long barrel between the clip band and the
  double rings: `zoneStartMm` 36 + `zoneLenMm` **55** from the stylus end at
  `penStartMm` 12 (owner, after the first pens printed: the zone start
  stays, the end pulls in, both columns), a `zoneHMm` **5** band on a ~10 mm
  pen (owner: 7 reached ~44° down the barrel and filled shapes came out
  ragged at the edges; 5 keeps the art within ~30°). **Every figure was
  read off photographs against a steel rule (2026-11-30), so each is ±1 mm;
  they are editable on the step and the TEST GRID (zone outlines, pen axes,
  row labels A1..A25 / B1..B25) is how they get honed** — read where an
  outline lands against the barrel, put the difference in, the same honing
  rule as the cards. Column B content is turned 180° so it reads the same way
  along the pen. Text (one for all, or one line per pen) and an optional logo,
  in the chosen color, with **W1 under every mark as a REAL plate**: the same
  glyphs in Separation W1 under the colored glyphs, a PNG logo's alpha plane
  (or its full box when opaque) — never a flooded zone. The page is the jig
  1:1, or a bed with the jig offset on it. **The file for the X600 is the
  TIFF** (`divinityPensTiff`): the pens page rendered by pdf.js with a
  transparent background (and WITHOUT its vector W1, which a composite
  renderer would paint white into the RGB), so the alpha is the ink
  coverage; R,G,B,A,W1,V1 per rules 1–6 and 10, W1 = alpha choked `chokePx`
  (default 2 — small text, lighter than the box's 3), V1 = alpha unchoked,
  both inverted, empty zones get nothing. A Separation image XObject's
  `/ColorSpace` is the Separation array by REF, never the resource name
  (that is defined only for inline images; pdf.js rejects it on an XObject and
  paints the plate gray).
- **Divinity Stickers** (`stickers.ts`, step `divinitystickers`) is a sticker
  sheet for the UV flatbed: the working file's page is rendered by pdf.js
  with a transparent background, the WHITE PAGE BACKGROUND is knocked out by
  flooding from the sheet's edges through near-white (ramp none at ≤221,
  full at ≥245 — never a hard threshold), so everything the flood reaches
  is background and everything it cannot reach is a sticker: a white sticker
  with a border keeps its white, white inside a sticker is never touched.
  The stickers are counted as connected coverage (8-connected, coarse grid,
  ≥0.05 % of the sheet) so the panel says what it found. Out as the X600
  TIFF (rules 1–6, 10) through the same plane builder as the pens: W1 =
  alpha choked `chokePx` (default 3, as the box), V1 = alpha unchoked when
  varnish is on (default OFF), both inverted, nothing between the stickers.
  **Every no-ink pixel (alpha 0) carries RGB WHITE** in the pens and sticker
  TIFFs (`pensPlanesFromRgba`): the RIP's preview paints the color channels
  without the transparency, so the transparent canvas's 0,0,0 showed as
  black patches over the sheet, and white is the value that lays down no
  CMYK even on a RIP that ignored the alpha.
  **The sticker sheet is NOT mirrored** (owner, 2026-12-10 "doesn't need
  to be mirrored"; 2026-12-28 "there should be no mirroring") — `mirror`
  stays on the switch, default OFF, for a reverse print on clear film
  viewed through the back. **Print order is WHITE on the bottom, then the
  COLOR, then the VARNISH on top** (owner, 2026-12-28: "i was completely
  wrong" about the earlier varnish-first, white-last order — never go back
  to it); V1 defaults ON here. That order is the RIP's print mode; a TIFF
  carries plates, not print order, and the channel order (rule 2) never
  changes. **The shop's flatbed is a Chinese
  UV printer driven through PrintExp, which takes a multi-layer job as
  SEPARATE image files, one per layer** (owner: "they should be three
  separate tiffs"): `divinityStickersLayers` writes three TIFFs whose
  channels are **EXACTLY R, G, B, W1, V1 — NO transparency channel** (owner:
  "the only channels in the file should be rgb r g b w1 and v1 and it needs
  to be in every one"; rules 1, 3–6 hold, the alpha of rule 2 is left out
  here and "no ink" is white RGB plus empty spots), identical
  pixel size, each carrying ink in ONLY its own layer,
  numbered in print order — 1-white (RGB white, W1 = the choked plate, V1
  empty), 2-color (the art, W1 and V1 empty), 3-varnish (RGB white, V1 =
  the plate, W1 empty) — zipped. **Plain RGB masks (black where the ink
  goes) were tried and the RIP printed them as COLOR — black ink on both
  layers. Never again:** the RIP reads spot channels, not masks, and the
  RGB of a non-color layer is WHITE so it lays down no CMYK whatever the
  RIP does with the alpha. The combined TIFF stays as a second download.
  The step itself is a pass-through; the TIFF is the panel's Download. The
  editor's file picker now takes PNG/JPEG too (`imageToPdfAtSize`: the
  file's own pHYs / JFIF resolution, else 300 dpi) so a sheet lands 1:1 —
  the plain `imageToPdf` (page = pixels in points, 72 dpi) stays for art
  that is fitted into a cell.
- **Divinity Lighter Case** (`lighters.ts`, geometry in `fit/divinity-lighters.ts`,
  step `divinitylighters`) is a brushed-metal lighter case printed FACE-UP on
  the UV flatbed. **Face 61 × 85 mm, 8 mm corner radius, 1 mm safe inset**,
  read off the owner's photo against a steel rule (2026-12-10), so ±1 mm and
  editable on the step; the TEST GRID outlines every face and its inset with
  a label (A1, A2 … B1 …) for honing against the metal, the same rule as the
  pens and cards. Cases sit in a grid (`cols` × `rows` at `pitchXMm` /
  `pitchYMm` from `originXMm`, `originYMm`) on a jig page 1:1 (default one
  case at 10, 10 on 81 × 105), or on a bed with the jig offset. The art
  (PNG/JPEG/one-page PDF) is COVER-fitted (or contained) into the face minus
  the inset and CLIPPED to the rounded corners; text (lines stack, or one
  line per case) goes over it in the chosen color, upright or turned 90° up
  the long side; an optional fill color floods the face. Where there is no
  ink the metal shows. W1 is a REAL plate in the PDF (rule 8: the same glyphs
  in Separation W1, a PNG's alpha plane, the fill's shape). **The flatbed
  file is ONE TIFF, as the box** (owner: "varnish layer will be uniform and
  go on top so I think we only need one file. Regular white on bottom") —
  `divinityLightersTiff`: rendered with a transparent background so the alpha
  is the coverage, R,G,B,A,W1,V1 per rules 1–6 and 10, W1 = alpha choked
  `chokePx` (default 3) under everything, V1 = alpha unchoked over
  everything, or with **`varnishFace`** (default OFF) the whole rounded face
  as one uniform coat, bare metal included — the face mask is a second
  render of the faces alone (`facesOnly`), never a rectangle. **NOT
  mirrored**: the case is printed as it is seen. No layer files.
- **Art Print to TC** (`art-print-to-card.ts`, step `artprinttc`) takes the
  shop's art print — an 11 × 17 on a 12 × 18 canvas — cuts the art OUT of
  the canvas (the page's TrimBox when it has one smaller than the page, else
  the typed art size centred on the page; only that box is embedded, so the
  canvas, its margins and its cut marks never come through) and makes it a
  2.5 × 3.5 trading card with a SMALL bleed (default 1/8", owner): COVER-fitted
  into card + bleed by default (an 11 × 17 is taller than the card, so the
  long ends lose a little, evenly, and the bleed is real art, never white),
  Contain and Stretch on the panel, a landscape print turned 90° onto a
  portrait card (`autoRotate`). Output page = the bleed box, TrimBox = the
  card, BleedBox = the page, so the card tools take the trim as the cell.
  Every page of the file is a card; Batch runs it per file.
  It sits under TRANSFORM (owner). **The card tools take a card WITH bleed as
  trim + bleed on ALL FOUR sides** (`imposeNUp`, `fitTrimToCell`): doc bleed
  places the page 1:1 with its TrimBox on the cell and the bleed overhanging
  into the gutter on every side (clipped to half the gutter between cards);
  fixed bleed draws the page into the cell GROWN by the bleed; in both the
  crop marks sit ON the cell, which is the card as cut. The booklet's spine
  crop (one side's bleed dropped) is for books only, and squeezing a
  trim + bleed page INTO the cell with the marks inset by the bleed cut a
  2.5 × 3.5 card to 2.25 × 3.25 ("the crop marks are forcing the card size
  smaller") — never again.
- **Divinity Calendar** (`divinity-calendar.ts`, step `divinitycalendar`) is
  a saddle-stitched WALL calendar: **10.25 × 8.5" landscape pages (owner: the
  long edge horizontal after folding), folded and stapled along the TOP edge**
  so it hangs from the fold and opens upward. **THE FILE IS ONE PDF, COVERS
  INCLUDED, EVERY PAGE A SINGLE PAGE SPUN 90° TO THE LEFT** (owner,
  2026-12-22: "every page even the front cover all as single files spun 90
  degrees to the left so they will appear sideways") — portrait 8.5 × 10.25
  with the calendar's top on the LEFT — and it runs **"just like the fiery
  booklet one we made"**: the Fiery's booklet maker makes an ordinary
  LEFT-bound saddle booklet of those portrait pages and the finished book is
  turned a quarter turn to hang. The uniform spin gives the alternation a
  top-bound book needs for free: an odd page's spine (left) is the calendar
  top, so it hangs upright below the staples; an even page's spine (right) is
  the calendar BOTTOM, so lifted over the staples it hangs upright above.
  Never turn pages individually, never trim every page's top. **Default
  output is FIERY-STYLE**: single pages in reading order edited IN PLACE like
  `fieryBooklet` (colour context kept), only the SPINE bleed trimmed — the
  displayed LEFT edge of odd pages, RIGHT of even — TrimBox written, bleed
  read off the page's TrimBox else the step's figure, a page with no bleed
  left whole and reported, `/Rotate` honoured, a page that arrives upright
  landscape spun 90° left (/Rotate +270) and reported. Nothing padded — the
  Fiery pads. **pdf-lib's `getPages()` cache is NOT refreshed by
  `removePage`** — work from page lists taken before the removals or the
  parity and the embeds come off the original file. **Two PDFs**: the COVER
  is taken OFF THE FILE (`coverFrom`: 'file4' default = first 2 + last 2 =
  front, inside front, inside back, back; 'file2' = first + last, insides
  blank; 'upload' = a separate 4/2/1-page PDF; 'none') and is ALWAYS 4
  single pages (blanks inserted in place) so it runs as a one-sheet booklet;
  the rest is the INTERIOR, which the pipeline carries. `mode: 'flat'` (on
  the panel) instead imposes the leaves here, un-spinning the pages as they
  are drawn: one leaf = a 10.25 × 17 flat, two panels stacked, saddle-stitch
  order (sheet k: front = pages 2k+1 and N−2k, back = 2k+2 and N−2k−1),
  padded to a multiple of 4, every panel the way it HANGS — an odd page's
  TOP at the fold, an even page's BOTTOM — so the front has BOTH panels
  upright (odd below, even mate above), the long-edge back BOTH turned 180°,
  the short-edge back both upright with the even page above (`flip`); each
  trim centred on its panel at 1:1, never rescaled, on a 12 × 18 press sheet
  (a 10.25 × 17 flat with bleed does NOT fit 11 × 17; the pbcover lesson)
  with crop marks + fold ticks, TrimBox = the flat.
- **Replace Pages** (`replace-pages.ts`, step `replacepages`) swaps chosen
  pages of the working document for pages from uploaded PDFs: rows of
  (page, upload, its page or all of its pages). Owner: "assume the values I
  have set and work as a bulk tool" — the rows ARE the step's settings, so
  Batch applies the same swaps to every file; a page a file does not have is
  skipped, never an error; the last row for a page wins; the replacement
  comes in at its own page size and everything else keeps order and boxes.
- **Flatten for Print** (`flatten.ts`, step `flatten`) is the one flattening
  nothing survives: every page is rendered by pdf.js exactly as Acrobat shows
  it and written back as ONE opaque image per page (300 dpi JPEG 92 default,
  PNG for line art), trim and bleed boxes carried over through /Rotate. It
  exists because a client's flipbook export (every page a transparency group
  under a 74 dpi raster soft mask) imported into Affinity as Mask / Group /
  Clipping Mask stacks and came up blank from page 12, and Acrobat's
  flattener and PDF/X-1a left the groups behind. `inspectTransparency`
  counts soft masks, groups, blend modes, partial opacity, image masks and
  wrapper XObjects; the acceptance test is every count zero after. The live
  preview flattens at 72 dpi, the export at the chosen resolution.
- Never assume how many items fit a sheet: always run the fit calculation
  accounting for margins, gutters, crop marks, and bleed before placing.
- If rotating an item 90° lets more fit, rotate it.
- Replicate fills the SELECTED sheet size — never grow or swap the sheet.
