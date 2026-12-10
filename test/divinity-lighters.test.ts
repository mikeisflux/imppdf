import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFStream } from 'pdf-lib';
import { lighterFaces, lighterProblems, LIGHTER_DEFAULTS } from '../src/lib/imposition-toolkit/fit/divinity-lighters.ts';
import { imposeDivinityLighters, faceLines, roundedRectOps, varnishFacePlanes } from '../src/lib/imposition-toolkit/lighters.ts';

const MM = 72 / 25.4;

async function contentOf(bytes: Uint8Array) {
  const zlib = await import('node:zlib');
  const doc = await PDFDocument.load(bytes);
  const cs = doc.getPage(0).node.normalizedEntries().Contents;
  let t = '';
  for (let i = 0; cs && i < cs.size(); i++) {
    const raw = (doc.context.lookup(cs.get(i), PDFStream) as unknown as { getContents(): Uint8Array }).getContents();
    try { t += zlib.inflateSync(Buffer.from(raw)).toString('latin1'); } catch { t += Buffer.from(raw).toString('latin1'); }
  }
  return t;
}

test('lighter faces: one 61 × 85 r8 face at 10,10 on an 81 × 105 jig by default; a grid steps the pitch; problems are named', () => {
  const f = lighterFaces();
  assert.equal(f.length, 1);
  assert.deepEqual([f[0]!.id, f[0]!.x, f[0]!.y, f[0]!.w, f[0]!.h, f[0]!.r], ['A1', 10, 10, 61, 85, 8]);
  assert.deepEqual(lighterProblems(LIGHTER_DEFAULTS), []);
  const g = lighterFaces({ ...LIGHTER_DEFAULTS, cols: 3, rows: 2, jigWMm: 300, jigLMm: 300 });
  assert.equal(g.length, 6);
  assert.deepEqual([g[1]!.id, g[1]!.x, g[1]!.y], ['A2', 81, 10]);
  assert.deepEqual([g[3]!.id, g[3]!.x, g[3]!.y], ['B1', 10, 105]);
  assert.ok(lighterProblems({ ...LIGHTER_DEFAULTS, cols: 2 })[0]!.includes('runs off'));
  assert.ok(lighterProblems({ ...LIGHTER_DEFAULTS, rows: 2, pitchYMm: 80, jigLMm: 400 })[0]!.includes('overlap'));
  // The radius can never exceed half the face.
  assert.equal(lighterFaces({ ...LIGHTER_DEFAULTS, radiusMm: 50 })[0]!.r, 30.5);
});

test('faceLines: every line on every face, or one line per face repeating', () => {
  assert.deepEqual(faceLines('A\nB', false, 2), [['A', 'B'], ['A', 'B']]);
  assert.deepEqual(faceLines('A\nB\n', true, 3), [['A'], ['B'], ['A']]);
  assert.deepEqual(faceLines('', true, 2), [[], []]);
});

test('roundedRectOps: closed path with four arcs; r0 is a plain re', () => {
  assert.equal(roundedRectOps(0, 0, 10, 20, 0), '0.000 0.000 10.000 20.000 re');
  const p = roundedRectOps(0, 0, 10, 20, 2);
  assert.equal((p.match(/ c/g) ?? []).length, 4);
  assert.ok(p.endsWith(' h'));
  // An over-large radius is clamped to half the shorter side.
  assert.equal(roundedRectOps(0, 0, 10, 20, 50), roundedRectOps(0, 0, 10, 20, 5));
});

test('imposeDivinityLighters: jig-sized page, text clipped to the rounded face twice (W1 under, color over), no fill', async () => {
  const r = await imposeDivinityLighters({ text: 'DIVINITY\nCOMICS', color: '#ff4f1f' });
  assert.equal(r.faces, 1); assert.equal(r.printed, 1); assert.deepEqual(r.problems, []);
  const doc = await PDFDocument.load(r.bytes);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 81 * MM) < 0.01 && Math.abs(height - 105 * MM) < 0.01);
  const t = await contentOf(r.bytes);
  assert.equal((t.match(/ Tj/g) ?? []).length, 4, 'two lines, each in W1 and in color');
  assert.ok(t.includes('/SpotW1 cs 1 scn'));
  assert.ok(t.includes('1.000 0.310 0.122 rg'));
  // Every draw is clipped to the inset rounded face: 61−2 = 59 × 83 at (11, 11) → page pt, lower-left y = 105 − 11 − 83 = 11.
  const clips = (t.match(/ W n/g) ?? []).length;
  assert.equal(clips, 4);
  const x = 11 * MM, y = 11 * MM, w = 59 * MM, h = 83 * MM, rr = 7 * MM;
  assert.ok(t.includes(roundedRectOps(x, y, w, h, rr)), 'the clip is the inset face with the inset radius');
  // Text sits upright (1 0 0 1 Tm) by default, turned 90° with textVertical.
  assert.equal((t.match(/1 0 0 1 [-\d.]+ [-\d.]+ Tm/g) ?? []).length, 4);
  const v = await contentOf((await imposeDivinityLighters({ text: 'X', textVertical: true, whiteUnder: false })).bytes);
  assert.equal((v.match(/0 1 -1 0 [-\d.]+ [-\d.]+ Tm/g) ?? []).length, 1);
  assert.ok(!v.includes('SpotW1'));
});

test('imposeDivinityLighters: a PDF art is a form scaled to COVER the inset face and clipped; contain fits inside; fill floods the face in W1 and color', async () => {
  const lg = await PDFDocument.create();
  const p = lg.addPage([200, 100]); p.drawRectangle({ x: 0, y: 0, width: 200, height: 100 });
  const art = await lg.save();
  const r = await imposeDivinityLighters({ image: { bytes: art } });
  assert.equal(r.printed, 1);
  const t = await contentOf(r.bytes);
  const m = /([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm \/Art Do/.exec(t)!;
  assert.ok(m, 'the art is drawn');
  // Cover: 2:1 art on a 59 × 83 face → height governs: 83 mm tall, 166 mm wide, centred: x0 = 11 + (59 − 166)/2 = −42.5 mm.
  const sx = +m[1]!, sy = +m[2]!;
  assert.ok(Math.abs(sx * 200 - 166 * MM) < 0.05, `cover width ${sx * 200 / MM} mm`);
  assert.ok(Math.abs(sy * 100 - 83 * MM) < 0.05, `cover height ${sy * 100 / MM} mm`);
  assert.ok(Math.abs(+m[3]! - (-42.5 * MM)) < 0.05, 'centred across');
  assert.ok(t.indexOf(' W n') < t.indexOf('/Art Do'), 'clipped before it is drawn');
  // W1 under an opaque art: a unit box the size of the drawn art, clipped to the face.
  assert.ok(/W n \/SpotW1 cs 1 scn [-\d.]+ 0 0 [-\d.]+ [-\d.]+ [-\d.]+ cm 0 0 1 1 re f Q/.test(t), 'W1 box under the opaque art, inside the clip');
  // Contain: width governs → 59 wide, 29.5 tall, centred down.
  const c = await contentOf((await imposeDivinityLighters({ image: { bytes: art }, fit: 'contain', whiteUnder: false })).bytes);
  const mc = /([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm \/Art Do/.exec(c)!;
  assert.ok(Math.abs(+mc[1]! * 200 - 59 * MM) < 0.05 && Math.abs(+mc[2]! * 100 - 29.5 * MM) < 0.05);
  // Fill: the face shape filled in color and in W1, once each; the art then carries no W1 of its own.
  const f = await contentOf((await imposeDivinityLighters({ image: { bytes: art }, fillColor: '#102030' })).bytes);
  assert.equal((f.match(/ f Q/g) ?? []).length, 2, 'one W1 fill, one color fill');
  assert.ok(f.includes('0.063 0.125 0.188 rg'));
  assert.ok(!/0 0 1 1 re f/.test(f), 'no W1 box under the art when the fill already carries the white');
});

test('imposeDivinityLighters: a 2 × 3 grid prints six faces; perFace hands out lines; empty faces print nothing; test grid and bed', async () => {
  const spec = { cols: 2, rows: 3, jigWMm: 160, jigLMm: 300 };
  const r = await imposeDivinityLighters({ spec, text: 'ONE\nTWO', perFace: true, whiteUnder: false });
  assert.equal(r.faces, 6); assert.equal(r.printed, 6);
  const t = await contentOf(r.bytes);
  assert.equal((t.match(/ Tj/g) ?? []).length, 6);
  const empty = await imposeDivinityLighters({ spec, text: '' });
  assert.equal(empty.printed, 0);
  const grid = await imposeDivinityLighters({ spec, text: '', testGrid: true });
  const g = await contentOf(grid.bytes);
  assert.ok((g.match(/ S Q/g) ?? []).length >= 12, 'face outline + inset outline per face');
  const onBed = await imposeDivinityLighters({ text: 'X', bed: { wMm: 600, hMm: 450, jigXMm: 20, jigYMm: 10 } });
  const sz = (await PDFDocument.load(onBed.bytes)).getPage(0).getSize();
  assert.ok(Math.abs(sz.width - 600 * MM) < 0.01 && Math.abs(sz.height - 450 * MM) < 0.01);
  // facesOnly: the varnish-face mask is the face filled black, nothing else.
  const mask = await contentOf((await imposeDivinityLighters({ text: 'X', image: null, facesOnly: true })).bytes);
  assert.ok(mask.includes('0.000 0.000 0.000 rg') && !mask.includes(' Tj') && !mask.includes('SpotW1'));
});

test('varnishFacePlanes: V1 becomes the face mask, inverted, with the seam guard', () => {
  const n = 4;
  const buf = new Uint8Array(n * 6).fill(255);
  const face = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 128, 0, 0, 0, 252]);
  varnishFacePlanes(buf, face, n);
  assert.deepEqual([buf[5], buf[11], buf[17], buf[23]], [0, 255, 127, 0]);
  assert.equal(buf[4], 255, 'W1 untouched');
});
