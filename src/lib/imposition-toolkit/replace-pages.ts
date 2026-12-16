/* Replace Pages — swap chosen pages of a document for pages from other PDFs.
 *
 * Each replacement names a page of the working document (1-indexed) and the
 * PDF that supplies the new page: either one page of it (`srcPage`, default 1)
 * or all of its pages in the one slot (`whole`). The rest of the document
 * keeps its order and its page boxes untouched; a replacement page comes in
 * at its own size. A page number past the end of the document is left alone,
 * which is what makes the same step safe to run over a batch of files whose
 * lengths differ: every file gets the replacements its pages allow.          */

export interface PageReplacement {
  page: number;              // 1-indexed page of the working document to replace
  file: Uint8Array;          // the PDF that supplies the new page(s)
  srcPage?: number;          // 1-indexed page of that PDF (default 1)
  whole?: boolean;           // put ALL of that PDF's pages in place of the one page
}

export interface ReplaceResult { bytes: Uint8Array; replaced: number; skipped: number[]; }

export async function replacePages(bytes: Uint8Array, reps: PageReplacement[]): Promise<ReplaceResult> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = src.getPageCount();
  const out = await PDFDocument.create();
  const own = await out.copyPages(src, src.getPageIndices());
  // Last replacement for a page wins; one load per distinct upload.
  const byPage = new Map<number, PageReplacement>();
  const skipped: number[] = [];
  for (const r of reps) {
    const p = Math.round(r.page);
    if (!r.file?.length || !Number.isFinite(p)) continue;
    if (p < 1 || p > n) { skipped.push(p); continue; }
    byPage.set(p, r);
  }
  const docs = new Map<Uint8Array, import('pdf-lib').PDFDocument>();
  const loadOf = async (b: Uint8Array) => {
    let d = docs.get(b);
    if (!d) { d = await PDFDocument.load(b.slice(), { ignoreEncryption: true }); docs.set(b, d); }
    return d;
  };
  let replaced = 0;
  for (let i = 0; i < n; i++) {
    const r = byPage.get(i + 1);
    if (!r) { out.addPage(own[i]!); continue; }
    const d = await loadOf(r.file);
    const m = d.getPageCount();
    const idx = r.whole ? d.getPageIndices() : [Math.min(m, Math.max(1, Math.round(r.srcPage ?? 1))) - 1];
    const pages = await out.copyPages(d, idx);
    for (const pg of pages) out.addPage(pg);
    replaced++;
  }
  return { bytes: await out.save(), replaced, skipped };
}
