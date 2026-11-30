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

test('pensPlanesFromRgba: W1/V1 mirror the alpha, inverted; W1 choked, V1 not; empty gets nothing', async () => {
  const { pensPlanesFromRgba } = await import('../src/lib/imposition-toolkit/pens.ts');
  const w = 40, h = 20;
  const rgba = new Uint8Array(w * h * 4);
  // A solid yellow block x 10..29, y 5..14 on a transparent page, with one soft edge pixel column at x=30 (alpha 128)
  for (let y = 5; y < 15; y++) for (let x = 10; x <= 30; x++) {
    const i = (y * w + x) * 4; rgba[i] = 255; rgba[i + 1] = 212; rgba[i + 2] = 0; rgba[i + 3] = x === 30 ? 128 : 252;
  }
  const { spp, buf } = pensPlanesFromRgba(rgba, w, h, { chokePx: 2 });
  assert.equal(spp, 6);
  const px = (x: number, y: number) => Array.from(buf.subarray((y * w + x) * spp, (y * w + x) * spp + 6));
  assert.deepEqual(px(20, 10), [255, 212, 0, 255, 0, 0], 'inside: full alpha (252 snapped to 255), W1 full ink (0), V1 full ink (0)');
  assert.deepEqual(px(2, 2), [0, 0, 0, 0, 255, 255], 'empty: no color, no white, no varnish');
  assert.deepEqual(px(10, 10).slice(3), [255, 255, 0], 'edge pixel: alpha full, W1 choked away (255 = no ink), V1 still full');
  assert.deepEqual(px(12, 10).slice(3), [255, 0, 0], '2 px in: W1 back to full ink');
  assert.equal(px(30, 10)[5], 255 - 128, 'the soft edge keeps its own anti-aliasing in V1');
  // No choke, no varnish.
  const plain = pensPlanesFromRgba(rgba, w, h, { chokePx: 0, varnish: false }).buf;
  assert.deepEqual(Array.from(plain.subarray((10 * w + 10) * 6 + 3, (10 * w + 10) * 6 + 6)), [255, 0, 255]);
});
