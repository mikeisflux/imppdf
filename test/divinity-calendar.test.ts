import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFStream, PDFName, PDFArray, degrees } from 'pdf-lib';
import { imposeDivinityCalendar, calendarSheetOrder } from '../src/lib/imposition-toolkit/divinity-calendar.ts';

const PT = 72;
// A page is told apart by a 1 × 1 pt black square at a page-specific spot:
// page k's square sits at x = 10 + k, y = 10 (media coordinates).
// `spun`: the page as the shop's file has it — portrait 8.5 × 10.25, spun 90°
// left (the content's top on the left; the marker still sits at (10+k, 10)).
async function book(n: number, trimW = 10.25, trimH = 8.5, bleed = 0, spun = false) {
  const d = await PDFDocument.create();
  for (let k = 1; k <= n; k++) {
    const [w, h] = spun ? [trimH, trimW] : [trimW, trimH];
    const p = d.addPage([(w + 2 * bleed) * PT, (h + 2 * bleed) * PT]);
    if (bleed) p.setTrimBox(bleed * PT, bleed * PT, w * PT, h * PT);
    p.drawRectangle({ x: 10 + k, y: 10, width: 1, height: 1 });
  }
  return d.save();
}
const box = (p: { getMediaBox(): { x: number; y: number; width: number; height: number } }) => { const m = p.getMediaBox(); return [m.x, m.y, m.width, m.height].map((v) => +(v / PT).toFixed(3)); };
const inked = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPages().map((p) => (p.node.normalizedEntries().Contents?.size() ?? 0) > 0);

// Find every placed page: the XObject form matrices in the content stream, as
// [a, d, e, f] with the form name, composed from pdf-lib's chained cm ops.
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
  const out: { name: string; a: number; b: number; c: number; d: number; e: number; f: number }[] = [];
  for (const m of t.matchAll(/q\n((?:[-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ cm\n)+)\/(\S+) Do/g)) {
    let M = [1, 0, 0, 1, 0, 0];
    for (const c of m[1]!.trim().split('\n')) {
      const [a, b, cc, d, e, f] = c.replace(' cm', '').split(' ').map(Number) as number[];
      const [A, B, C, D, E, F] = M;
      M = [a! * A! + b! * C!, a! * B! + b! * D!, cc! * A! + d! * C!, cc! * B! + d! * D!, e! * A! + f! * C! + E!, e! * B! + f! * D! + F!];
    }
    out.push({ name: m[2]!, a: M[0]!, b: M[1]!, c: M[2]!, d: M[3]!, e: M[4]!, f: M[5]! });
  }
  const xo = page.node.Resources()!.lookup(PDFName.of('XObject')) as unknown as { entries(): [PDFName, unknown][] } | undefined;
  const srcOf = new Map<string, number>();
  if (xo) for (const [k, ref] of xo.entries()) {
    const s = doc.context.lookup(ref as never, PDFStream) as unknown as { getContents(): Uint8Array; dict: { get(n: PDFName): unknown } };
    let c = ''; try { c = zlib.inflateSync(Buffer.from(s.getContents())).toString('latin1'); } catch { c = Buffer.from(s.getContents()).toString('latin1'); }
    const sq = /1 0 0 1 ([-\d.]+) ([-\d.]+) cm\n(?:.*\n)*?0 0 m\n0 1 l/.exec(c);
    const bb = s.dict.get(PDFName.of('BBox')) as PDFArray | undefined;
    const bx = bb ? Number(bb.get(0).toString()) : 0;
    if (sq) srcOf.set(k.toString().slice(1), Math.round(+sq[1]! - bx - 10));
  }
  // Rotation of the placed form, clockwise degrees as displayed.
  const rotCw = (p: { a: number; b: number; c: number; d: number }) => Math.abs(p.a - 1) < 1e-6 && Math.abs(p.d - 1) < 1e-6 ? 0 : p.a < -0.5 && p.d < -0.5 ? 180 : p.b > 0.5 ? 270 : 90;
  return out.map((p) => ({ ...p, src: srcOf.get(p.name) ?? -1, turned: p.a < 0 && p.d < 0, rot: rotCw(p) }));
}

test('calendarSheetOrder: saddle-stitch pairs for 8 pages', () => {
  assert.deepEqual(calendarSheetOrder(8), [
    { frontBottom: 1, frontTop: 8, backEven: 2, backOdd: 7 },
    { frontBottom: 3, frontTop: 6, backEven: 4, backOdd: 5 },
  ]);
});

/* ── Fiery mode (default): the shop's spun file ─────────────────────────── */

test('fiery: a 12-page spun file → 4-page cover (1, 2, 11, 12) + 8-page interior, spine bleed trimmed LEFT on odd pages and RIGHT on even, nothing padded', async () => {
  const r = await imposeDivinityCalendar(await book(12, 10.25, 8.5, 0.125, true));
  assert.deepEqual(r.coverPages, [1, 2, 11, 12]);
  assert.equal(r.pages, 8); assert.equal(r.padded, 8); assert.equal(r.sheets, 2);
  assert.deepEqual(r.problems, []);
  const idoc = await PDFDocument.load(r.interior);
  assert.equal(idoc.getPageCount(), 8);
  const B = 0.125;
  idoc.getPages().forEach((p, i) => {
    const t = p.getTrimBox();
    // Sideways page: media 8.75 × 10.5, trim 8.5 × 10.25 at (B, B).
    if (i % 2 === 0) assert.deepEqual(box(p), [B, 0, 8.75 - B, 10.5], `odd page ${i + 1}: left bleed off`);
    else assert.deepEqual(box(p), [0, 0, 8.75 - B, 10.5], `even page ${i + 1}: right bleed off`);
    assert.ok(Math.abs(t.x - B * PT) < 0.01 && Math.abs(t.y - B * PT) < 0.01 && Math.abs(t.width - 8.5 * PT) < 0.01 && Math.abs(t.height - 10.25 * PT) < 0.01);
    assert.equal(p.getRotation().angle, 0, 'no /Rotate added to a page that is already sideways');
  });
  // The interior pages are the originals 3..10 (their markers), edited in place — no embedded forms.
  assert.equal((await placements(r.interior, 0)).length, 0);
  const cdoc = await PDFDocument.load(r.cover!);
  assert.equal(cdoc.getPageCount(), 4);
  assert.deepEqual(await inked(r.cover!), [true, true, true, true]);
  assert.deepEqual(cdoc.getPages().map(box), [[B, 0, 8.75 - B, 10.5], [0, 0, 8.75 - B, 10.5], [B, 0, 8.75 - B, 10.5], [0, 0, 8.75 - B, 10.5]]);
});

test('fiery: cover from the first + last page (insides blank); no cover; a file too short for a cover', async () => {
  const two = await imposeDivinityCalendar(await book(10, 10.25, 8.5, 0.125, true), { coverFrom: 'file2' });
  assert.deepEqual(two.coverPages, [1, 10]); assert.equal(two.pages, 8);
  assert.deepEqual(await inked(two.cover!), [true, false, false, true]);
  const cd = await PDFDocument.load(two.cover!);
  assert.deepEqual(cd.getPages().map(box), [[0.125, 0, 8.625, 10.5], [0, 0, 8.625, 10.5], [0, 0, 8.625, 10.5], [0, 0, 8.625, 10.5]], 'blanks take the front page\'s size; the back keeps its right-edge trim');
  const none = await imposeDivinityCalendar(await book(8, 10.25, 8.5, 0.125, true), { coverFrom: 'none' });
  assert.equal(none.cover, null); assert.equal(none.pages, 8); assert.deepEqual(none.coverPages, []);
  const short = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125, true));
  assert.equal(short.cover, null); assert.equal(short.pages, 4);
  assert.ok(short.problems.some((m) => m.includes('not enough')));
});

test('fiery: a separate cover upload — 2 pages become front, blank, blank, back; 5 are cut to 4; 1 is front + 3 blanks', async () => {
  const file = await book(8, 10.25, 8.5, 0.125, true);
  const two = await imposeDivinityCalendar(file, { coverFrom: 'upload', cover: await book(2, 10.25, 8.5, 0.125, true) });
  assert.deepEqual(await inked(two.cover!), [true, false, false, true]);
  assert.equal(two.pages, 8, 'the whole file is interior');
  const five = await imposeDivinityCalendar(file, { coverFrom: 'upload', cover: await book(5, 10.25, 8.5, 0.125, true) });
  assert.equal((await PDFDocument.load(five.cover!)).getPageCount(), 4);
  assert.ok(five.problems.some((m) => m.includes('only the first 4')));
  const one = await imposeDivinityCalendar(file, { coverFrom: 'upload', cover: await book(1, 10.25, 8.5, 0.125, true) });
  assert.deepEqual(await inked(one.cover!), [true, false, false, false]);
  const noUpload = await imposeDivinityCalendar(file, { coverFrom: 'upload' });
  assert.equal(noUpload.cover, null);
});

test('fiery: upright landscape pages are spun 90° left (/Rotate 270) and reported; the spine edge follows the spin; the Fiery pads', async () => {
  const r = await imposeDivinityCalendar(await book(6, 10.25, 8.5, 0.125), { coverFrom: 'none' });
  assert.equal(r.pages, 6); assert.equal(r.padded, 8);
  assert.ok(r.problems.some((m) => m.includes('spun 90° left')));
  assert.ok(r.problems.some((m) => m.includes('pads to 8')));
  const doc = await PDFDocument.load(r.interior);
  assert.equal(doc.getPageCount(), 6, 'the Fiery pads, not the file');
  const B = 0.125;
  doc.getPages().forEach((p, i) => {
    assert.equal(p.getRotation().angle, 270);
    // Spun left, the media TOP edge is displayed on the LEFT (odd pages) and the BOTTOM on the RIGHT (even).
    if (i % 2 === 0) assert.deepEqual(box(p), [0, 0, 10.5, 8.75 - B], `odd page ${i + 1}: top bleed off`);
    else assert.deepEqual(box(p), [0, B, 10.5, 8.75 - B], `even page ${i + 1}: bottom bleed off`);
  });
});

test('fiery: a page with no bleed is left whole and reported; a wrong trim is reported, never rescaled; /Rotate 90 input maps its edges', async () => {
  const r = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0, true), { coverFrom: 'none' });
  assert.deepEqual(box((await PDFDocument.load(r.interior)).getPage(0)), [0, 0, 8.5, 10.25]);
  assert.ok(r.problems.some((m) => m.includes('no bleed')));
  const wrong = await imposeDivinityCalendar(await book(4, 8, 6, 0.125, true), { coverFrom: 'none' });
  assert.ok(wrong.problems.some((m) => m.includes('6.00 × 8.00') && m.includes('never rescaled')));
  // Landscape media 10.5 × 8.75 with /Rotate 90 displays as portrait with the media BOTTOM on the left:
  // page 1 (odd) loses its bottom bleed, page 2 (even) its top.
  const d = await PDFDocument.create();
  for (let k = 0; k < 2; k++) { const pg = d.addPage([10.5 * PT, 8.75 * PT]); pg.setRotation(degrees(90)); pg.setTrimBox(9, 9, 10.25 * PT, 8.5 * PT); }
  const rr = await imposeDivinityCalendar(await d.save(), { coverFrom: 'none' });
  assert.ok(!rr.problems.some((m) => m.includes('trims') || m.includes('no bleed') || m.includes('spun')), rr.problems.join(' | '));
  const pages = (await PDFDocument.load(rr.interior)).getPages();
  assert.deepEqual(box(pages[0]!), [0, 0.125, 10.5, 8.625]);
  assert.deepEqual(box(pages[1]!), [0, 0, 10.5, 8.625]);
});

/* ── Flat mode: the leaves imposed here ─────────────────────────────────── */

test('flat: 8 interior pages → 2 leaves on 12 × 18, front both upright (odd below, even above), long-edge back both turned; cover off the file', async () => {
  const r = await imposeDivinityCalendar(await book(12), { mode: 'flat', addMarks: false });
  assert.equal(r.sheets, 2); assert.equal(r.padded, 8); assert.deepEqual(r.coverPages, [1, 2, 11, 12]);
  assert.deepEqual(r.problems, []);
  const doc = await PDFDocument.load(r.interior);
  assert.equal(doc.getPageCount(), 4);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 12 * PT) < 0.01 && Math.abs(height - 18 * PT) < 0.01);
  const ox = (12 - 10.25) / 2 * PT, oy = (18 - 17) / 2 * PT, H = 8.5 * PT, W = 10.25 * PT;
  // Interior page k is source page k + 2.
  const f0 = await placements(r.interior, 0);
  const bottom = f0.find((p) => p.src === 3)!, top = f0.find((p) => p.src === 10)!;
  assert.ok(bottom && bottom.rot === 0 && Math.abs(bottom.e - ox) < 0.01 && Math.abs(bottom.f - oy) < 0.01, 'page 1 upright on the bottom panel');
  assert.ok(top && top.rot === 0 && Math.abs(top.e - ox) < 0.01 && Math.abs(top.f - (oy + H)) < 0.01, 'page 8 upright on the top panel (its bottom at the fold)');
  const b0 = await placements(r.interior, 1);
  const even = b0.find((p) => p.src === 4)!, odd = b0.find((p) => p.src === 9)!;
  assert.ok(even.rot === 180 && Math.abs(even.e - (ox + W)) < 0.01 && Math.abs(even.f - (oy + H)) < 0.01, 'page 2 turned on the bottom panel');
  assert.ok(odd.rot === 180 && Math.abs(odd.f - (oy + 2 * H)) < 0.01, 'page 7 turned on the top panel');
  assert.deepEqual((await placements(r.interior, 2)).map((p) => p.src).sort(), [5, 8]);
  const tb = doc.getPage(0).getTrimBox();
  assert.ok(Math.abs(tb.width - W) < 0.01 && Math.abs(tb.height - 2 * H) < 0.01 && Math.abs(tb.x - ox) < 0.01);
  // Cover: front (1) below, back (12) above on the front side; 2 and 11 on the back.
  const cf = await placements(r.cover!, 0);
  assert.deepEqual(cf.map((p) => [p.src, p.rot]).sort(), [[1, 0], [12, 0]]);
  assert.deepEqual((await placements(r.cover!, 1)).map((p) => p.src).sort(), [11, 2]);
});

test('flat: short-edge flip puts both back panels upright, even on top; padding; no sheet = flat + bleed; blanks are not drawn', async () => {
  const r = await imposeDivinityCalendar(await book(8), { mode: 'flat', coverFrom: 'none', flip: 'short', sheetWIn: null, sheetHIn: null, bleedIn: 0.125, addMarks: false });
  assert.equal(r.padded, 8); assert.equal(r.sheets, 2);
  const doc = await PDFDocument.load(r.interior);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 10.5 * PT) < 0.01 && Math.abs(height - 17.25 * PT) < 0.01);
  const b0 = await placements(r.interior, 1);
  const even = b0.find((p) => p.src === 2)!, odd = b0.find((p) => p.src === 7)!;
  const B = 0.125 * PT, H = 8.5 * PT;
  assert.ok(even.rot === 0 && Math.abs(even.f - (B + H)) < 0.01, 'page 2 upright on the top panel');
  assert.ok(odd.rot === 0 && Math.abs(odd.f - B) < 0.01, 'page 7 upright on the bottom panel');
  const six = await imposeDivinityCalendar(await book(6), { mode: 'flat', coverFrom: 'none', addMarks: false });
  assert.equal(six.padded, 8); assert.ok(six.problems[0]!.includes('padded to 8'));
  assert.deepEqual((await placements(six.interior, 0)).map((p) => p.src), [1]);
  assert.deepEqual((await placements(six.interior, 1)).map((p) => p.src), [2]);
  assert.deepEqual((await placements(six.interior, 3)).map((p) => p.src).sort(), [4, 5]);
});

test('flat: a doc-bleed source lands with its TRIM on the panel at 1:1; SPUN pages are un-spun (90° clockwise) onto the panel; a wrong trim is reported', async () => {
  const r = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125), { mode: 'flat', coverFrom: 'none', addMarks: true });
  assert.deepEqual(r.problems, []);
  const ox = (12 - 10.25) / 2 * PT, oy = 0.5 * PT, B = 0.125 * PT;
  const p1 = (await placements(r.interior, 0)).find((p) => p.src === 1)!;
  assert.ok(Math.abs(p1.a - 1) < 1e-6, 'never rescaled');
  assert.ok(Math.abs(p1.e - (ox - B)) < 0.01 && Math.abs(p1.f - (oy - B)) < 0.01, 'media box sits one bleed outside the panel so the trim is on it');
  // The shop's spun file: page 1 (sideways, top on the left) is drawn turned 90° clockwise, upright on the bottom panel.
  const s = await imposeDivinityCalendar(await book(4, 10.25, 8.5, 0.125, true), { mode: 'flat', coverFrom: 'none', addMarks: false });
  assert.deepEqual(s.problems, []);
  const sp = await placements(s.interior, 0);
  const s1 = sp.find((p) => p.src === 1)!, s4 = sp.find((p) => p.src === 4)!;
  assert.equal(s1.rot, 90, 'spun page turned back 90° clockwise');
  // A 90° CW turn of the 8.75 × 10.5 media box anchored so its bbox is (ox − B, oy − B)…(ox + W + B, oy + H + B):
  // pdf-lib's anchor is the box's top-left corner → (ox − B, oy − B + 8.75").
  assert.ok(Math.abs(s1.e - (ox - B)) < 0.01 && Math.abs(s1.f - (oy - B + 8.75 * PT)) < 0.01, `anchor ${s1.e},${s1.f}`);
  assert.equal(s4.rot, 90);
  assert.ok(Math.abs(s4.f - (oy + 8.5 * PT - B + 8.75 * PT)) < 0.01, 'page 4 upright on the top panel');
  const wrong = await imposeDivinityCalendar(await book(4, 8, 6), { mode: 'flat', coverFrom: 'none' });
  assert.ok(wrong.problems.some((m) => m.includes('8.00 × 6.00') && m.includes('never rescaled')));
});
