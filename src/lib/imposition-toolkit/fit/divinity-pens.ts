/* Divinity Pens — the shop's pen jig for the UV flatbed.
 *
 * Read off the owner's photos (2026-11-30): a white 3D-printed jig in four
 * numbered quadrants holding soft-touch stylus pens in channels. The seam
 * between the halves sits at ~206 mm of the ~425 mm length, so the halves are
 * UNEQUAL: 12 rows in the first ("1") quadrant, 13 in the second ("2") — 25
 * rows end to end, 50 pens (owner: "there are only 50 pens not 52"). The
 * pitch reads 16.2–16.4 mm in both halves and runs straight through the
 * seam (the two rows either side of it are ~17 mm apart). TWO columns across
 * the short side (~330 mm), the pens of the two
 * columns pointing at each other so their chrome tips meet at the center
 * seam and the stylus ends sit at the jig's outer edges. The pen is ~140 mm
 * long: black stylus nib, chrome ring, a short rubber section, the chrome
 * clip band, then the LONG BARREL (~70 mm) down to the double chrome rings,
 * a short lower barrel and the chrome cone tip. The long barrel is the print
 * zone — and the owner's figures for what actually prints on it, after the
 * first pens came off the flatbed (2026-11-30), are 55 mm long from the same
 * start (the end pulled in, both columns) and a 5 mm band: the 7 mm band
 * reached ~44° down each side of the 10 mm barrel and the edges of filled
 * shapes came out ragged; 5 mm keeps the art within ~30°. Its diameter is ~10 mm; a UV flatbed prints the top of the cylinder
 * cleanly over roughly the middle 7 mm, so that is the band.
 *
 * Every figure here was measured off photographs against a steel rule at
 * an angle, so each is ±1 mm. The tool's TEST GRID prints the zone outlines
 * and row numbers straight onto the jig (or a sheet of paper laid on it) so
 * the figures can be honed the way the card cutter was: read where the
 * outline lands against the barrel, put the difference in. All of them are
 * editable on the step; these are the defaults.
 *
 * Coordinates: origin at the jig's top-left corner, X along the pens (the
 * short side), Y down the rows (the long side), millimeters.                */

export interface PenJigSpec {
  jigWMm: number;        // across, along the pens (short side)
  jigLMm: number;        // down the rows (long side)
  rows: number;          // rows end to end (both halves)
  pitchMm: number;       // row center to row center
  firstRowMm: number;    // center of row 1 from the top edge
  halfGapMm: number;     // extra gap at the seam between the two halves (0 = pitch runs straight through)
  rowsPerHalf: number;   // where that seam falls
  penStartMm: number;    // stylus end of a column-A pen from the LEFT edge (column B mirrored from the right)
  zoneStartMm: number;   // print zone start, from the stylus end of the pen
  zoneLenMm: number;     // print zone length along the pen
  zoneHMm: number;       // printable band across the barrel (centered on the pen axis)
  cols: 1 | 2;           // 2 = the mirrored second column
}

export const PEN_JIG_DEFAULTS: PenJigSpec = {
  jigWMm: 330, jigLMm: 425,
  rows: 25, pitchMm: 16.3, firstRowMm: 17, halfGapMm: 0, rowsPerHalf: 12,
  penStartMm: 12, zoneStartMm: 36, zoneLenMm: 55, zoneHMm: 5,
  cols: 2,
};

/** One pen's print zone, in jig mm. `flip` = the pen points the other way
 *  (column B), so content is turned 180° to read the same way along the pen. */
export interface PenZone {
  id: string;            // A1..A25, B1..B25
  col: 0 | 1;
  row: number;           // 0-based
  x: number; y: number;  // zone top-left
  w: number; h: number;
  axisY: number;         // the pen's center line
  flip: boolean;
}

export function rowCenterMm(spec: PenJigSpec, row: number): number {
  const extra = spec.halfGapMm > 0 && row >= spec.rowsPerHalf ? spec.halfGapMm : 0;
  return spec.firstRowMm + row * spec.pitchMm + extra;
}

export function penZones(spec: PenJigSpec = PEN_JIG_DEFAULTS): PenZone[] {
  const out: PenZone[] = [];
  const cols = spec.cols === 1 ? 1 : 2;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < spec.rows; r++) {
      const axisY = rowCenterMm(spec, r);
      const y = axisY - spec.zoneHMm / 2;
      // Column A: stylus at penStart from the left, zone runs +X from there.
      // Column B: the mirror image about the jig's vertical center line.
      const xA = spec.penStartMm + spec.zoneStartMm;
      const x = c === 0 ? xA : spec.jigWMm - xA - spec.zoneLenMm;
      out.push({ id: `${c === 0 ? 'A' : 'B'}${r + 1}`, col: c as 0 | 1, row: r, x, y, w: spec.zoneLenMm, h: spec.zoneHMm, axisY, flip: c === 1 });
    }
  }
  return out;
}

/** Everything must stay on the jig: the zones inside it and the rows inside
 *  the length. Returns the problems, empty when the spec is sound. */
export function penJigProblems(spec: PenJigSpec): string[] {
  const p: string[] = [];
  if (spec.rows < 1) p.push('No rows.');
  const last = rowCenterMm(spec, spec.rows - 1) + spec.zoneHMm / 2;
  if (last > spec.jigLMm) p.push(`Row ${spec.rows} runs off the jig: ${last.toFixed(1)} mm of ${spec.jigLMm} mm.`);
  if (spec.firstRowMm - spec.zoneHMm / 2 < 0) p.push('Row 1 runs off the top of the jig.');
  const zoneEnd = spec.penStartMm + spec.zoneStartMm + spec.zoneLenMm;
  if (spec.cols === 2 && zoneEnd > spec.jigWMm / 2) p.push(`The two columns' zones overlap at the center: a zone ends at ${zoneEnd.toFixed(1)} mm, the center is ${(spec.jigWMm / 2).toFixed(1)}.`);
  if (spec.cols === 1 && zoneEnd > spec.jigWMm) p.push('The zone runs off the right of the jig.');
  if (spec.zoneHMm > spec.pitchMm) p.push('The band is taller than the row pitch: zones overlap.');
  return p;
}
