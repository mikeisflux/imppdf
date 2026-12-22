import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFStream, PDFName, PDFArray, degrees } from 'pdf-lib';
import { imposeDivinityCalendar, calendarSheetOrder } from '../src/lib/imposition-toolkit/divinity-calendar.ts';

const PT = 72;
// A page is told apart by a 1 × 1 pt black square at a page-specific spot:
// page k's square sits at x = 10 + k, y = 10 (near its bottom-left corner).
async function book(n: number, trimW = 10.25, trimH = 8.5, bleed = 0) {
  const d = await PDFDocument.create();
  for (let k = 1; k <= n; k++) {
    const p = d.addPage([(trimW + 2 * bleed) * PT, (trimH + 2 * bleed) * PT]);
    if (bleed) p.setTrimBox(bleed * PT, bleed * PT, trimW * PT, trimH * PT);
    p.drawRectangle({ x: 10 + k, y: 10, width: 1, height: 1 });   // marker in MEDIA coordinates, bleed or not
  }
  return d.save();
}
// Find every placed page: the XObject form matrices in the content stream, as
// [a, d, e, f] (scale x, scale y, translate x, translate y) with the form name.
async function placements(bytes: Uint8Array, pageIdx: number) {
  const zlib = await import('node:zlib');
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIdx);
  const cs = page.node.normalizedEntries().Contents;
  let t = '';
  for (let i = 0; cs && i < cs.size(); i++) {
    const raw = (doc.context.lookup(cs.get(i), PDFStream) as unknown as { getContents(): Uint8Array }).getContents();
    try { t += zlib.inflateSync(Buffer.from(raw)).toString('latin1'); } catch { t += Buffer.from(raw).toString('latin1'); }
  }
  // pdf-lib writes the placement as several cm ops (translate, rotate, scale)
  // inside one q…Q before "/Name Do": compose them (CTM' = cm × CTM) into
  // one [a b c d e f].
  const out: { name: string; a: number; d: number; e: number; f: number }[] = [];
  for (const m of t.matchAll(/q\n((?:[-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ cm\n)+)\/(\S+) Do/g)) {
    let M = [1, 0, 0, 1, 0, 0];
    for (const c of m[1]!.trim().split('\n')) {
      const [a, b, cc, d, e, f] = c.replace(' cm', '').split(' ').map(Number) as number[];
      const [A, B, C, D, E, F] = M;
      M = [a! * A! + b! * C!, a! * B! + b! * D!, cc! * A! + d! * C!, cc! * B! + d! * D!, e! * A! + f! * C! + E!, e! * B! + f! * D! + F!];
    }
    out.push({ name: m[2]!, a: M[0]!, d: M[3]!, e: M[4]!, f: M[5]! });
  }
  // Map each form name to the source page it embeds, by its square's x.
  const xo = page.node.Resources()!.lookup(PDFName.of('XObject')) as unknown as { entries(): [PDFName, unknown][] } | undefined;
  const srcOf = new Map<string, number>();
  if (xo) for (const [k, ref] of xo.entries()) {
    const s = doc.context.lookup(ref as never, PDFStream) as unknown as { getContents(): Uint8Array; dict: { get(n: PDFName): unknown } };
    let c = ''; try { c = zlib.inflateSync(Buffer.from(s.getContents())).toString('latin1'); } catch { c = Buffer.from(s.getContents()).toString('latin1'); }
    const sq = /1 0 0 1 ([-\d.]+) ([-\d.]+) cm\n(?:.*\n)*?0 0 m\n0 1 l/.exec(c);   // the 1 × 1 marker: translate to (10+k, 10), then a unit path
    const bb = s.dict.get(PDFName.of('BBox')) as PDFArray | undefined;
    const bx = bb ? Number(bb.get(0).toString()) : 0;
    if (sq) srcOf.set(k.toString().slice(1), Math.round(+sq[1]! - bx - 10));
  }
  return out.map((p) => ({ ...p, src: srcOf.get(p.name) ?? -1, turned: p.a < 0 && p.d < 0 }));
}

test('calendarSheetOrder: saddle-stitch pairs for 8 pages', () => {
  assert.deepEqual(calendarSheetOrder(8), [
    { frontBottom: 1, frontTop: 8, backEven: 2, backOdd: 7 },
    { frontBottom: 3, frontTop: 6, backEven: 4, backOdd: 5 },
  ]);
});

test('imposeDivinityCalendar: 8 pages → 2 leaves on 12 × 18, front bottom upright, front top turned; long-edge back both turned', async () => {
  const r = await imposeDivinityCalendar(await book(8), { mode: 'flat', addMarks: false });
  assert.equal(r.sheets, 2); assert.equal(r.padded, 8); assert.deepEqual(r.problems, []);
  assert.equal(r.cover, null);
  const doc = await PDFDocument.load(r.interior);
  assert.equal(doc.getPageCount(), 4);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 12 * PT) < 0.01 && Math.abs(height - 18 * PT) < 0.01);
  const ox = (12 - 10.25) / 2 * PT, oy = (18 - 17) / 2 * PT, H = 8.5 * PT, W = 10.25 * PT;
  const f0 = await placements(r.interior, 0);
  assert.equal(f0.length, 2);
  const bottom = f0.find((p) => p.src === 1)!, top = f0.find((p) => p.src === 8)!;
  assert.ok(bottom && !bottom.turned && Math.abs(bottom.e - ox) < 0.01 && Math.abs(bottom.f - oy) < 0.01, 'page 1 upright on the bottom panel');
  assert.ok(top && top.turned && Math.abs(top.e - (ox + W)) < 0.01 && Math.abs(top.f - (oy + 2 * H)) < 0.01, 'page 8 turned 180° on the top panel');
  const b0 = await placements(r.interior, 1);
  const even = b0.find((p) => p.src === 2)!, odd = b0.find((p) => p.src === 7)!;
  assert.ok(even.turned && Math.abs(even.f - (oy + H)) < 0.01, 'page 2 turned on the bottom panel (long-edge flip)');
  assert.ok(odd.turned && Math.abs(odd.f - (oy + 2 * H)) < 0.01, 'page 7 turned on the top panel');
  // Sheet 2 front: 3 bottom, 6 top.
  const f1 = await placements(r.interior, 2);
  assert.deepEqual(f1.map((p) => p.src).sort(), [3, 6]);
  // Trim box is the flat.
  const tb = doc.getPage(0).getTrimBox();
  assert.ok(Math.abs(tb.width - W) < 0.01 && Math.abs(tb.height - 2 * H) < 0.01 && Math.abs(tb.x - ox) < 0.01);
});

test('imposeDivinityCalendar: short-edge flip puts the even page upright on TOP; padding and problems; no sheet = flat + bleed', async () => {
  const r = await imposeDivinityCalendar(await book(8), { mode: 'flat', flip: 'short', sheetWIn: null, sheetHIn: null, bleedIn: 0.125, addMarks: false });
  assert.equal(r.padded, 8); assert.equal(r.sheets, 2);
  const doc = await PDFDocument.load(r.interior);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 10.5 * PT) < 0.01 && Math.abs(height - 17.25 * PT) < 0.01);
  const b0 = await placements(r.interior, 1);
  const even = b0.find((p) => p.src === 2)!, odd = b0.find((p) => p.src === 7)!;
  const B = 0.125 * PT, H = 8.5 * PT;
  assert.ok(!even.turned && Math.abs(even.f - (B + H)) < 0.01, 'page 2 upright on the top panel');
  assert.ok(!odd.turned && Math.abs(odd.f - B) < 0.01, 'page 7 upright on the bottom panel');
  // A 6-page book pads to 8: sheet 1 carries 1, 8(blank), 2, 7(blank) — the blanks are simply not drawn.
  const six = await imposeDivinityCalendar(await book(6), { mode: 'flat', addMarks: false });
  assert.equal(six.padded, 8); assert.ok(six.problems[0]!.includes('padded to 8'));
  assert.deepEqual((await placements(six.interior, 0)).map((p) => p.src), [1]);
  assert.deepEqual((await placements(six.interior, 1)).map((p) => p.src), [2]);
  assert.deepEqual((await placements(six.interior, 3)).map((p) => p.src).sort(), [4, 5]);
});

test('imposeDivinityCalendar: a doc-bleed source lands with its TRIM on the panel at 1:1; a wrong trim is reported, not rescaled', async () => {
  const r = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125), { mode: 'flat', addMarks: true });
  assert.deepEqual(r.problems, []);
  const ox = (12 - 10.25) / 2 * PT, oy = 0.5 * PT, B = 0.125 * PT;
  const f0 = await placements(r.interior, 0);
  const p1 = f0.find((p) => p.src === 1)!;
  assert.ok(Math.abs(p1.a - 1) < 1e-6, 'never rescaled');
  assert.ok(Math.abs(p1.e - (ox - B)) < 0.01 && Math.abs(p1.f - (oy - B)) < 0.01, 'media box sits one bleed outside the panel so the trim is on it');
  const wrong = await imposeDivinityCalendar(await book(4, 8, 6), { mode: 'flat' });
  assert.ok(wrong.problems.some((m) => m.includes('8.00 × 6.00') && m.includes('never rescaled')));
  const w0 = await placements(wrong.interior, 0);
  assert.ok(Math.abs(w0[0]!.a - 1) < 1e-6);
});

test('imposeDivinityCalendar: the cover is its own 2-page PDF — front bottom, back turned on top; 2-page cover = front + back; 1 page = front only', async () => {
  const r = await imposeDivinityCalendar(await book(4), { mode: 'flat', cover: await book(4, 10.25, 8.5), addMarks: false });
  assert.ok(r.cover);
  const cdoc = await PDFDocument.load(r.cover!);
  assert.equal(cdoc.getPageCount(), 2);
  const f = await placements(r.cover!, 0);
  assert.deepEqual(f.map((p) => [p.src, p.turned]).sort(), [[1, false], [4, true]]);
  const b = await placements(r.cover!, 1);
  assert.deepEqual(b.map((p) => p.src).sort(), [2, 3]);
  const two = await imposeDivinityCalendar(await book(4), { mode: 'flat', cover: await book(2), addMarks: false });
  const tf = await placements(two.cover!, 0);
  assert.deepEqual(tf.map((p) => [p.src, p.turned]).sort(), [[1, false], [2, true]], 'page 2 of a 2-page cover is the BACK cover');
  assert.equal((await placements(two.cover!, 1)).length, 0, 'insides blank');
  const one = await imposeDivinityCalendar(await book(4), { mode: 'flat', cover: await book(1), addMarks: false });
  assert.equal((await placements(one.cover!, 0)).length, 1);
  const five = await imposeDivinityCalendar(await book(4), { mode: 'flat', cover: await book(5), addMarks: false });
  assert.ok(five.problems.some((m) => m.includes('only the first 4')));
});

test('fiery mode (default): single pages in order, the TOP bleed trimmed off every page, TrimBox written, nothing padded', async () => {
  const r = await imposeDivinityCalendar(await book(6, 10.25, 8.5, 0.125));
  assert.equal(r.pages, 6); assert.equal(r.padded, 8); assert.equal(r.sheets, 2); assert.equal(r.cover, null);
  assert.ok(r.problems.some((m) => m.includes('pads to 8')));
  const doc = await PDFDocument.load(r.interior);
  assert.equal(doc.getPageCount(), 6, 'the Fiery pads, not the file');
  const B = 0.125 * PT;
  for (const pg of doc.getPages()) {
    const m = pg.getMediaBox(), t = pg.getTrimBox();
    assert.ok(Math.abs(m.width - 10.5 * PT) < 0.01 && Math.abs(m.height - (8.75 * PT - B)) < 0.01, 'only the top bleed removed');
    assert.ok(Math.abs(m.x) < 0.01 && Math.abs(m.y) < 0.01, 'bottom and sides keep their bleed');
    assert.ok(Math.abs(t.x - B) < 0.01 && Math.abs(t.y - B) < 0.01 && Math.abs(t.width - 10.25 * PT) < 0.01 && Math.abs(t.height - 8.5 * PT) < 0.01);
    assert.ok(Math.abs(t.y + t.height - (m.y + m.height)) < 0.01, 'the trim is flush with the new top edge');
  }
  // Page content is untouched (edited in place): every page still carries its marker.
  const p = await placements(r.interior, 0);
  assert.equal(p.length, 0, 'no embedded forms — pages are the originals');
});

test('fiery mode: a page with no bleed is left whole and reported; a wrong trim is reported; /Rotate 90 trims the visual top (min x)', async () => {
  const r = await imposeDivinityCalendar(await book(4));
  const doc = await PDFDocument.load(r.interior);
  assert.ok(Math.abs(doc.getPage(0).getMediaBox().height - 8.5 * PT) < 0.01);
  assert.ok(r.problems.some((m) => m.includes('no bleed')));
  const wrong = await imposeDivinityCalendar(await book(4, 8, 6, 0.125));
  assert.ok(wrong.problems.some((m) => m.includes('8.00 × 6.00') && m.includes('never rescaled')));
  // Portrait media + /Rotate 90 displayed landscape: the displayed top edge is the media box's LEFT edge.
  const d = await PDFDocument.create();
  const pg = d.addPage([8.75 * PT, 10.5 * PT]); pg.setRotation(degrees(90)); pg.setTrimBox(9, 9, 8.5 * PT, 10.25 * PT);
  const rr = await imposeDivinityCalendar(await d.save());
  assert.ok(!rr.problems.some((m) => m.includes('trims') || m.includes('no bleed')), rr.problems.join(' | '));
  const m = (await PDFDocument.load(rr.interior)).getPage(0).getMediaBox();
  assert.ok(Math.abs(m.x - 9) < 0.01 && Math.abs(m.width - (8.75 * PT - 9)) < 0.01 && Math.abs(m.height - 10.5 * PT) < 0.01);
});

test('fiery mode: the cover is its own 4-page PDF — 2 pages become front, blank, blank, back; 5 pages are cut to 4; 1 page is front + 3 blanks', async () => {
  const two = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125), { cover: await book(2, 10.25, 8.5, 0.125) });
  const cd = await PDFDocument.load(two.cover!);
  assert.equal(cd.getPageCount(), 4);
  const marker = async (i: number) => (await placements(two.cover!, i)).length;   // 0 either way; use the content stream instead
  void marker;
  const sizes = cd.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
  assert.deepEqual(sizes, [[756, 621], [756, 621], [756, 621], [756, 621]], 'blanks are the trimmed page size');
  const hasInk = cd.getPages().map((p) => (p.node.normalizedEntries().Contents?.size() ?? 0) > 0);
  assert.deepEqual(hasInk, [true, false, false, true]);
  const five = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125), { cover: await book(5, 10.25, 8.5, 0.125) });
  assert.equal((await PDFDocument.load(five.cover!)).getPageCount(), 4);
  assert.ok(five.problems.some((m) => m.includes('only the first 4')));
  const one = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125), { cover: await book(1, 10.25, 8.5, 0.125) });
  const od = await PDFDocument.load(one.cover!);
  assert.deepEqual(od.getPages().map((p) => (p.node.normalizedEntries().Contents?.size() ?? 0) > 0), [true, false, false, false]);
});
