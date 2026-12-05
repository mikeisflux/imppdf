'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPdfInfo, getPageSizes, shufflePages, downloadPdf, downloadFile, setPdfJobInfo, mergePdfs } from '@/lib/imposition-toolkit/impose';
import type { PdfPageInfo } from '@/lib/imposition-toolkit/impose';
import { rasterizePdfThumbs, rasterizePdfSheets, type RenderedSheet } from '@/lib/imposition-toolkit/page-thumbs';
import { findOp } from './operations';
import {
  makeStep, runPipeline, splitStep, runSplit, serialStep, runSerial, serialRange, buildJdf, resolveName,
  listWorkflows, saveWorkflow, deleteWorkflow, workflowToSteps,
  type StepType, type WorkflowStep, type SavedWorkflow,
} from './steps';
import { Ic, ChooseOperation, ChooseOperationBar, StepCard, paperName, fmtIn, type Unit } from './panels';
import {
  loadSettings, persistSettings, DEFAULT_SETTINGS, SettingsModal, JobInfoModal, PageManagerModal,
  BatchModal, QualityMenu, loadDefaultJob, EMPTY_JOB, useCountdown, Modal,
  type AppSettings, type JobInfo, type PreviewQuality, type BatchFile,
} from './modals';
import { PreflightInspector, runPreflightChecks, VdpWizard, type PfReport } from './inspector-wizards';
import { EditPdfModal } from './edit-pdf';
import { TemplateLibrary } from './template-library';
import { useHistory } from './use-history';
import './press.css';

interface LoadedFile { name: string; bytes: Uint8Array; info: PdfPageInfo; }

export interface PressUsage { authenticated: boolean; isPro: boolean; remaining: number; limit: number; cooldownUntil?: number; }

// Sheets rendered per quality tier (preview only — exports are always complete).
const QUALITY_PX: Record<PreviewQuality, number> = { auto: 0, ultralow: 520, low: 820, standard: 1240, high: 1900 };

const HIDE_BY_FEATURE: Record<string, string[]> = {
  advancedTools: ['distort', 'slugline', 'foldmarks', 'regmarks', 'collating', 'omr', 'gathering', 'laymarks', 'dimensions', 'whitevarnish', 'braille'],
  watermark: ['watermark'],
  bleedMaker: ['bleed'],
};

export function PressEditor({ initialOp, usage, onUpgrade, onSignIn, gateExport }: {
  initialOp?: string | null;
  usage?: PressUsage;
  onUpgrade?: React.ReactNode;
  onSignIn?: React.ReactNode;
  // Returns true when an export (Download / Print / Batch item) may proceed;
  // records the consumption. When it returns false the host shows its paywall.
  gateExport?: () => boolean;
}) {
  // Paper by default (the site's theme); the toggle is remembered.
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    try { const t = localStorage.getItem('pp_theme'); if (t === 'dark' || t === 'light') setTheme(t); } catch { /* private mode */ }
  }, []);
  useEffect(() => { try { localStorage.setItem('pp_theme', theme); } catch { /* full */ } }, [theme]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [steps, setSteps, history] = useHistory<WorkflowStep[]>(() => {
    const op = findOp(initialOp ?? null);
    return op ? [makeStep(op.id)] : [];
  });
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [srcThumbs, setSrcThumbs] = useState<string[]>([]);
  const [pageSizes, setPageSizes] = useState<{ wPt: number; hPt: number }[]>([]);
  const [sheets, setSheets] = useState<RenderedSheet[]>([]);
  const [totalSheets, setTotalSheets] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [jobInfo, setJobInfo] = useState<JobInfo>(EMPTY_JOB);
  const [inspector, setInspector] = useState<{ open: boolean; running: boolean; report: PfReport | null }>({ open: false, running: false, report: null });

  // Viewer state
  const [zoom, setZoom] = useState(1);
  const [paused, setPaused] = useState(false);
  const [showNumbers, setShowNumbers] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [fillBg, setFillBg] = useState(true);
  const [drag, setDrag] = useState(false);
  const [currentSheet, setCurrentSheet] = useState(1);
  const [modal, setModal] = useState<null | 'settings' | 'jobinfo' | 'pagemanager' | 'batch' | 'templates' | 'vdp' | 'editpdf' | 'loadworkflow'>(null);
  const [menu, setMenu] = useState<null | 'quality' | 'file' | 'load'>(null);
  const [adding, setAdding] = useState(false);
  // Tool-picker view state (lives in the toolbar's Choose Operation segment)
  const [toolView, setToolView] = useState<'grid' | 'list'>('grid');
  const [toolQuery, setToolQuery] = useState('');
  const [toolSearchOpen, setToolSearchOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const outBytesRef = useRef<Uint8Array | null>(null);
  const renderSeq = useRef(0);

  // ── Undo / redo keyboard shortcuts (Ctrl/⌘-Z, Ctrl/⌘-Shift-Z, Ctrl-Y) ──────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      // Let text fields keep their own native undo.
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); history.redo(); }
      else if (k === 'z') { e.preventDefault(); history.undo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history.undo, history.redo]);

  // ── Settings persistence + session restore ─────────────────────────────────
  useEffect(() => {
    const s = loadSettings();
    setSettings(s);
    setJobInfo(loadDefaultJob());
    if (s.features.sessionRestore) {
      try {
        const sess = JSON.parse(localStorage.getItem('pp_session') || 'null');
        if (sess?.steps?.length) setSteps(workflowToSteps({ name: '', savedAt: 0, steps: sess.steps }));
      } catch { /* ignore */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const updateSettings = useCallback((s: AppSettings) => { setSettings(s); persistSettings(s); }, []);
  useEffect(() => {
    if (!settings.features.sessionRestore) return;
    try { localStorage.setItem('pp_session', JSON.stringify({ steps: steps.map((st) => ({ type: st.type, s: { ...st.s, files: [], stamp: null } })) })); } catch { /* full */ }
  }, [steps, settings.features.sessionRestore]);

  const unit = settings.unit;
  const setUnit = (u: Unit) => updateSettings({ ...settings, unit: u });

  // ── File loading ────────────────────────────────────────────────────────────
  const loadFile = useCallback(async (f: File) => {
    setError('');
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const info = await getPdfInfo(bytes);
      setFile({ name: f.name, bytes, info });
    } catch { setError('Could not read that PDF.'); }
  }, []);
  // Add Files accepts multiple PDFs: merge the picked files (appending to the
  // document already loaded, if any) into one working document.
  const onPick = async (files: FileList | null) => {
    const list = files ? Array.from(files) : [];
    if (!list.length) return;
    setError('');
    try {
      // An image (PNG/JPEG) becomes a one-page PDF at its real size — its own
      // resolution when it declares one, else 300 dpi — so a sticker sheet or
      // a scan lands on the bed 1:1 instead of at 72 dpi.
      const picked = await Promise.all(list.map(async (f) => {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const isImg = /^image\//.test(f.type) || /\.(png|jpe?g)$/i.test(f.name);
        if (!isImg) return bytes;
        const { imageToPdfAtSize } = await import('@/lib/imposition-toolkit/impose');
        return new Uint8Array(await imageToPdfAtSize(bytes, f.type));
      }));
      const parts = file ? [file.bytes, ...picked] : picked;
      const bytes = parts.length > 1 ? await mergePdfs(parts) : parts[0]!;
      const info = await getPdfInfo(bytes);
      const name = parts.length > 1 ? 'combined.pdf' : list[0]!.name;
      setFile({ name, bytes, info });
    } catch { setError('Could not read those PDFs.'); }
  };

  useEffect(() => {
    let cancelled = false;
    if (!file) { setSrcThumbs([]); setPageSizes([]); return; }
    rasterizePdfThumbs(file.bytes).then((t) => { if (!cancelled) setSrcThumbs(t); }).catch(() => {});
    getPageSizes(file.bytes).then((s) => { if (!cancelled) setPageSizes(s); }).catch(() => {});
    return () => { cancelled = true; };
  }, [file]);

  const openPreflight = useCallback((bytes: Uint8Array | null) => {
    if (!bytes) { setInspector({ open: true, running: false, report: null }); return; }
    setInspector({ open: true, running: true, report: null });
    runPreflightChecks(bytes)
      .then((report) => setInspector({ open: true, running: false, report }))
      .catch(() => setInspector({ open: true, running: false, report: null }));
  }, []);

  // ── Steps helpers ───────────────────────────────────────────────────────────
  const visibleHidden = useMemo(() => {
    const hidden = new Set(settings.hiddenTools);
    for (const [feat, ids] of Object.entries(HIDE_BY_FEATURE)) {
      if (!settings.features[feat as keyof AppSettings['features']]) ids.forEach((i) => hidden.add(i));
    }
    return [...hidden];
  }, [settings]);

  const addStep = (type: StepType) => {
    setAdding(false);
    if (type === 'preflight') { openPreflight(file?.bytes ?? null); return; }
    if (type === 'datamerge') { setModal('vdp'); return; }
    if (type === 'editpdf') { if (file) setModal('editpdf'); return; }
    setSteps((s) => [...s.map((st) => ({ ...st, collapsed: true })), makeStep(type)]);
  };
  const layerEntries = useMemo(() => steps
    .filter((st) => typeof st.s.layer === 'string' && st.s.layer.trim())
    .map((st) => ({ name: st.s.layer as string, stepLabel: findOp(st.type)?.label ?? st.type, stepId: st.id, enabled: st.enabled })), [steps]);
  const toggleLayer = (stepId: string) => setSteps((s) => s.map((st) => (st.id === stepId ? { ...st, enabled: !st.enabled } : st)));
  const changeStep = (i: number, next: WorkflowStep) => setSteps((s) => s.map((st, j) => (j === i ? next : st)));
  const removeStep = (i: number) => setSteps((s) => s.filter((_, j) => j !== i));
  const moveStep = (i: number, dir: -1 | 1) => setSteps((s) => {
    const j = i + dir;
    if (j < 0 || j >= s.length) return s;
    const c = [...s]; const t = c[i]!; c[i] = c[j]!; c[j] = t;
    return c;
  });

  // Steps as actually run (inject the file name for slug tokens).
  const pipelineSteps = useMemo(() => steps.map((st) =>
    st.type === 'slugline' ? { ...st, s: { ...st.s, fileName: file?.name ?? '' } } : st,
  ), [steps, file]);

  // ── Live preview ────────────────────────────────────────────────────────────
  const stepsSig = useMemo(() => JSON.stringify(steps.map((st) => [st.type, st.enabled, st.s])), [steps]);
  useEffect(() => {
    if (!file || paused) return;
    const seq = ++renderSeq.current;
    const t = setTimeout(async () => {
      setRendering(true); setError('');
      try {
        const out = await runPipeline(file.bytes, pipelineSteps);
        if (seq !== renderSeq.current) return;
        outBytesRef.current = out;
        const px = settings.previewQuality === 'auto'
          ? (file.info.count > 16 ? 700 : 1000)
          : QUALITY_PX[settings.previewQuality];
        // Preview every sheet — never cap the count.
        const r = await rasterizePdfSheets(out, { maxPx: px, fillWhite: fillBg });
        if (seq !== renderSeq.current) return;
        setSheets(r.sheets); setTotalSheets(r.total);
      } catch (e) {
        if (seq === renderSeq.current) setError(e instanceof Error ? e.message : 'Processing failed');
      } finally {
        if (seq === renderSeq.current) setRendering(false);
      }
    }, 450);
    return () => clearTimeout(t);
  }, [file, stepsSig, pipelineSteps, paused, fillBg, settings.previewQuality]);

  // Track the sheet nearest the top of the viewport for the page pill.
  const onCanvasScroll = () => {
    const el = canvasRef.current; if (!el) return;
    const kids = el.querySelectorAll('[data-sheet]');
    let best = 1, bestD = Infinity;
    kids.forEach((k) => {
      const r = (k as HTMLElement).getBoundingClientRect();
      const d = Math.abs(r.top - el.getBoundingClientRect().top - 20);
      if (d < bestD) { bestD = d; best = +(k as HTMLElement).dataset.sheet!; }
    });
    setCurrentSheet(best);
  };

  const fitToWindow = () => {
    const el = canvasRef.current;
    if (!el || !sheets.length) return;
    const sh = sheets[0]!;
    const availH = el.clientHeight - 90, availW = el.clientWidth - 70;
    const baseH = 260, baseW = 260 * (sh.wPt / sh.hPt);
    setZoom(Math.max(0.2, Math.min(availH / baseH, availW / baseW, 4)));
  };

  // ── Export ──────────────────────────────────────────────────────────────────
  const toolLabel = useMemo(() => {
    const first = steps.find((st) => findOp(st.type));
    return first ? findOp(first.type)!.label.replace(/\s+/g, '') : 'Pipeline';
  }, [steps]);

  const outPaper = sheets.length ? paperName(sheets[0]!.wPt / 72, sheets[0]!.hPt / 72) : file ? paperName(file.info.widthIn, file.info.heightIn) : '';

  async function buildFinal(bytes?: Uint8Array): Promise<Uint8Array> {
    const hasEncrypt = steps.some((st) => st.enabled && st.type === 'pdftools' && st.s.op === 'encrypt' && st.s.userPassword?.trim());
    let out = bytes ?? await runPipeline(file!.bytes, pipelineSteps, true);
    if (!hasEncrypt && Object.values(jobInfo).some((v) => v.trim())) out = await setPdfJobInfo(out, jobInfo);
    return out;
  }
  /* PDF Repair rewrites a finished file in place — same pages, same layout, same
   * name. A repaired file is meant to REPLACE the broken one in the hot folder,
   * so appending "-PDFRepair" (or any other name-template token) would leave the
   * operator guessing which of two files the press should get. When every
   * enabled step is a repair, the output keeps the source's exact file name. */
  const repairOnly = useMemo(() => {
    // Fixers, not impositions: they correct a finished job in place. Both are
    // meant to REPLACE the broken file in the hot folder.
    const FIXERS = new Set(['pdfrepair', 'mediafix']);
    const on = steps.filter((st) => st.enabled);
    return on.length > 0 && on.every((st) => FIXERS.has(st.type));
  }, [steps]);
  /* The finisher runs once more inside downloadPdf. Hand it the repair step's
   * thumbnail settings so the operator's choice survives that last pass. */
  const finishOpts = useMemo(() => {
    const st = steps.find((x) => x.enabled && x.type === 'pdfrepair');
    return st ? {
      noThumbnails: st.s.thumbnails === false,
      thumbPx: st.s.thumbPx ?? 128, maxThumbPages: st.s.maxThumbPages ?? 32,
    } : undefined;
  }, [steps]);
  const namedOutput = () => repairOnly && file ? file.name : resolveName(settings.nameTemplate, {
    fileName: file?.name ?? 'output', tool: toolLabel, pages: totalSheets || file?.info.count || 0,
    paperSize: outPaper, custom: settings.customText,
  });

  async function doDownload() {
    if (!file || rendering) return;
    if (gateExport && !gateExport()) return;
    try {
      setRendering(true);
      const out = await buildFinal();
      const serial = serialStep(steps);
      const sp = splitStep(steps);
      if (serial) {
        // Numbered limited-edition run: emit ONE file per serial number, one at a
        // time (memory-safe — never a giant concatenated PDF). Zero-pad the index
        // so the files sort correctly in a Fiery hot folder.
        const { total } = serialRange(serial.s);
        const width = String(total).length;
        const baseName = namedOutput().replace(/\.pdf$/i, '');
        await runSerial(out, serial, async (copy, n, tot) => {
          downloadPdf(copy, `${baseName}_${String(n).padStart(width, '0')}of${tot}.pdf`, finishOpts);
          await new Promise((r) => setTimeout(r, 300));   // let the browser flush each download
        });
      } else if (sp) {
        /* Split: every part finished like any export, then ONE zip. Firing a
           download per part gets all but the first blocked by the browser. */
        const parts = await runSplit(out, sp);
        const base = namedOutput().replace(/\.pdf$/i, '');
        const width = String(Math.max(1, ...parts.map((p) => p.last))).length;
        const pad = (n: number) => String(n).padStart(width, '0');
        const { finalizePdfForExport } = await import('@/lib/imposition-toolkit/pdf-finish');
        const finished = await Promise.all(parts.map(async (p) => {
          let b = p.bytes;
          try { b = await finalizePdfForExport(p.bytes, { creator: 'ImpositionPDF', ...finishOpts }); } catch { /* unfinished beats nothing */ }
          return { name: `${base}-p${p.first === p.last ? pad(p.first) : `${pad(p.first)}-${pad(p.last)}`}.pdf`, bytes: b };
        }));
        if (finished.length === 1) downloadFile(finished[0]!.bytes, finished[0]!.name, 'application/pdf');
        else {
          const { zipStore } = await import('@/lib/imposition-toolkit/zip');
          downloadFile(zipStore(finished), `${base}-split.zip`, 'application/zip');
        }
      } else {
        downloadPdf(out, namedOutput(), finishOpts);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Export failed'); }
    finally { setRendering(false); }
  }

  async function doPrint() {
    if (!file) return;
    if (gateExport && !gateExport()) return;
    try {
      const out = await buildFinal();
      const url = URL.createObjectURL(new Blob([out as BlobPart], { type: 'application/pdf' }));
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
      frame.src = url;
      frame.onload = () => {
        try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank'); }
        setTimeout(() => { document.body.removeChild(frame); URL.revokeObjectURL(url); }, 60000);
      };
      document.body.appendChild(frame);
    } catch (e) { setError(e instanceof Error ? e.message : 'Print failed'); }
  }

  function downloadJdf() {
    if (!file || !sheets.length) return;
    const cutter = steps.find((st) => st.enabled && (st.type === 'cuttermarks' || st.type === 'regmarks'));
    const dims = sheets.map((sh) => ({ wPt: sh.wPt, hPt: sh.hPt }));
    // Preview may be capped — extend by repeating the last sheet size.
    while (dims.length < totalSheets) dims.push(dims[dims.length - 1]!);
    const xml = buildJdf({
      fileName: `${file.name.replace(/\.pdf$/i, '')}-${steps.map((st) => findOp(st.type)?.label.replace(/\s+/g, '')).filter(Boolean).join('-')}.pdf`,
      sheets: dims,
      cutMarginPt: (cutter?.s.marginIn ?? 0.2) * 72,
    });
    downloadFile(new TextEncoder().encode(xml), namedOutput().replace(/\.pdf$/, '.jdf'), 'application/vnd.cip4-jdf+xml');
  }

  async function runBatch(files: BatchFile[], progress: (d: number, t: number) => void) {
    // Process and download each file ONE AT A TIME — never accumulate all
    // outputs and never zip them. A single ZIP buffer over several large books
    // exceeds the typed-array size limit (~2GB) and errors out, and it wastes
    // memory. Streaming one output at a time keeps peak memory low and delivers
    // each finished PDF as its own file.
    for (let i = 0; i < files.length; i++) {
      progress(i, files.length);
      const f = files[i]!;
      // Read this file's bytes only now (from its File handle), process, and
      // download it, then let everything for this file be reclaimed before the
      // next. Peak memory is ~one source + one output — it can't run out on a
      // large batch, and each finished book downloads as it completes.
      let bytes = f.bytes ?? new Uint8Array(await f.file!.arrayBuffer());
      const out = await runPipeline(bytes, pipelineSteps, true);
      bytes = null as unknown as Uint8Array;                       // release the source
      downloadPdf(out, repairOnly ? f.name
        : resolveName(settings.nameTemplate, { fileName: f.name, tool: toolLabel, pages: 0, paperSize: outPaper, custom: settings.customText }), finishOpts);
      // Yield so the browser flushes this download (rapid ones aren't dropped)
      // and the GC can reclaim the output before the next file is read.
      await new Promise((r) => setTimeout(r, 400));
    }
    progress(files.length, files.length);
  }

  // Preflight auto-fix: replace the SOURCE document with a corrected copy.
  // Arm the editor with a source document from a tool that supplies its own art
  // (e.g. Divinity Box uploads its panels in-panel). Sets the working file even
  // when none is loaded, so preview/export can run.
  async function loadSourceBytes(bytes: Uint8Array, name: string) {
    try {
      const info = await getPdfInfo(bytes);
      setFile({ name, bytes, info });
      setSheets([]); setTotalSheets(0); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the file.'); }
  }

  async function applyPreflightFix(bytes: Uint8Array, label: string) {
    if (!file) return;
    try {
      const info = await getPdfInfo(bytes);
      setFile({ ...file, bytes, info });
      setError('');
      // Fixes edit the loaded file, not the workflow — but clear stale output.
      setSheets([]); setTotalSheets(0);
      // Re-run preflight on the corrected file so the report reflects the fix.
      if (inspector.open) openPreflight(bytes);
    } catch (e) { setError(e instanceof Error ? e.message : `${label} failed`); }
  }

  // Page-manager apply: reorder/delete/duplicate the SOURCE document.
  async function applyPageOrder(order: number[]) {
    if (!file) return;
    try {
      const next = await shufflePages(file.bytes, order.map((i) => i + 1).join(','));
      const info = await getPdfInfo(next);
      setFile({ ...file, bytes: next, info });
    } catch (e) { setError(e instanceof Error ? e.message : 'Reorder failed'); }
  }
  async function downloadPageOrder(order: number[]) {
    if (!file) return;
    if (gateExport && !gateExport()) return;
    try {
      const next = await shufflePages(file.bytes, order.map((i) => i + 1).join(','));
      downloadPdf(next, file.name.replace(/\.pdf$/i, '') + '-pages.pdf');
    } catch { /* surfaced via preview */ }
  }

  const cooldownLeft = useCountdown(usage?.cooldownUntil ?? 0);
  void cooldownLeft;

  const sheet1 = sheets[0];
  const pillW = sheet1 ? sheet1.wPt / 72 : file?.info.widthIn ?? 0;
  const pillH = sheet1 ? sheet1.hPt / 72 : file?.info.heightIn ?? 0;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className={`pe ${theme === 'dark' ? 'pe-dark' : ''}`}>
      {/* App bar */}
      <div className="pe-appbar">
        <a className="pe-brand" href="/" title="Back to home" style={{ textDecoration: 'none', color: 'inherit' }}><span className="pe-brand-mark"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden><rect x="6" y="6" width="12" height="12" fill="currentColor" /><path d="M6 1v3M18 1v3M6 20v3M18 20v3M1 6h3M20 6h3M1 18h3M20 18h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></span>ImpositionPDF</a>
        <div style={{ position: 'relative' }}>
          <button className="pe-filemenu" onClick={() => setMenu(menu === 'file' ? null : 'file')}>File <Ic name="chevron" size={14} /></button>
          {menu === 'file' && (
            <div className="pe-menu pe-menu-left pe-filemenu-dd" onMouseLeave={() => setMenu(null)}>
              <button className="pe-menu-row" onClick={() => { inputRef.current?.click(); setMenu(null); }}>
                <Ic name="addfiles" size={16} /> Add Files…
              </button>
              <button className="pe-menu-row" onClick={() => { folderRef.current?.click(); setMenu(null); }}>
                <Ic name="folder" size={16} /> Add Folder…
              </button>
              <button className="pe-menu-row" disabled={!steps.length} onClick={() => { setModal('batch'); setMenu(null); }}>
                <Ic name="batch" size={16} /> Batch Process…
              </button>
              <button className="pe-menu-row" onClick={() => { setModal('templates'); setMenu(null); }}>
                <Ic name="booklet" size={16} /> Templates…
              </button>
              <button className="pe-menu-row" onClick={() => { setModal('loadworkflow'); setMenu(null); }}>
                <Ic name="save" size={16} /> Load Workflow…
              </button>
              <div className="pe-menu-sep" />
              <a className="pe-menu-row" href="/guide" target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                <Ic name="booklet" size={16} /> Guide
              </a>
              <div className="pe-menu-sep" />
              <a className="pe-menu-row" href="/account" target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                <Ic name="settings" size={16} /> My Account
              </a>
              <a className="pe-menu-row" href="/contact" target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                <Ic name="help" size={16} /> Contact Support
              </a>
              <div className="pe-menu-sep" />
              <button className="pe-menu-row pe-menu-danger" onClick={() => {
                setSteps([]); setFile(null); setSheets([]); setTotalSheets(0); setInspector((s) => ({ ...s, open: false })); setMenu(null);
              }}>
                <Ic name="trash" size={16} /> Clear All
              </button>
            </div>
          )}
        </div>
        <div className="pe-appbar-right">
          {settings.features.dpiPreflight && <span className="pe-usage" title={`DPI preflight target: ${settings.dpiProfile}`}>{settings.dpiProfile.toUpperCase()}</span>}
          {usage && (usage.isPro ? <span className="pe-usage pe-pro">✦ Pro · unlimited</span> : <span className="pe-usage">{usage.remaining} free download{usage.remaining === 1 ? '' : 's'} left</span>)}
          {onUpgrade}
          {onSignIn ?? <span className="pe-signin"><Ic name="user" size={16} /> Sign In</span>}
          {file && <span className="pe-filepill"><Ic name="file" size={15} /><span className="pe-filename">{file.name}</span><Ic name="chevron" size={14} /></span>}
          <button className="pe-iconbtn" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} title="Toggle theme">{theme === 'dark' ? '☀' : '☾'}</button>
          <span className="pe-lang"><Ic name="globe" size={16} /> EN</span>
        </div>
      </div>

      {/* Toolbar: Choose Operation segment (over the side panel) + preview tools */}
      <div className="pe-toolbar">
        <div className="pe-toolbar-left">
          <ChooseOperationBar
            title={adding ? 'Choose Next Step' : 'Choose Operation'}
            view={toolView} onView={(v) => { setToolView(v); if (steps.length && !adding) setAdding(true); }}
            query={toolQuery} onQuery={setToolQuery}
            searching={toolSearchOpen} onSearching={(v) => { setToolSearchOpen(v); if (v && steps.length && !adding) setAdding(true); }}
            onBrowseTemplates={() => setModal('templates')}
          />
        </div>
        <div className="pe-toolbar-main">
        <button className="pe-iconbtn" title="Undo (Ctrl+Z)" onClick={history.undo} disabled={!history.canUndo} style={{ fontSize: 17 }}>↶</button>
        <button className="pe-iconbtn" title="Redo (Ctrl+Shift+Z)" onClick={history.redo} disabled={!history.canRedo} style={{ fontSize: 17 }}>↷</button>
        <span className="pe-tb-div" />
        <button className="pe-iconbtn" title="Fit to window" onClick={fitToWindow}><Ic name="fit" size={18} /></button>
        <button className="pe-iconbtn" title="Zoom in" onClick={() => setZoom((z) => Math.min(4, z + 0.15))}><Ic name="zoomin" size={18} /></button>
        <button className="pe-iconbtn" title="Zoom out" onClick={() => setZoom((z) => Math.max(0.2, z - 0.15))}><Ic name="zoomout" size={18} /></button>
        <span className="pe-tb-div" />
        <button className={`pe-iconbtn ${paused ? 'pe-active' : ''}`} title={paused ? 'Resume live preview' : 'Pause live preview'} onClick={() => setPaused((p) => !p)}><Ic name={paused ? 'play' : 'pause'} size={18} /></button>
        <span className="pe-tb-div" />
        <button className={`pe-iconbtn ${showNumbers ? 'pe-active' : ''}`} title="Overlay page numbers" onClick={() => setShowNumbers((v) => !v)}><Ic name="hash" size={18} /></button>
        <button className={`pe-iconbtn ${settings.showCutBlocks ? 'pe-active' : ''}`} title="Show JDF cut blocks" onClick={() => updateSettings({ ...settings, showCutBlocks: !settings.showCutBlocks })}><Ic name="layers" size={18} /></button>
        <button className={`pe-iconbtn ${showRules ? 'pe-active' : ''}`} title="Draw rules" onClick={() => setShowRules((v) => !v)}><Ic name="rules" size={18} /></button>
        <button className={`pe-iconbtn ${fillBg ? 'pe-active' : ''}`} title="Fill background" onClick={() => setFillBg((v) => !v)}><Ic name="fillbg" size={18} /></button>
        <button className="pe-iconbtn" title="Settings" onClick={() => setModal('settings')}><Ic name="settings" size={18} /></button>
        <button className="pe-iconbtn" title="Job info" onClick={() => setModal('jobinfo')}><Ic name="info" size={18} /></button>
        <button className="pe-iconbtn" title="Page manager" disabled={!file} onClick={() => setModal('pagemanager')}><Ic name="columns" size={18} /></button>
        <button className="pe-tb-chip pe-tb-chip-btn" title="Download JDF" disabled={!file || !sheets.length} onClick={downloadJdf}><Ic name="jdf" size={16} /> JDF</button>
        <div className="pe-tb-right">
          <div style={{ position: 'relative' }}>
            <button className="pe-tb-chip pe-tb-chip-btn" onClick={() => setMenu(menu === 'quality' ? null : 'quality')}>
              <i className="pe-menu-dot" style={{ background: 'var(--pe-violet)' }} />
              {settings.previewQuality === 'auto' ? 'Auto' : settings.previewQuality === 'ultralow' ? 'Ultra Low' : settings.previewQuality[0]!.toUpperCase() + settings.previewQuality.slice(1)}
              <Ic name="chevron" size={13} />
            </button>
            {menu === 'quality' && <QualityMenu value={settings.previewQuality} onChange={(q) => updateSettings({ ...settings, previewQuality: q })} onClose={() => setMenu(null)} />}
          </div>
          <button className="pe-tb-chip pe-tb-chip-btn" disabled={!steps.length} onClick={() => setModal('batch')}>
            <Ic name="batch" size={15} /> Batch {!usage?.isPro && <span className="pe-crown"><Ic name="crown" size={13} /></span>}
          </button>
          <button className="pe-btn pe-btn-print" disabled={!file} onClick={doPrint}><Ic name="print" size={16} /> Print</button>
          <button className="pe-btn pe-btn-dl" disabled={!file || rendering} onClick={doDownload}>
            <Ic name="download" size={16} /> {rendering ? '…' : 'Download'}
          </button>
          <button className="pe-iconbtn" title="Clear operations" disabled={!steps.length} onClick={() => setSteps([])}><Ic name="eraser" size={17} /></button>
        </div>
        </div>
      </div>

      {/* Body */}
      <div className="pe-body">
        <aside className="pe-side">
          {steps.length === 0 || adding ? (
            <>
              {adding && (
                <button className="pe-back" style={{ marginBottom: 10 }} onClick={() => setAdding(false)}><Ic name="back" size={14} /> Back to workflow</button>
              )}
              <ChooseOperation
                showTips={adding}
                view={toolView}
                query={toolQuery}
                onSelect={addStep}
                hidden={visibleHidden}
                onToggleHidden={(id, hide) => updateSettings({
                  ...settings,
                  hiddenTools: hide ? [...settings.hiddenTools, id] : settings.hiddenTools.filter((t) => t !== id),
                })}
              />
            </>
          ) : (
            <>
              {steps.map((st, i) => (
                <React.Fragment key={st.id}>
                  {i > 0 && <div className="pe-step-connector"><i /></div>}
                  <StepCard
                    step={st} index={i} unit={unit} onUnit={setUnit} pageCount={file?.info.count}
                    thumbs={srcThumbs} pageSizes={pageSizes} layerEntries={layerEntries} onToggleLayer={toggleLayer} sourceBytes={file?.bytes ?? null}
                    onApplyFix={applyPreflightFix} onLoadSource={loadSourceBytes}
                    onChange={(next) => changeStep(i, next)}
                    onRemove={() => removeStep(i)}
                    onMove={(dir) => moveStep(i, dir)}
                    onBack={() => setSteps([])}
                    single={steps.length === 1}
                    canUp={i > 0} canDown={i < steps.length - 1}
                  />
                </React.Fragment>
              ))}
              <div className="pe-panel-foot">
                <button className="pe-foot-btn pe-foot-add" onClick={() => setAdding(true)}><Ic name="addstep" size={15} /> ADD STEP</button>
                <button className="pe-foot-btn pe-foot-save" onClick={() => {
                  const name = window.prompt('Workflow name', 'My workflow');
                  if (name) saveWorkflow(name, steps);
                }}><Ic name="save" size={15} /> SAVE WORKFLOW</button>
              </div>
            </>
          )}
        </aside>

        <main ref={canvasRef} className={`pe-canvas-wrap ${fillBg ? '' : 'pe-nofill'}`} onScroll={onCanvasScroll}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); onPick(e.dataTransfer.files); }}>
          {!file ? (
            <div className={`pe-drop ${drag ? 'pe-dragging' : ''}`}>
              <Ic name="download" size={40} />
              <div className="pe-drop-title">Drop a PDF to start</div>
              <div style={{ fontSize: 13 }}>Processed locally — nothing is uploaded.</div>
              <button className="pe-drop-btn" onClick={() => inputRef.current?.click()}>Choose PDF</button>
            </div>
          ) : (
            <>
              <div className="pe-sheets">
                {sheets.map((sh, si) => {
                  const baseH = 260 * zoom;
                  const w = baseH * (sh.wPt / sh.hPt), h = baseH;
                  const pxPerIn = w / (sh.wPt / 72);
                  const spacingPx = Math.max(4, settings.rulerSpacingIn * pxPerIn);
                  const cutM = (steps.find((st) => st.enabled && (st.type === 'cuttermarks' || st.type === 'regmarks'))?.s.marginIn ?? 0.2) * pxPerIn;
                  return (
                    <div key={si} data-sheet={si + 1} className={`pe-sheet ${fillBg ? '' : 'pe-sheet-clear'}`} style={{ width: w, height: h }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={sh.url} alt={`Sheet ${si + 1}`} draggable={false} />
                      {showRules && (
                        <span className="pe-rules" style={{
                          backgroundSize: `${spacingPx}px ${spacingPx}px`,
                          backgroundPosition: settings.rulerOrigin === 'tl' ? '0 0' : settings.rulerOrigin === 'tr' ? '100% 0' : settings.rulerOrigin === 'bl' ? '0 100%' : '100% 100%',
                        }} />
                      )}
                      {settings.showCutBlocks && (
                        <span className="pe-cutblock" style={{ inset: cutM, borderColor: settings.cutBlockColor }} />
                      )}
                      {showNumbers && <span className="pe-sheetnum">{si + 1}{totalSheets > 1 ? ` · ${si % 2 === 0 ? 'A' : 'B'}` : ''}</span>}
                    </div>
                  );
                })}
              </div>
              {totalSheets > sheets.length && (
                <div className="pe-more-note">Preview shows the first {sheets.length} of {totalSheets} sheets — exports always include every sheet.</div>
              )}
              {rendering && <div className="pe-rendering"><span className="pe-spin" /> Imposing…</div>}
              {paused && <div className="pe-paused-note"><Ic name="pause" size={13} /> Live preview paused</div>}
              {error && <div className="pe-error">{error}</div>}
            </>
          )}

          {file && sheets.length > 0 && (
            <div className="pe-pill">
              <Ic name="file" size={14} /> <b>PAGE {currentSheet}</b>
              <span className="pe-pill-badge">{outPaper.toUpperCase()}</span>
              <span style={{ opacity: 0.5 }}>·</span>
              <span className="pe-violet-dot">⤢</span>
              <b>{fmtIn(pillH, unit)} × {fmtIn(pillW, unit)}</b> <span style={{ opacity: 0.6 }}>{unit}</span>
              <Ic name="info" size={13} />
            </div>
          )}
        </main>
        {inspector.open && (
          <PreflightInspector report={inspector.report} running={inspector.running}
            sourceBytes={file?.bytes ?? null} onApplyFix={applyPreflightFix}
            onClose={() => setInspector((s) => ({ ...s, open: false }))} />
        )}
      </div>

      <input ref={inputRef} type="file" accept="application/pdf,.pdf,image/png,image/jpeg,.png,.jpg,.jpeg" multiple hidden onChange={(e) => { const el = e.target; void onPick(el.files); el.value = ''; }} />
      <input ref={folderRef} type="file" hidden {...{ webkitdirectory: '', directory: '', mozdirectory: '' }}
        onChange={(e) => {
          const pdfs = Array.from(e.target.files ?? []).filter((f) => /\.pdf$/i.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
          if (pdfs[0]) void loadFile(pdfs[0]);
        }} />

      {/* Modals */}
      {modal === 'settings' && (
        <SettingsModal settings={settings} onChange={updateSettings} onClose={() => setModal(null)}
          exampleCtx={{ fileName: file?.name ?? 'MyDocument.pdf', tool: toolLabel, pages: totalSheets || 8, paperSize: outPaper || 'A3' }} />
      )}
      {modal === 'jobinfo' && (
        <JobInfoModal job={jobInfo} onChange={setJobInfo} onClose={() => setModal(null)} sourceBytes={file?.bytes ?? null}
          onFillSlugline={(text) => {
            setSteps((s) => {
              const i = s.findIndex((st) => st.type === 'slugline');
              if (i >= 0) return s.map((st, j) => (j === i ? { ...st, s: { ...st.s, text } } : st));
              const st = makeStep('slugline'); st.s.text = text;
              return [...s, st];
            });
          }} />
      )}
      {modal === 'pagemanager' && file && (
        <PageManagerModal thumbs={srcThumbs} pageCount={file.info.count} onClose={() => setModal(null)}
          onApply={applyPageOrder} onDownload={downloadPageOrder} />
      )}
      {modal === 'batch' && (
        <BatchModal initial={file ? [{ name: file.name, bytes: file.bytes }] : []} isPro={!!usage?.isPro}
          onClose={() => setModal(null)} onRun={runBatch} />
      )}
      {modal === 'templates' && (
        <TemplateLibrary onClose={() => setModal(null)} onApply={(next) => setSteps(next)} pageCount={file?.info.count ?? 30} />
      )}
      {modal === 'loadworkflow' && (
        <LoadWorkflowModal onClose={() => setModal(null)} onLoad={(w) => { setSteps(workflowToSteps(w)); setModal(null); }} />
      )}
      {modal === 'vdp' && (
        <VdpWizard onClose={() => setModal(null)} onDone={async (pdf, records) => {
          try {
            const info = await getPdfInfo(pdf);
            setFile({ name: `data-merge-${records}-records.pdf`, bytes: pdf, info });
          } catch { setError('Generated merge could not be loaded.'); }
        }} />
      )}
      {modal === 'editpdf' && file && (
        <EditPdfModal thumbs={srcThumbs} pageSizes={pageSizes} onClose={() => setModal(null)}
          onApply={async (transform) => {
            try {
              const next = await transform(file.bytes);
              const info = await getPdfInfo(next);
              setFile({ ...file, bytes: next, info });
            } catch (e) { setError(e instanceof Error ? e.message : 'Edit failed'); }
          }} />
      )}
    </div>
  );
}

// Load / delete workflows saved with SAVE WORKFLOW (stored in localStorage).
function LoadWorkflowModal({ onClose, onLoad }: { onClose: () => void; onLoad: (w: SavedWorkflow) => void }) {
  const [wfs, setWfs] = useState<SavedWorkflow[]>(() => listWorkflows());
  return (
    <Modal title="Load Workflow" icon={<Ic name="save" size={17} />} onClose={onClose}
      sub="Your saved step chains. Loading one replaces the current workflow.">
      {wfs.length === 0 ? (
        <div className="pe-note" style={{ padding: 14 }}>No saved workflows yet — build a chain and hit SAVE WORKFLOW.</div>
      ) : (
        <div className="pe-wf-list">
          {wfs.map((w) => (
            <div key={w.name} className="pe-wf-row">
              <button className="pe-wf-load" onClick={() => onLoad(w)}>
                <Ic name="save" size={14} />
                <span className="pe-wf-name">{w.name}</span>
                <span className="pe-label-sm pe-mono">{w.steps.length} step{w.steps.length === 1 ? '' : 's'}</span>
              </button>
              <button className="pe-wf-del" title="Delete workflow"
                onClick={() => { deleteWorkflow(w.name); setWfs(listWorkflows()); }}>
                <Ic name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
