/* Divinity Lighter Case — a brushed-metal lighter case printed face-up on the
 * UV flatbed.
 *
 * Read off the owner's photo against a steel rule (2026-12-10): the face is
 * ~61 mm wide and ~85 mm tall with ~8 mm corner radii, so each figure is
 * ±1 mm and editable on the step; the TEST GRID prints every face's outline
 * and a label so they can be honed against the metal the way the pens and
 * cards were. The art fills the rounded face (cover-fit, clipped to the
 * radius) inside a small safe inset, since the edge of a case is where the
 * print thins out first.
 *
 * Cases sit in a jig as a grid: `cols` × `rows` at `pitchXMm` / `pitchYMm`
 * from the first face's top-left at (`originXMm`, `originYMm`). The page is
 * the jig (`jigWMm` × `jigLMm`) 1:1. Default one case at the origin of a
 * jig the size of the face plus margins, which is also the right file for a
 * single case placed at the bed's origin.                                  */

export interface LighterSpec {
  faceWMm: number;       // across
  faceHMm: number;       // down
  radiusMm: number;      // corner radius
  insetMm: number;       // safe inset from the face edge (art is clipped to the face minus this)
  cols: number;
  rows: number;
  pitchXMm: number;      // face left to next face left
  pitchYMm: number;      // face top to next face top
  originXMm: number;     // first face's top-left from the jig's top-left
  originYMm: number;
  jigWMm: number;        // page
  jigLMm: number;
}

export const LIGHTER_DEFAULTS: LighterSpec = {
  faceWMm: 61, faceHMm: 85, radiusMm: 8, insetMm: 1,
  cols: 1, rows: 1, pitchXMm: 71, pitchYMm: 95,
  originXMm: 10, originYMm: 10, jigWMm: 81, jigLMm: 105,
};

export interface LighterFace { id: string; col: number; row: number; x: number; y: number; w: number; h: number; r: number; }

/** Every face's rectangle in jig mm (origin top-left, y down). */
export function lighterFaces(spec: LighterSpec = LIGHTER_DEFAULTS): LighterFace[] {
  const out: LighterFace[] = [];
  const cols = Math.max(1, Math.round(spec.cols)), rows = Math.max(1, Math.round(spec.rows));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    out.push({
      id: `${String.fromCharCode(65 + (r % 26))}${c + 1}`, col: c, row: r,
      x: spec.originXMm + c * spec.pitchXMm, y: spec.originYMm + r * spec.pitchYMm,
      w: spec.faceWMm, h: spec.faceHMm, r: Math.min(spec.radiusMm, spec.faceWMm / 2, spec.faceHMm / 2),
    });
  }
  return out;
}

export function lighterProblems(spec: LighterSpec): string[] {
  const p: string[] = [];
  const faces = lighterFaces(spec);
  const last = faces[faces.length - 1]!;
  if (last.x + last.w > spec.jigWMm + 1e-6) p.push(`The last column runs off the jig: ${(last.x + last.w).toFixed(1)} mm of ${spec.jigWMm} mm.`);
  if (last.y + last.h > spec.jigLMm + 1e-6) p.push(`The last row runs off the jig: ${(last.y + last.h).toFixed(1)} mm of ${spec.jigLMm} mm.`);
  if (spec.cols > 1 && spec.pitchXMm < spec.faceWMm) p.push('Faces overlap across: the X pitch is less than the face width.');
  if (spec.rows > 1 && spec.pitchYMm < spec.faceHMm) p.push('Faces overlap down: the Y pitch is less than the face height.');
  if (spec.insetMm * 2 >= Math.min(spec.faceWMm, spec.faceHMm)) p.push('The inset eats the whole face.');
  return p;
}
