// Copies the pdf.js worker into /public so the browser can load it at a stable
// path (/pdf.worker.min.mjs). Runs on prebuild/predev so it tracks the
// installed pdfjs-dist version. Keep public/pdf.worker.min.mjs committed too so
// the app works even if this script is skipped.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs';
const dest = 'public/pdf.worker.min.mjs';
try {
  if (!existsSync('public')) mkdirSync('public');
  if (existsSync(src)) { copyFileSync(src, dest); console.log('[copy-pdf-worker] copied', dest); }
  else console.warn('[copy-pdf-worker] source not found:', src);
} catch (e) { console.warn('[copy-pdf-worker] failed:', e.message); }
