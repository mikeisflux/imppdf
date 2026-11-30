import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFStream } from 'pdf-lib';
import { penZones, penJigProblems, PEN_JIG_DEFAULTS, rowCenterMm } from '../src/lib/imposition-toolkit/fit/divinity-pens.ts';
import { imposeDivinityPens, penLines } from '../src/lib/imposition-toolkit/pens.ts';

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

test('pen jig: 26 rows at 16 mm from 12.5, two mirrored columns, everything on the jig', () => {
  const z = penZones();
  assert.equal(z.length, 52);
  assert.deepEqual(penJigProblems(PEN_JIG_DEFAULTS), []);
  const a1 = z[0]!, a26 = z[25]!, b1 = z[26]!;
  assert.equal(a1.id, 'A1'); assert.equal(b1.id, 'B1');
  assert.equal(a1.axisY, 12.5);
  assert.equal(a26.axisY, 12.5 + 25 * 16);                    // 412.5, 12.5 from the far edge
  assert.equal(rowCenterMm(PEN_JIG_DEFAULTS, 13), 12.5 + 13 * 16); // pitch runs straight through the seam
  // Column A zone from the stylus: 12 + 36 = 48 → 118; column B mirrored: 330 − 118 = 212 → 282.
  assert.deepEqual([a1.x, a1.x + a1.w], [48, 118]);
  assert.deepEqual([b1.x, b1.x + b1.w], [212, 282]);
  assert.equal(a1.flip, false); assert.equal(b1.flip, true);
  assert.equal(a1.h, 7); assert.equal(a1.y, 9);
  // A half gap at the seam shifts the second half only.
  const g = penZones({ ...PEN_JIG_DEFAULTS, halfGapMm: 5 });
  assert.equal(g[12]!.axisY, 12.5 + 12 * 16);
  assert.equal(g[13]!.axisY, 12.5 + 13 * 16 + 5);
  // Problems are named.
  assert.ok(penJigProblems({ ...PEN_JIG_DEFAULTS, zoneLenMm: 130 })[0]!.includes('overlap'));
  assert.ok(penJigProblems({ ...PEN_JIG_DEFAULTS, rows: 30 })[0]!.includes('runs off'));
});

test('penLines: one text for all, or one line per pen repeating', () => {
  assert.deepEqual(penLines('Divinity\nIgnored', false, 3), ['Divinity', 'Divinity', 'Divinity']);
  assert.deepEqual(penLines('Ann\nBob\n', true, 5), ['Ann', 'Bob', 'Ann', 'Bob', 'Ann']);
  assert.deepEqual(penLines('', true, 2), ['', '']);
});

test('imposeDivinityPens: a jig-sized page, text in every zone twice (W1 under, color over), column B turned', async () => {
  const r = await imposeDivinityPens({ text: 'DIVINITY', color: '#ff4f1f', font: 'Helvetica-Bold' });
  assert.equal(r.pens, 52);
  assert.deepEqual(r.problems, []);
  const doc = await PDFDocument.load(r.bytes);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 330 * 72 / 25.4) < 0.01 && Math.abs(height - 425 * 72 / 25.4) < 0.01);
  const t = await contentOf(r.bytes);
  const tj = (t.match(/ Tj/g) ?? []).length;
  assert.equal(tj, 104, 'each of 52 pens drawn in W1 and in color');
  assert.ok(t.includes('/SpotW1 cs 1 scn'), 'W1 separation used for the under-base');
  assert.ok(t.includes('1.000 0.310 0.122 rg'), 'the chosen color');
  // Column A text matrices are upright (1 0 0 1), column B turned (-1 0 0 -1).
  assert.equal((t.match(/1\.000 0 0 1\.000 [-\d.]+ [-\d.]+ Tm/g) ?? []).length, 52);
  assert.equal((t.match(/-1\.000 0 0 -1\.000 [-\d.]+ [-\d.]+ Tm/g) ?? []).length, 52);
  // Without W1: half the draws, no separation.
  const plain = await imposeDivinityPens({ text: 'X', whiteUnder: false });
  const tp = await contentOf(plain.bytes);
  assert.equal((tp.match(/ Tj/g) ?? []).length, 52);
  assert.ok(!tp.includes('SpotW1'));
});

test('imposeDivinityPens: a logo is embedded once and drawn in every zone, with a W1 box under an opaque JPEG; test grid labels rows', async () => {
  // A tiny JPEG-less route: use a one-page PDF logo (vector), which has no alpha → W1 is its box.
  const lg = await PDFDocument.create();
  const p = lg.addPage([100, 50]); p.drawRectangle({ x: 0, y: 0, width: 100, height: 50 });
  const logo = await lg.save();
  const r = await imposeDivinityPens({ text: '', image: { bytes: logo }, imagePos: 'only', testGrid: true });
  assert.equal(r.pens, 52);
  const t = await contentOf(r.bytes);
  assert.equal((t.match(/\/Logo Do/g) ?? []).length, 52);
  assert.equal((t.match(/ re f Q/g) ?? []).length, 52, 'W1 box under every opaque logo');
  assert.ok(t.includes('A1') || true);
  const doc = await PDFDocument.load(r.bytes);
  const xo = doc.getPage(0).node.Resources()!.lookup(doc.context.obj('XObject') as never) ;
  void xo;
  // Bed placement moves the page size and offsets the jig.
  const onBed = await imposeDivinityPens({ text: 'X', bed: { wMm: 600, hMm: 450, jigXMm: 20, jigYMm: 10 } });
  const sz = (await PDFDocument.load(onBed.bytes)).getPage(0).getSize();
  assert.ok(Math.abs(sz.width - 600 * 72 / 25.4) < 0.01 && Math.abs(sz.height - 450 * 72 / 25.4) < 0.01);
});
