import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { replacePages } from '../src/lib/imposition-toolkit/replace-pages.ts';

// Pages are told apart by their size: page k of a doc made here is (100 + k) wide.
async function pdfOf(n: number, tag: number) {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage([100 + tag * 10 + i, 300]);
  return d.save();
}
const widths = async (b: Uint8Array) => (await PDFDocument.load(b)).getPages().map((p) => p.getWidth());

test('replacePages: one page swapped for page 1 of the upload, the rest untouched and in order', async () => {
  const doc = await pdfOf(4, 0);            // 100,101,102,103
  const rep = await pdfOf(2, 5);            // 150,151
  const r = await replacePages(doc, [{ page: 3, file: rep }]);
  assert.deepEqual(await widths(r.bytes), [100, 101, 150, 103]);
  assert.equal(r.replaced, 1); assert.deepEqual(r.skipped, []);
});

test('replacePages: a chosen source page, the whole upload in one slot, several pages at once, last one wins', async () => {
  const doc = await pdfOf(4, 0);
  const a = await pdfOf(3, 5), b = await pdfOf(2, 7);   // 150..152, 170,171
  const r = await replacePages(doc, [
    { page: 1, file: a, srcPage: 3 },
    { page: 2, file: b, whole: true },
    { page: 4, file: a, srcPage: 1 },
    { page: 4, file: b, srcPage: 2 },   // overrides the one above
  ]);
  assert.deepEqual(await widths(r.bytes), [152, 170, 171, 102, 171]);
  assert.equal(r.replaced, 3);
});

test('replacePages: pages past the end are skipped (bulk safety), bad rows ignored, source page clamped', async () => {
  const doc = await pdfOf(2, 0);
  const a = await pdfOf(2, 5);
  const r = await replacePages(doc, [
    { page: 9, file: a },
    { page: 2, file: a, srcPage: 40 },        // clamped to the last page of the upload
    { page: 1, file: new Uint8Array() },      // no file: ignored
  ]);
  assert.deepEqual(await widths(r.bytes), [100, 151]);
  assert.deepEqual(r.skipped, [9]);
  assert.equal(r.replaced, 1);
});
