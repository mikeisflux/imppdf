import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFStream, PDFName, PDFArray, degrees, rgb } from 'pdf-lib';
import { artPrintToCard } from '../src/lib/imposition-toolkit/art-print-to-card.ts';

const PT = 72;
/** The shop's art print: a 12 × 18 canvas with the art box centred, a marker square at the art's lower-left corner. */
async function print(n = 1, canvas: [number, number] = [12, 18], art: [number, number] = [11, 17], trimBox = false, rot = 0) {
  const d = await PDFDocument.create();
  for (let k = 0; k < n; k++) {
    const p = d.addPage([canvas[0] * PT, canvas[1] * PT]);
    const ax = (canvas[0] - art[0]) / 2 * PT, ay = (canvas[1] - art[1]) / 2 * PT;
    p.drawRectangle({ x: ax, y: ay, width: art[0] * PT, height: art[1] * PT, color: rgb(0.2, 0.4, 0.8) });
    p.drawRectangle({ x: ax + 5, y: ay + 5, width: 1, height: 1, color: rgb(0, 0, 0) });   // marker
    if (trimBox) p.setTrimBox(ax, ay, art[0] * PT, art[1] * PT);
    if (rot) p.setRotation(degrees(rot));
  }
  return d.save();
}
async function form(bytes: Uint8Array, idx = 0) {
  const zlib = await import('node:zlib');
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(idx);
  const cs = page.node.normalizedEntries().Contents!;
  let t = '';
  for (let i = 0; i < cs.size(); i++) { const raw = (doc.context.lookup(cs.get(i), PDFStream) as unknown as { getContents(): Uint8Array }).getContents(); try { t += zlib.inflateSync(Buffer.from(raw)).toString('latin1'); } catch { t += Buffer.from(raw).toString('latin1'); } }
  let M = [1, 0, 0, 1, 0, 0];
  const m = /q\n((?:[-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ cm\n)+)\/(\S+) Do/.exec(t)!;
  for (const c of m[1]!.trim().split('\n')) { const [a, b, cc, d, e, f] = c.replace(' cm', '').split(' ').map(Number) as number[]; const [A, B, C, D, E, F] = M; M = [a! * A! + b! * C!, a! * B! + b! * D!, cc! * A! + d! * C!, cc! * B! + d! * D!, e! * A! + f! * C! + E!, e! * B! + f! * D! + F!]; }
  const xo = page.node.Resources()!.lookup(PDFName.of('XObject')) as unknown as { entries(): [PDFName, unknown][] };
  const [, ref] = xo.entries()[0]!;
  const s = doc.context.lookup(ref as never, PDFStream) as unknown as { dict: { get(n: PDFName): unknown } };
  const bb = (s.dict.get(PDFName.of('BBox')) as PDFArray).asArray().map((v) => Number(v.toString()));
  return { M, bbox: bb, page };
}

test('11 × 17 on 12 × 18 → 2.625 × 3.625 page, trim 2.5 × 3.5; only the art box is embedded; cover-fitted and centred', async () => {
  const r = await artPrintToCard(await print(3));
  assert.equal(r.pages, 3); assert.deepEqual(r.problems, []);
  const { M, bbox, page } = await form(r.bytes);
  const { width, height } = page.getSize();
  assert.ok(Math.abs(width - 2.625 * PT) < 0.01 && Math.abs(height - 3.625 * PT) < 0.01);
  const tb = page.getTrimBox();
  assert.ok(Math.abs(tb.x - 4.5) < 0.01 && Math.abs(tb.y - 4.5) < 0.01 && Math.abs(tb.width - 2.5 * PT) < 0.01 && Math.abs(tb.height - 3.5 * PT) < 0.01);
  // The embedded form is clipped to the art box: 11 × 17 centred on 12 × 18 → (36, 36)…(828, 1260).
  assert.deepEqual(bbox.map((v) => Math.round(v)), [36, 36, 828, 1260]);
  // Cover: scale = max(2.625/11, 3.625/17) = 0.2386 (width-bound); drawn 2.625 × 4.057, centred → y = (3.625 − 4.057)/2 = −0.216".
  const s = 2.625 / 11;
  assert.ok(Math.abs(M[0]! - s) < 1e-4 && Math.abs(M[3]! - s) < 1e-4, 'uniform scale');
  // pdf-lib's clipped form carries its own Matrix [1 0 0 1 −36 −36], so the placement is the box's own origin.
  assert.ok(Math.abs(M[4]!) < 0.05, 'the art box lands at x = 0');
  assert.ok(Math.abs(M[5]! - (3.625 * PT - 17 * PT * s) / 2) < 0.05, 'centred vertically, long ends cropped evenly');
  assert.equal((await PDFDocument.load(r.bytes)).getPageCount(), 3);
});

test('a print with a TrimBox is cut at it; contain keeps the whole print; stretch fills exactly', async () => {
  const r = await artPrintToCard(await print(1, [12, 18], [11.25, 17.25], true), { fit: 'contain' });
  const { M, bbox } = await form(r.bytes);
  assert.deepEqual(bbox.map((v) => +v.toFixed(1)), [27, 27, 837, 1269]);
  const s = 3.625 / 17.25;   // height-bound
  assert.ok(Math.abs(M[0]! - s) < 1e-4 && Math.abs(M[3]! - s) < 1e-4);
  assert.ok(Math.abs(M[5]!) < 0.05 && Math.abs(M[4]! - (2.625 * PT - 11.25 * PT * s) / 2) < 0.05, 'full height, centred across');
  const st = await artPrintToCard(await print(1), { fit: 'stretch' });
  const f = await form(st.bytes);
  assert.ok(Math.abs(f.M[0]! - 2.625 / 11) < 1e-4 && Math.abs(f.M[3]! - 3.625 / 17) < 1e-4, 'independent axes');
});

test('a landscape print is turned 90° onto the portrait card; a /Rotate 90 print is read as displayed; a page smaller than the art box uses the whole page', async () => {
  const r = await artPrintToCard(await print(1, [18, 12], [17, 11]));
  const { M, bbox } = await form(r.bytes);
  assert.deepEqual(bbox.map((v) => Math.round(v)), [36, 36, 1260, 828], 'the typed 11 × 17 follows the landscape canvas as 17 × 11');
  assert.ok(Math.abs(M[0]!) < 1e-6 && Math.abs(M[3]!) < 1e-6 && Math.abs(Math.abs(M[1]!) - 2.625 / 11) < 1e-4, 'turned a quarter, scaled to the card width');
  const off = await artPrintToCard(await print(1, [18, 12], [17, 11]), { autoRotate: false });
  const f = await form(off.bytes);
  assert.ok(Math.abs(f.M[0]! - 3.625 / 11) < 1e-4, 'not turned: cover on the 17-wide art is height-bound');
  // /Rotate 90 on a portrait 12 × 18 canvas displays landscape; the typed 11 × 17 box is swapped in media space and the art lands turned to suit the card.
  const rr = await artPrintToCard(await print(1, [12, 18], [11, 17], false, 90));
  assert.deepEqual(rr.problems, []);
  const g = await form(rr.bytes);
  assert.deepEqual(g.bbox.map((v) => Math.round(v)), [36, 36, 828, 1260], 'the box is the same 11 × 17 in media space');
  assert.ok(Math.abs(g.M[0]! - 2.625 / 11) < 1e-4 && Math.abs(g.M[3]! - 2.625 / 11) < 1e-4, 'a 90° display turn plus a 90° auto-turn back = upright');
  const small = await artPrintToCard(await print(1, [8.5, 11], [8, 10]));
  assert.ok(small.problems[0]!.includes('smaller than'));
});

test('bleed 0 writes no BleedBox; card size and bleed are honoured', async () => {
  const r = await artPrintToCard(await print(1), { cardWIn: 2.48, cardHIn: 3.46, bleedIn: 0.125 });
  const doc = await PDFDocument.load(r.bytes);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 2.73 * PT) < 0.01 && Math.abs(height - 3.71 * PT) < 0.01);
  const z = await artPrintToCard(await print(1), { bleedIn: 0 });
  const p = (await PDFDocument.load(z.bytes)).getPage(0);
  assert.ok(Math.abs(p.getWidth() - 2.5 * PT) < 0.01);
  assert.equal(p.node.get(PDFName.of('BleedBox')), undefined);
});
