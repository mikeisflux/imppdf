'use client';
import React, { useEffect, useRef, useState } from 'react';
import '@/lib/polyfills';
import { zineSheetLayout, zinePanels, orientCell, replicateGrid, DIVINITY_BOX_PANELS, DIVINITY_BOX_FOLDED_PANELS, RAISED_METAL_DEFAULTS as RM, type ZineFormat } from '@/lib/imposition-toolkit/impose';
import {
  fitDivinityCards, sheetDefaults, type DivinityCardSheet, CUT_LINE_MM, LETTER_BLADES_MM,
  LAYOUT_W_MM, LAYOUT_L_MM, LAYOUT_BLEED_MM,
} from '@/lib/imposition-toolkit/fit/divinity-cards';
import {
  fitBusinessCards, sheetDefaults as bcSheetDefaults, type BusinessCardSheet,
  BC_BLEED_MM, BC_CARD_W_MM, BC_CARD_H_MM, BC_CARD_WIDTHS_MM, BC_MARK_W_MM, BC_MARK_H_MM, BC_MARK_INSET_MM,
} from '@/lib/imposition-toolkit/fit/a4-business-cards';
import { Icons, OP_GROUPS, findOp, type IconName } from './operations';
import { defaultSettings, effectiveFit, calendarOpts, type StepSettings, type StepType, type WorkflowStep } from './steps';
import { ImageFitModal } from './image-fit-modal';

// ── Units ────────────────────────────────────────────────────────────────────
export type Unit = 'in' | 'mm' | 'pt';
export const toIn = (v: number, u: Unit) => (u === 'mm' ? v / 25.4 : u === 'pt' ? v / 72 : v);
export const fromIn = (v: number, u: Unit) => (u === 'mm' ? v * 25.4 : u === 'pt' ? v * 72 : v);
export const fmtIn = (inch: number, u: Unit) => {
  const v = fromIn(inch, u);
  return u === 'pt' ? String(Math.round(v)) : (Math.round(v * 100) / 100).toString();
};

export const PAPERS: Record<string, [number, number]> = {
  A5: [5.83, 8.27], A4: [8.27, 11.69], A3: [11.69, 16.54], SRA3: [12.6, 17.72],
  Letter: [8.5, 11], Legal: [8.5, 14], Tabloid: [11, 17], Arch_B: [12, 18],
};
export function paperName(wIn: number, hIn: number): string {
  for (const [k, [w, h]] of Object.entries(PAPERS)) {
    if ((Math.abs(w - wIn) < 0.05 && Math.abs(h - hIn) < 0.05) || (Math.abs(h - wIn) < 0.05 && Math.abs(w - hIn) < 0.05)) return k.replace('_', ' ');
  }
  return 'Custom';
}

// User-defined paper presets (persisted). Keyed by display name → [w, h] inches.
const PAPER_PRESETS_KEY = 'pp_paper_presets';
// Selected state for a picker button. FILLED, not outlined: on a pale button
// an outline is easy to miss, and every option ends up looking the same.
const pickStyle = (on: boolean): React.CSSProperties => on
  ? { background: 'var(--pe-violet)', color: '#fff' }
  : { background: 'var(--pe-fill)', color: 'var(--pe-muted)' };

function loadPaperPresets(): Record<string, [number, number]> {
  try { return JSON.parse(localStorage.getItem(PAPER_PRESETS_KEY) || '{}'); } catch { return {}; }
}
function savePaperPreset(name: string, wh: [number, number]) {
  const all = loadPaperPresets(); all[name] = wh;
  try { localStorage.setItem(PAPER_PRESETS_KEY, JSON.stringify(all)); } catch { /* storage full */ }
}
const closeIn = (a: number, b: number) => Math.abs(a - b) < 0.05;

// ── Atoms ────────────────────────────────────────────────────────────────────
export function Ic({ name, size = 20 }: { name: IconName; size?: number }) {
  const C = Icons[name] as (p: Record<string, unknown>) => React.ReactElement;
  return C({ width: size, height: size });
}
export function Section({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="pe-section">
      <div className="pe-section-head">
        <span className="pe-section-label">{label}</span>
        <span className="pe-help" title={help}>?</span>
      </div>
      {children}
    </div>
  );
}
const Tick = () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L19 6" /></svg>;
export function Check({ label, sub, checked, onChange, icon }: { label: React.ReactNode; sub?: string; checked: boolean; onChange: (v: boolean) => void; icon?: IconName }) {
  return (
    <>
      <label className="pe-check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="pe-box">{checked && <Tick />}</span>
        {icon && <span className="pe-check-ic"><Ic name={icon} size={16} /></span>}
        {label}
      </label>
      {sub && <div className="pe-check-sub">{sub}</div>}
    </>
  );
}
export function Radio({ label, sub, on, onSelect, thumb }: { label: React.ReactNode; sub?: string; on: boolean; onSelect: () => void; thumb?: React.ReactNode }) {
  return (
    <label className={`pe-radio ${on ? 'pe-on' : ''}`} onClick={onSelect}>
      <input type="radio" checked={on} readOnly />
      <span className="pe-dot"><i /></span>
      {thumb && <span className="pe-radio-thumb">{thumb}</span>}
      <span><div className="pe-radio-main">{label}</div>{sub && <div className="pe-radio-sub">{sub}</div>}</span>
    </label>
  );
}
// A small monochrome label icon that sits before a field-group heading (Margins, Gutters…).
export function RowIcon({ name }: { name: IconName }) { return <span className="pe-row-ic"><Ic name={name} size={15} /></span>; }
export function UnitSel({ unit, onChange }: { unit: Unit; onChange: (u: Unit) => void }) {
  return (
    <select className="pe-select pe-unit" value={unit} onChange={(e) => onChange(e.target.value as Unit)}>
      <option value="mm">mm</option><option value="in">in</option><option value="pt">pt</option>
    </select>
  );
}
export function NumIn({ valueIn, unit, onIn, w }: { valueIn: number; unit: Unit; onIn: (v: number) => void; w?: number }) {
  const [txt, setTxt] = useState(fmtIn(valueIn, unit));
  useEffect(() => { setTxt(fmtIn(valueIn, unit)); }, [valueIn, unit]);
  return (
    <input className="pe-input pe-num" style={w ? { width: w, flex: `0 0 ${w}px` } : undefined} inputMode="decimal" value={txt}
      onChange={(e) => { setTxt(e.target.value); const v = parseFloat(e.target.value); if (!Number.isNaN(v)) onIn(toIn(v, unit)); }} />
  );
}
export function NumRaw({ value, onValue, w, min, max }: { value: number; onValue: (v: number) => void; w?: number; min?: number; max?: number }) {
  return <input className="pe-input pe-num" style={w ? { width: w, flex: `0 0 ${w}px` } : undefined} type="number" min={min} max={max} value={Number.isFinite(value) ? value : ''}
    onChange={(e) => { let v = +e.target.value; if (Number.isNaN(v)) return; if (min !== undefined) v = Math.max(min, v); if (max !== undefined) v = Math.min(max, v); onValue(v); }} />;
}
export function SelCard({ on, off, cap, children, onClick }: { on?: boolean; off?: boolean; cap: string; children: React.ReactNode; onClick?: () => void }) {
  return (
    <div className={`pe-selcard ${on ? 'pe-on' : ''} ${off ? 'pe-off' : ''}`} onClick={onClick}>
      {children}
      <span className="pe-selcard-cap">{cap}</span>
    </div>
  );
}
export function Flow({ arrows }: { arrows: 'ltr' | 'rtl' }) {
  return (
    <div className="pe-flow">
      <b>{arrows === 'ltr' ? '2' : '3'}</b>
      <span className="pe-flow-arrow">{arrows === 'ltr' ? '→' : '←'}</span>
      <b>{arrows === 'ltr' ? '3' : '2'}</b>
    </div>
  );
}
function PagesInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="pe-row" style={{ marginBottom: 0 }}>
      <input className="pe-input" value={value} placeholder="all" onChange={(e) => onChange(e.target.value)} />
      <span className="pe-pages-ic"><Ic name="gridview" size={15} /></span>
    </div>
  );
}

// ── Paper size (shared by imposition panels) ─────────────────────────────────
function PaperSize({ s, up, unit, onUnit }: PanelProps) {
  const wIn = s.sheetWIn as number, hIn = s.sheetHIn as number;
  const [lock, setLock] = useState(false);
  const [presets, setPresets] = useState<Record<string, [number, number]>>({});
  useEffect(() => { setPresets(loadPaperPresets()); }, []);
  const land = wIn > hIn;
  const allPapers = { ...PAPERS, ...presets };
  const name = (() => {
    for (const [k, [w, h]] of Object.entries(allPapers)) {
      if ((closeIn(w, wIn) && closeIn(h, hIn)) || (closeIn(h, wIn) && closeIn(w, hIn))) return k.replace('_', ' ');
    }
    return 'Custom';
  })();
  return (
    <Section label="// PAPER SIZE" help="Output sheet dimensions — the physical paper going through your press.">
      <div className="pe-row">
        <select className="pe-select" value={name} onChange={(e) => {
          const entry = Object.entries(allPapers).find(([k]) => k.replace('_', ' ') === e.target.value);
          if (entry) { const p = entry[1]; up(land ? { sheetWIn: Math.max(...p), sheetHIn: Math.min(...p) } : { sheetWIn: Math.min(...p), sheetHIn: Math.max(...p) }); }
        }}>
          {Object.keys(allPapers).map((k) => <option key={k}>{k.replace('_', ' ')}</option>)}
          <option>Custom</option>
        </select>
        <button className="pe-preset-add" title="Save current size as a preset" onClick={() => {
          const nm = window.prompt('Preset name', `${fmtIn(wIn, unit)}×${fmtIn(hIn, unit)} ${unit}`);
          const clean = nm?.trim();
          if (!clean) return;
          savePaperPreset(clean, [wIn, hIn]);
          setPresets(loadPaperPresets());
        }}><Ic name="addstep" size={16} /></button>
      </div>
      <div className="pe-row"><span className="pe-label" style={{ width: 52 }}>Width</span><NumIn valueIn={wIn} unit={unit} onIn={(v) => up(lock ? { sheetWIn: v, sheetHIn: v * (hIn / wIn) } : { sheetWIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      <div className="pe-row"><span className="pe-label" style={{ width: 52 }}>Height</span><NumIn valueIn={hIn} unit={unit} onIn={(v) => up(lock ? { sheetHIn: v, sheetWIn: v * (wIn / hIn) } : { sheetHIn: v })} /><button className="pe-lock" onClick={() => setLock((l) => !l)} title="Lock aspect ratio">{lock ? '🔒' : '🔓'}</button></div>
      <Check icon="columns" label="Landscape" checked={land} onChange={(v) => { const lo = Math.min(wIn, hIn), hi = Math.max(wIn, hIn); up(v ? { sheetWIn: hi, sheetHIn: lo } : { sheetWIn: lo, sheetHIn: hi }); }} />
    </Section>
  );
}

function MarksSection({ s, up, unit, onUnit }: PanelProps) {
  return (
    <Section label="// PRINTER'S MARKS" help="Trim guides and alignment marks outside the live area.">
      <Check icon="crop" label="Draw crop marks" checked={!!s.addMarks} onChange={(v) => up({ addMarks: v })} />
      <Check icon="registration" label="Draw center marks" checked={!!s.centerMarks} onChange={(v) => up({ centerMarks: v })} />
      <div className="pe-row"><span className="pe-label pe-w96">Line length</span><NumIn valueIn={s.markLenIn} unit={unit} onIn={(v) => up({ markLenIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      <div className="pe-row"><span className="pe-label pe-w96">Line thickness</span><NumIn valueIn={(s.markWeightPt ?? 0.25) / 72} unit={unit} onIn={(v) => up({ markWeightPt: v * 72 })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      <div className="pe-row"><span className="pe-label pe-w96">Line distance</span><NumIn valueIn={s.markOffIn} unit={unit} onIn={(v) => up({ markOffIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      <Check label={<span className="pe-check-swatch"><i style={{ background: '#111' }} />Four-color black</span>} checked={!!s.fourColorBlack} onChange={(v) => up({ fourColorBlack: v })} />
      <Check label={<span className="pe-check-swatch"><i className="pe-swatch-ko" />Knockout</span>} checked={!!s.knockout} onChange={(v) => up({ knockout: v })} />
    </Section>
  );
}

// Small glyphs shown beside each Bleeds option (match the reference thumbnails).
const BleedThumbNone = () => <span className="pe-bleedthumb"><i className="pe-bt-solid" /></span>;
const BleedThumbDoc = () => <span className="pe-bleedthumb"><i className="pe-bt-dashed" /></span>;
const BleedThumbFixed = () => <span className="pe-bleedthumb"><i className="pe-bt-marks" /></span>;

function BleedsSection({ s, up, unit, onUnit }: PanelProps) {
  return (
    <Section label="// BLEEDS" help="Where the artwork bleed comes from when placing pages.">
      <Radio thumb={<BleedThumbNone />} label="No bleeds" sub="Cards placed with no bleed extension" on={s.bleedMode === 'none'} onSelect={() => up({ bleedMode: 'none' })} />
      <Radio thumb={<BleedThumbDoc />} label="From document" sub="Use bleed info from source PDF" on={s.bleedMode === 'doc'} onSelect={() => up({ bleedMode: 'doc' })} />
      <Radio thumb={<BleedThumbFixed />} label="Fixed bleeds" sub="Specify custom bleed amounts" on={s.bleedMode === 'fixed'} onSelect={() => up({ bleedMode: 'fixed' })} />
      {s.bleedMode === 'fixed' && (
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label pe-w96">Bleed</span><NumIn valueIn={s.bleedIn ?? 0.125} unit={unit} onIn={(v) => up({ bleedIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      )}
    </Section>
  );
}

// ── Per-step panels ──────────────────────────────────────────────────────────
export interface LayerEntry { name: string; stepLabel: string; stepId: string; enabled: boolean; }
export interface PanelProps {
  s: StepSettings;
  up: (patch: StepSettings) => void;
  unit: Unit;
  onUnit: (u: Unit) => void;
  type?: StepType;
  pageCount?: number;
  thumbs?: string[];
  pageSizes?: { wPt: number; hPt: number }[];
  layerEntries?: LayerEntry[];
  onToggleLayer?: (stepId: string) => void;
  sourceBytes?: Uint8Array | null;
  // Replace the loaded source PDF with a corrected copy (preflight auto-fix).
  onApplyFix?: (bytes: Uint8Array, label: string) => void | Promise<void>;
  // Arm the editor source from a tool that supplies its own art (Divinity Box).
  onLoadSource?: (bytes: Uint8Array, name: string) => void | Promise<void>;
}

function BookletPanel(p: PanelProps) {
  const { s, up, unit, onUnit } = p;
  return (
    <>
      <PaperSize {...p} />
      <Section label="// BOOK BINDING" help="Saddle-stitch signature size and reading direction.">
        <div className="pe-row"><span className="pe-label">Saddle size</span><NumRaw value={s.signatureSheets || ('' as unknown as number)} onValue={(v) => up({ signatureSheets: Math.max(0, Math.round(v)) })} w={74} min={0} /><span className="pe-label-sm">sheets</span></div>
        <div className="pe-label-sm" style={{ marginBottom: 6 }}>{s.signatureSheets ? `Signatures of ${s.signatureSheets} sheets (${s.signatureSheets * 4} pages)` : 'Saddle stitch (single stack)'}</div>
        <div className="pe-label-sm" style={{ marginBottom: 10, lineHeight: 1.5 }}>
          This is your signature size — sheets per signature. Set 4 for 16-page signatures (each sheet = 4 pages, folded in half). Leave blank for one saddle-stitched booklet.
        </div>
        <Check icon="booklet" label="Fill last saddle" checked={s.fillLastSaddle !== false} onChange={(v) => up({ fillLastSaddle: v })} />
        <div className="pe-cards2" style={{ marginTop: 8 }}>
          <SelCard on={!s.rtl} cap="LEFT TO RIGHT" onClick={() => up({ rtl: false })}><Flow arrows="ltr" /></SelCard>
          <SelCard on={!!s.rtl} off={!s.rtl} cap="RIGHT TO LEFT" onClick={() => up({ rtl: true })}><Flow arrows="rtl" /></SelCard>
        </div>
      </Section>
      <Section label="// SCALE" help="How source pages fill each half of the spread.">
        <Check icon="fit" label="Autoscale" checked={s.autoscale !== false} onChange={(v) => up({ autoscale: v })} />
        <Check icon="resize" label="Preserve aspect ratio" checked={s.preserveAspect !== false} onChange={(v) => up({ preserveAspect: v })} />
        <Check icon="bleed" label="Bleed to sheet edge (no margin)"
          sub="Size the sheet to the spread so the art bleeds off all four edges — for digital/Fiery output. Ignores the paper size and margins."
          checked={!!s.fitSheetToSpread} onChange={(v) => up({ fitSheetToSpread: v, ...(v ? { addMarks: false } : {}) })} />
      </Section>
      <Section label="// WHITE SPACE" help="Margins, spine gutter and creep compensation.">
        <div className="pe-row"><RowIcon name="dimensionsIc" /><span className="pe-label">Margins:</span><span style={{ flex: 1 }} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-grid2">
          <div className="pe-field-col"><span className="pe-label-sm">Left</span><NumIn valueIn={s.marginIn} unit={unit} onIn={(v) => up({ marginIn: v })} /></div>
          <div className="pe-field-col"><span className="pe-label-sm">Top</span><NumIn valueIn={s.marginTopIn ?? s.marginIn} unit={unit} onIn={(v) => up({ marginTopIn: v })} /></div>
        </div>
        <div className="pe-row" style={{ marginTop: 12 }}><RowIcon name="columns" /><span className="pe-label">Center Gutter</span></div>
        <div className="pe-row"><NumIn valueIn={s.gutterIn} unit={unit} onIn={(v) => up({ gutterIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row" style={{ marginTop: 8 }}><RowIcon name="nudge" /><span className="pe-label">Page Creep</span></div>
        <div className="pe-row"><NumIn valueIn={s.creepIn} unit={unit} onIn={(v) => up({ creepIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <Radio thumb={<Ic name="tofront" size={16} />} label="Creep Outward" on={s.creepOutward !== false} onSelect={() => up({ creepOutward: true })} />
        <Radio thumb={<Ic name="toback" size={16} />} label="Creep Inward" on={s.creepOutward === false} onSelect={() => up({ creepOutward: false })} />
        <div style={{ marginTop: 8 }}>
          <Check icon="fit" label="Center output on page" checked={!!s.centerOutput} onChange={(v) => up({ centerOutput: v })} />
        </div>
      </Section>
      <MarksSection {...p} />
      <BleedsSection {...p} />
      <Section label="// OUTPUT" help="Post-processing applied to the finished spreads.">
        <Check icon="rotate" label="Rotate pages" sub="Portrait orientation for office printers" checked={!!s.rotatePages} onChange={(v) => up({ rotatePages: v })} />
      </Section>
    </>
  );
}

function NUpPanel(p: PanelProps & { kind: 'cards' | 'grid' | 'cutstack' | 'perfectbound' }) {
  const { s, up, unit, onUnit, kind } = p;
  const [fitOpen, setFitOpen] = useState(false);
  const thumbs = p.thumbs ?? [];
  const thumb = thumbs[0] || '';
  const perImageCount = Object.keys(s.perImage ?? {}).length;
  let cw = s.cellWIn || (s.sheetWIn ?? 8.5) / (s.cols || 2);
  let ch = s.cellHIn || (s.sheetHIn ?? 11) / (s.rows || 2);
  // Cropping happens when the source aspect doesn't match the cell and fit=cover.
  const src = (p.pageSizes ?? [])[0];
  // Mirror the engine's auto-orient: show the cell in the artwork's orientation.
  if (s.autoOrient !== false && s.cellWIn && s.cellHIn && src && src.wPt && src.hPt) {
    [cw, ch] = orientCell(cw, ch, src.wPt > src.hPt);
  }
  const cellAspect = cw / ch, srcAspect = src && src.hPt ? src.wPt / src.hPt : cellAspect;
  // Card tools with a card size fill it (stretch) unless the step says otherwise.
  const fitNow = effectiveFit(s, p.type);
  const willCrop = !!thumb && fitNow === 'cover'
    && s.imageOffsetX == null && Math.abs(cellAspect - srcAspect) / cellAspect > 0.04;
  // How many fixed-size cells actually fit the SELECTED sheet inside its margins.
  // Used to cap the Columns/Rows inputs so the layout can never exceed the paper.
  const fixedCell = s.cellWIn > 0 && s.cellHIn > 0;
  // Mirror the engine: reserve room for cut marks (markOff+markLen) and bleed
  // before deciding how many fit, so the input cap matches what actually prints.
  const markAllow = s.addMarks ? ((s.markOffIn ?? 0) + (s.markLenIn ?? 0)) : 0;
  const bleedIn = s.bleedMode === 'fixed' ? (s.bleedIn ?? 0) : 0;
  const marginIn = Math.max(s.marginIn ?? 0, markAllow, bleedIn);
  const gxIn = Math.max(s.gutterIn ?? 0, markAllow, 2 * bleedIn);
  const gyIn = Math.max(s.gutterYIn ?? s.gutterIn ?? 0, markAllow, 2 * bleedIn);
  const usableW = (s.sheetWIn ?? 8.5) - 2 * marginIn, usableH = (s.sheetHIn ?? 11) - 2 * marginIn;
  const maxCols = fixedCell ? Math.max(1, Math.floor((usableW + gxIn) / (cw + gxIn) + 1e-6)) : undefined;
  const maxRows = fixedCell ? Math.max(1, Math.floor((usableH + gyIn) / (ch + gyIn) + 1e-6)) : undefined;
  // Cap only applies when the sheet is fixed (not in Replicate mode, which sizes
  // the sheet from the grid instead).
  const capCols = !s.replicate ? maxCols : undefined;
  const capRows = !s.replicate ? maxRows : undefined;
  // If a persisted grid exceeds what now fits (e.g. the sheet shrank), pull it back.
  useEffect(() => {
    const patch: StepSettings = {};
    if (capCols !== undefined && s.cols > capCols) patch.cols = capCols;
    if (capRows !== undefined && s.rows > capRows) patch.rows = capRows;
    if (Object.keys(patch).length) up(patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capCols, capRows, s.cols, s.rows]);
  const canReplicate = !!p.type && REPLICABLE_SINGLE_SHEET.has(p.type);
  const rep = replicateSheet(s, p.pageSizes ?? []);
  return (
    <>
      {p.type === 'artprint' && (
        <Section label="// PRINT SIZE" help="Sizes INCLUDE the 0.125&quot; bleed on every side — upload art at the full bleed size. Cut marks sit at the trim.">
          <div className="pe-row" style={{ gap: 8 }}>
            <button className="pe-btn" style={pickStyle(Math.abs((s.cellWIn ?? 0) - 6.88) < 0.01)}
              onClick={() => up({ cellWIn: 6.88, cellHIn: 10.5 })}>Comic 6.88 × 10.5&quot;</button>
            <button className="pe-btn" style={pickStyle(Math.abs((s.cellWIn ?? 0) - 11.25) < 0.01)}
              onClick={() => up({ cellWIn: 11.25, cellHIn: 17.25 })}>11 × 17&quot; (11.25 × 17.25 w/ bleed)</button>
          </div>
        </Section>
      )}
      {p.type === 'perfectbound' && (
        <Section label="// BOOK SIZE" help="The finished trim size of the book. Picking one re-runs the fit for the current sheet — the columns/rows below are clamped to what actually fits once trim marks and bleed are reserved.">
          <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {([[6, 9, 'US trade 6×9'], [5.5, 8.5, 'Digest 5.5×8.5'], [5, 8, '5×8'], [6.14, 9.21, 'Royal 6.14×9.21'], [6.625, 10.25, 'Comic TPB 6.625×10.25'], [7, 10, '7×10'], [8, 10.5, 'Magazine 8×10.5'], [8.5, 11, 'Letter 8.5×11']] as [number, number, string][]).map(([tw, th, label]) => (
              <button key={label} className="pe-btn"
                style={pickStyle(Math.abs((s.cellWIn ?? 0) - tw) < 0.01 && Math.abs((s.cellHIn ?? 0) - th) < 0.01)}
                // Ask for "as many as possible"; the clamp below reduces it to
                // what genuinely fits. Never assume a count.
                onClick={() => up({ cellWIn: tw, cellHIn: th, cols: 99, rows: 99 })}>{label}</button>
            ))}
          </div>
          <div className="pe-note" style={{ marginTop: 8 }}>
            Pages are imposed <b>cut-and-stack</b>: print duplex, guillotine the stack into piles, then stack the piles in order — the book block reads sequentially. Page count should be a multiple of {(s.cols ?? 1) * (s.rows ?? 1) * 2 || 4}; short files get blanks at the back.
          </div>
        </Section>
      )}
      {canReplicate && (
        <Section label="// REPLICATE" help="Fill the selected sheet with as many copies of the image as safely fit inside your margins. Add extra images/PDFs to take some of the cells.">
          <Check icon="replicateIc" label="Replicate — fill the sheet with copies" checked={!!s.replicate} onChange={(v) => up({ replicate: v })} />
          {s.replicate && (rep.hasImage && !rep.fits ? (
            <div className="pe-gang-warn" style={{ marginTop: 8 }}>
              ⚠ Your image ({rep.cellWIn.toFixed(2)}×{rep.cellHIn.toFixed(2)}&quot;) is larger than the printable area of the {s.sheetWIn}×{s.sheetHIn}&quot; sheet (once margins and cut marks are reserved). Use a bigger sheet or smaller margins.
            </div>
          ) : (
            <div className="pe-note" style={{ marginTop: 8 }}>
              {rep.scaled
                ? <>Your image is too big to gang at its native size, so it is scaled to this tool&apos;s <b>{rep.cellWIn.toFixed(2)}×{rep.cellHIn.toFixed(2)}&quot;</b> cell. </>
                : rep.hasImage ? <>Your image is <b>{rep.cellWIn.toFixed(2)}×{rep.cellHIn.toFixed(2)}&quot;</b>. </> : null}
              {rep.rotated
                ? <>Turned <b>90°</b>, so each one sits <b>{rep.placedWIn.toFixed(2)}×{rep.placedHIn.toFixed(2)}&quot;</b> on the sheet — that is what fits the most. </>
                : null}
              <b>{rep.N}</b> fit — <b>{rep.cols}</b> across × <b>{rep.rows}</b> down, {rep.cols}×{rep.placedWIn.toFixed(2)}&quot; by {rep.rows}×{rep.placedHIn.toFixed(2)}&quot; — on the <b>{s.sheetWIn}×{s.sheetHIn}&quot;</b> sheet with room for the margins and cut marks{rep.extraCells > 0 ? ` (${rep.extraCells} replaced by extra art)` : ''}. Set the sheet size and margins below.
            </div>
          ))}
        </Section>
      )}
      <PaperSize {...p} />
      <Section label="// ARTWORK" help="Crop the uploaded page down to the artwork itself. Design tools export from a template at full sheet size with the design in one slot — without this the gang tiles the whole sheet and the art lands tiny inside its cell.">
        <Check icon="crop" label="Trim to artwork" sub="Ignore the empty paper around the design" checked={!!s.trimArt} onChange={(v) => up({ trimArt: v })} />
      </Section>
      <Section label="// IMAGE FIT" help="How each page/image fills its cell. Card tools with a card size fill it exactly (Stretch) so the card comes out at the size you typed; Contain keeps the whole graphic and its proportions inside the cell; Cover fills the cell and crops the overflow.">
        <div className="pe-row" style={{ gap: 8 }}>
          <select className="pe-select" value={fitNow} onChange={(e) => up({ fit: e.target.value })} style={{ flex: 1 }}>
            <option value="contain">Contain — show whole graphic</option>
            <option value="cover">Cover — fill &amp; crop</option>
            <option value="stretch">Stretch — fill the card size exactly</option>
          </select>
          <button className="pe-btn" disabled={!thumb} title={thumb ? '' : 'Add a PDF/image first'} onClick={() => setFitOpen(true)}>Adjust &amp; crop…</button>
        </div>
        {willCrop && (
          <button className="pe-note" onClick={() => setFitOpen(true)}
            style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left',
              background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', borderRadius: 6,
              color: '#f59e0b', cursor: 'pointer', padding: '8px 10px' }}>
            <span>⚠</span><span style={{ flex: 1 }}>Image will be cropped to fit — click to adjust the framing{thumbs.length > 1 ? ' (per image)' : ''}.</span>
          </button>
        )}
        {perImageCount > 0 && (
          <div className="pe-row" style={{ marginTop: 6, gap: 8, alignItems: 'center' }}>
            <span className="pe-note" style={{ margin: 0, flex: 1 }}>Custom framing on {perImageCount} image{perImageCount === 1 ? '' : 's'}.</span>
            <button className="pe-chipbtn" onClick={() => up({ perImage: undefined })}><Ic name="undo" size={12} /> Clear</button>
          </div>
        )}
      </Section>
      {fitOpen && thumb && (
        <ImageFitModal thumbs={thumbs} cellWIn={+cw.toFixed(2)} cellHIn={+ch.toFixed(2)}
          values={(s.perImage ?? {}) as Record<number, { fit: 'cover' | 'contain' | 'stretch'; zoom: number; offsetX: number; offsetY: number }>}
          fallback={{ fit: fitNow, zoom: s.imageZoom ?? 1, offsetX: s.imageOffsetX ?? 0.5, offsetY: s.imageOffsetY ?? 0.5 }}
          onApply={(v) => { up({ perImage: v }); setFitOpen(false); }}
          onClose={() => setFitOpen(false)} />
      )}
      {kind === 'grid' && (
        <Section label="// PAGE ORDER" help="Reading direction and fill pattern.">
          <div className="pe-row">
            <select className="pe-select" value={s.order} onChange={(e) => up({ order: e.target.value })}>
              <option value="sequential">Sequential</option><option value="repeat">Step and Repeat</option><option value="cutstack">Cut and Stack</option>
            </select>
            <Check icon="spreads" label="Double Sided" checked={!!s.duplex} onChange={(v) => up({ duplex: v })} />
          </div>
        </Section>
      )}
      <Section label="// LAYOUT" help="Rows, columns and scaling.">
        <Check icon="fit" label="Autoscale" checked={s.autoscale !== false} onChange={(v) => up({ autoscale: v })} />
        <Check icon="resize" label="Preserve aspect ratio" checked={s.preserveAspect !== false} onChange={(v) => up({ preserveAspect: v })} />
        <Check icon="rotate" label="Auto-orient cell to artwork" checked={s.autoOrient !== false} onChange={(v) => up({ autoOrient: v })} />
        <div className="pe-grid2" style={{ marginTop: 6 }}>
          <div className="pe-row" style={{ margin: 0 }}><span className="pe-label" style={{ width: 56 }}>Columns</span><NumRaw value={s.cols} onValue={(v) => up({ cols: Math.max(1, capCols ? Math.min(capCols, Math.round(v)) : Math.round(v)) })} min={1} max={capCols} /></div>
          <div className="pe-row" style={{ margin: 0 }}><span className="pe-label" style={{ width: 40 }}>Rows</span><NumRaw value={s.rows} onValue={(v) => up({ rows: Math.max(1, capRows ? Math.min(capRows, Math.round(v)) : Math.round(v)) })} min={1} max={capRows} /></div>
        </div>
        {fixedCell && !s.replicate && (
          (cw > usableW + 1e-6 || ch > usableH + 1e-6) ? (
            <div className="pe-gang-warn" style={{ marginTop: 6 }}>
              ⚠ The {cw.toFixed(2)}×{ch.toFixed(2)}&quot; card is larger than the printable area of the {s.sheetWIn}×{s.sheetHIn}&quot; sheet ({usableW.toFixed(2)}×{usableH.toFixed(2)}&quot; inside the margins). It can&apos;t fit — pick a bigger sheet, a smaller card, or smaller margins.
            </div>
          ) : (
            <div className="pe-note" style={{ marginTop: 6 }}>
              {src ? <>Uploaded art is <b>{(src.wPt / 72).toFixed(2)}×{(src.hPt / 72).toFixed(2)}&quot;</b>. </> : null}
              At <b>{cw.toFixed(2)}×{ch.toFixed(2)}&quot;</b> per card, up to <b>{(capCols ?? 1) * (capRows ?? 1)}</b> ({capCols}×{capRows}) fit the {s.sheetWIn}×{s.sheetHIn}&quot; sheet. Columns/rows are capped so nothing runs off the paper.
            </div>
          )
        )}
        {kind === 'cards' && (
          <>
            <div className="pe-label-sm" style={{ margin: '10px 0 5px' }}>Card size (optional — auto-fits the grid and centers the block)</div>
            <div className="pe-grid2">
              <div className="pe-field-col"><span className="pe-label-sm">Width</span><NumIn valueIn={s.cellWIn ?? 0} unit={unit} onIn={(v) => up({ cellWIn: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Height</span><NumIn valueIn={s.cellHIn ?? 0} unit={unit} onIn={(v) => up({ cellHIn: v })} /></div>
            </div>
          </>
        )}
        <div className="pe-cards2" style={{ marginTop: 12 }}>
          <SelCard on={!s.snake} cap="Z-PATTERN" onClick={() => up({ snake: false })}><MiniGrid pattern="z" /></SelCard>
          <SelCard on={!!s.snake} off={!s.snake} cap="S-PATTERN" onClick={() => up({ snake: true })}><MiniGrid pattern="s" /></SelCard>
        </div>
      </Section>
      <Section label="// WHITE SPACE" help="Margins around the sheet and gutters between cells.">
        <div className="pe-row"><RowIcon name="dimensionsIc" /><span className="pe-label">Margins:</span><span style={{ flex: 1 }} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><NumIn valueIn={s.marginIn} unit={unit} onIn={(v) => up({ marginIn: v })} /></div>
        <div className="pe-row" style={{ marginTop: 8 }}><RowIcon name="grid" /><span className="pe-label">Gutters:</span></div>
        <div className="pe-grid2">
          <div className="pe-field-col"><span className="pe-label-sm">Horizontal</span><NumIn valueIn={s.gutterIn} unit={unit} onIn={(v) => up({ gutterIn: v })} /></div>
          <div className="pe-field-col"><span className="pe-label-sm">Vertical</span><NumIn valueIn={s.gutterYIn ?? s.gutterIn} unit={unit} onIn={(v) => up({ gutterYIn: v })} /></div>
        </div>
      </Section>
      <MarksSection {...p} />
      <BleedsSection {...p} />
      {canReplicate && s.replicate && <ExtraArtSection s={s} up={up} n={rep.N} />}
    </>
  );
}
function MiniGrid({ pattern }: { pattern: 'z' | 's' }) {
  const rows = pattern === 'z' ? [[1, 2, 3], [4, 5, 6]] : [[1, 2, 3], [6, 5, 4]];
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      {rows.map((r, i) => (
        <div key={i} className="pe-flow" style={{ gap: 3 }}>
          {r.map((n, j) => <React.Fragment key={j}><b style={{ width: 20, height: 18, fontSize: 11 }}>{n}</b>{j < 2 && <span className="pe-flow-arrow" style={{ fontSize: 11 }}>{pattern === 'z' || i === 0 ? '→' : '←'}</span>}</React.Fragment>)}
        </div>
      ))}
    </div>
  );
}

function NUpBookPanel(p: PanelProps) {
  const { s, up, unit, onUnit } = p;
  return (
    <>
      <Section label="// BOOK BINDING" help="Signature binding method.">
        <Radio label="Perfect Bound" on={(s.signatureSheets ?? 0) > 0} onSelect={() => up({ signatureSheets: 4 })} />
        <Radio label="Saddle Stitch" on={(s.signatureSheets ?? 0) === 0} onSelect={() => up({ signatureSheets: 0 })} />
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label">N up</span>
          <select className="pe-select" style={{ width: 110, flex: '0 0 110px' }} value={s.nUp} onChange={(e) => up({ nUp: +e.target.value })}>
            <option value={2}>2 (folio)</option><option value={4}>4 (quarto)</option>
          </select>
        </div>
        <div className="pe-cards2" style={{ marginTop: 10 }}>
          <SelCard on={!s.rtl} cap="LEFT TO RIGHT" onClick={() => up({ rtl: false })}><Flow arrows="ltr" /></SelCard>
          <SelCard on={!!s.rtl} off={!s.rtl} cap="RIGHT TO LEFT" onClick={() => up({ rtl: true })}><Flow arrows="rtl" /></SelCard>
        </div>
      </Section>
      <PaperSize {...p} />
      <Section label="// GUTTERS" help="Spacing between adjacent pages plus creep.">
        <div className="pe-row"><span className="pe-label pe-w96">Binding Gutter</span><NumIn valueIn={s.gutterIn} unit={unit} onIn={(v) => up({ gutterIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Page Creep</span><NumIn valueIn={Math.abs(s.creepIn)} unit={unit} onIn={(v) => up({ creepIn: s.creepIn < 0 ? -v : v })} /></div>
        <Radio label="Creep Outward" on={s.creepIn >= 0} onSelect={() => up({ creepIn: Math.abs(s.creepIn) })} />
        <Radio label="Creep Inward" on={s.creepIn < 0} onSelect={() => up({ creepIn: -Math.abs(s.creepIn || 0.007) })} />
      </Section>
      <MarksSection {...p} />
    </>
  );
}

// Color bar — Step 2 of the reference workflow.
function ColorBarPanel(p: PanelProps) {
  const { s, up, unit, onUnit } = p;
  const locCap = { top: 'Left & right · Top', bottom: 'Left & right · Bottom', left: 'Top & bottom · Left', right: 'Top & bottom · Right' }[s.location as string];
  const shape = (k: string, v: boolean) => up({ shapes: { ...s.shapes, [k]: v } });
  return (
    <>
      <Section label="// LOCATION" help="Which edge of the sheet carries the control strip.">
        <div className="pe-locpick">
          <button className={`pe-locdot ${s.location === 'top' ? 'pe-on' : ''}`} style={{ gridArea: 'top' }} onClick={() => up({ location: 'top' })} />
          <button className={`pe-locdot ${s.location === 'left' ? 'pe-on' : ''}`} style={{ gridArea: 'left' }} onClick={() => up({ location: 'left' })} />
          <div className="pe-locsheet" style={{ gridArea: 'mid' }} />
          <button className={`pe-locdot ${s.location === 'right' ? 'pe-on' : ''}`} style={{ gridArea: 'right' }} onClick={() => up({ location: 'right' })} />
          <button className={`pe-locdot ${s.location === 'bottom' ? 'pe-on' : ''}`} style={{ gridArea: 'bot' }} onClick={() => up({ location: 'bottom' })} />
          <div className="pe-loccap">{locCap}</div>
        </div>
        <div className="pe-row" style={{ marginTop: 12 }}><span className="pe-label">Margins:</span></div>
        <div className="pe-row">
          <NumIn valueIn={s.marginAlongIn} unit={unit} onIn={(v) => up({ marginAlongIn: v })} />
          <NumIn valueIn={s.marginAcrossIn} unit={unit} onIn={(v) => up({ marginAcrossIn: v })} />
          <UnitSel unit={unit} onChange={onUnit} />
        </div>
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label">Pages</span></div>
        <PagesInput value={s.pages} onChange={(v) => up({ pages: v })} />
      </Section>
      <Section label="// MARKS" help="Patch size (bar thickness).">
        <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label" style={{ width: 36 }}>Size</span><NumIn valueIn={s.sizeIn} unit={unit} onIn={(v) => up({ sizeIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      </Section>
      <Section label="// COLORS" help="Process patches, tints and spot approximations.">
        <div className="pe-row">
          <label className="pe-check" style={{ margin: 0 }}>
            <input type="checkbox" checked={!!s.colors} onChange={(e) => up({ colors: e.target.checked })} />
            <span className="pe-box">{s.colors && <Tick />}</span>
          </label>
          <span className="pe-cmyk-strip"><i style={{ background: '#00b7d8' }} /><i style={{ background: '#e52f8c' }} /><i style={{ background: '#f5d90a' }} /><i style={{ background: '#17181d' }} /></span>
        </div>
        <Check icon="colorbar" label="Spot colors" checked={!!s.spotColors} onChange={(v) => up({ spotColors: v })} />
      </Section>
      <Section label="// SHAPES" help="Which patch styles are included in the strip.">
        <div className="pe-shapes-grid">
          <ShapeCheck on={s.shapes?.solid !== false} onChange={(v) => shape('solid', v)}><span className="pe-shp" style={{ background: '#00b7d8' }} /></ShapeCheck>
          <ShapeCheck on={!!s.shapes?.diagonal} onChange={(v) => shape('diagonal', v)}><span className="pe-shp pe-shp-diag" /></ShapeCheck>
          <ShapeCheck on={!!s.shapes?.tint} onChange={(v) => shape('tint', v)}><span className="pe-shp" style={{ background: '#9adcEA' }} /></ShapeCheck>
          <ShapeCheck on={!!s.shapes?.rings} onChange={(v) => shape('rings', v)}><span className="pe-shp pe-shp-rings" /></ShapeCheck>
          <ShapeCheck on={!!s.shapes?.starburst} onChange={(v) => shape('starburst', v)}><span className="pe-shp pe-shp-star" /></ShapeCheck>
          <ShapeCheck on={s.shapes?.target !== false} onChange={(v) => shape('target', v)}><span className="pe-shp pe-shp-target">⊕</span></ShapeCheck>
        </div>
        <div style={{ marginTop: 12 }}>
          <Check icon="duplicate" label="Repeat" checked={!!s.repeat} onChange={(v) => up({ repeat: v })} />
        </div>
        <div className="pe-row" style={{ marginTop: 6 }}><span className="pe-label">Layer</span></div>
        <input className="pe-input" placeholder="(optional)" value={s.layer ?? ''} onChange={(e) => up({ layer: e.target.value })} />
      </Section>
    </>
  );
}
function ShapeCheck({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="pe-shapecheck">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="pe-box">{on && <Tick />}</span>
      {children}
    </label>
  );
}

// Cutter marks — Step 3 of the reference workflow.
const CUT_TYPES: { id: string; label: string; color: string; dashed?: boolean }[] = [
  { id: 'thru', label: 'Thru-Cut', color: '#22c55e' },
  { id: 'kiss', label: 'Kiss-Cut', color: '#4361ee' },
  { id: 'crease', label: 'Crease', color: '#e5484d' },
  { id: 'perf', label: 'Perf', color: '#ff2fa0', dashed: true },
  { id: 'fold', label: 'Fold Marks', color: '#22c3c3', dashed: true },
];
const EQUIPMENT = ['Custom', 'Zünd', 'Kongsberg', 'Graphtec', 'Summa', 'i-cut', 'Silhouette'];

function CutterMarksPanel(p: PanelProps & { lite?: boolean }) {
  const { s, up, unit, onUnit, lite } = p;
  const toggleCut = (id: string) => {
    const cur: string[] = s.cutTypes ?? [];
    up({ cutTypes: cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id] });
  };
  return (
    <>
      {!lite && (
        <Section label="// CUT TYPE" help="Which cut operations this file drives — sets dieline colors and the JDF block type.">
          <div className="pe-cutchips">
            {CUT_TYPES.map((c) => (
              <button key={c.id} className={`pe-cutchip ${(s.cutTypes ?? []).includes(c.id) ? 'pe-on' : ''}`} onClick={() => toggleCut(c.id)}>
                <i style={{ background: c.dashed ? `repeating-linear-gradient(90deg, ${c.color} 0 4px, transparent 4px 7px)` : c.color }} />
                {c.label}
              </button>
            ))}
          </div>
        </Section>
      )}
      <Section label="// REGISTRATION MARKS" help="Optical targets the cutting table camera locates.">
        <span className="pe-label-sm">Equipment</span>
        <div className="pe-row" style={{ marginTop: 5 }}>
          <select className="pe-select" style={{ width: 130, flex: '0 0 130px' }} value={s.equipment ?? 'Custom'} onChange={(e) => {
            const eq = e.target.value;
            const presets: Record<string, StepSettings> = {
              'Zünd': { shape: 'circle', sizeIn: 0.2, marginIn: 0.24 }, Kongsberg: { shape: 'circle', sizeIn: 0.25, marginIn: 0.25 },
              Graphtec: { shape: 'square', sizeIn: 0.4, marginIn: 0.4 }, Summa: { shape: 'circle', sizeIn: 0.16, marginIn: 0.2 },
              'i-cut': { shape: 'circle', sizeIn: 0.25, marginIn: 0.25 }, Silhouette: { shape: 'corner', sizeIn: 0.4, marginIn: 0.4 },
            };
            up({ equipment: eq, ...(presets[eq] ?? {}) });
          }}>
            {EQUIPMENT.map((e) => <option key={e}>{e}</option>)}
          </select>
        </div>
        <span className="pe-label-sm">Shape</span>
        <div className="pe-seg3" style={{ marginTop: 5 }}>
          <button className={s.shape === 'circle' ? 'pe-on' : ''} onClick={() => up({ shape: 'circle' })}><span className="pe-seg-circle" /></button>
          <button className={s.shape === 'square' ? 'pe-on' : ''} onClick={() => up({ shape: 'square' })}><span className="pe-seg-square" /></button>
          <button className={s.shape === 'corner' ? 'pe-on' : ''} onClick={() => up({ shape: 'corner' })}><span className="pe-seg-corner" /></button>
        </div>
        <span className="pe-label-sm">Size</span>
        <div className="pe-row" style={{ marginTop: 5 }}><NumIn valueIn={s.sizeIn} unit={unit} onIn={(v) => up({ sizeIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row">
          <select className="pe-select" style={{ width: 100, flex: '0 0 100px' }} value={s.placement} onChange={(e) => up({ placement: e.target.value })}>
            <option value="inside">Inside</option><option value="outside">Outside</option>
          </select>
          <select className="pe-select" style={{ width: 100, flex: '0 0 100px' }} value={s.refBox} onChange={(e) => up({ refBox: e.target.value })}>
            <option value="media">Media</option><option value="trim">Trim</option>
          </select>
          <span className="pe-label-sm">box</span>
        </div>
        <span className="pe-label-sm">Margins</span>
        <div className="pe-row" style={{ marginTop: 5 }}><NumIn valueIn={s.marginIn} unit={unit} onIn={(v) => up({ marginIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <Radio label="Corners Only" on={!s.cornersAndEdges} onSelect={() => up({ cornersAndEdges: false })} />
        <Radio label="Corners & Edges" on={!!s.cornersAndEdges} onSelect={() => up({ cornersAndEdges: true })} />
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label">Layer</span><span className="pe-help" title="Regmark layer name carried into the JDF ticket.">?</span></div>
        <input className="pe-input" value={s.layer ?? ''} placeholder="Regmark" onChange={(e) => up({ layer: e.target.value })} />
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label">Pages</span><span className="pe-help" title="Which sheets get marks — e.g. all, odd, 1-4.">?</span></div>
        <PagesInput value={s.pages} onChange={(v) => up({ pages: v })} />
      </Section>
      <Section label="// KEY MARK" help="An extra target so the cutter can identify sheet orientation.">
        <span className="pe-label-sm">Location</span>
        <KeyMarkGrid slot={s.keySlot ?? -1} onSlot={(k) => up({ keySlot: k })} />
        <span className="pe-label-sm">Distance from corner mark</span>
        <div className="pe-row" style={{ marginTop: 5, marginBottom: 0 }}><NumIn valueIn={s.keyDistIn ?? 2} unit={unit} onIn={(v) => up({ keyDistIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
      </Section>
      {!lite && (
        <>
          <Section label="// DIELINES" help="Draw cut/crease/perf outlines in their standard colors.">
            <Check icon="cuttermarks" label="Add dielines" checked={!!s.addDielines} onChange={(v) => up({ addDielines: v })} />
          </Section>
          <Section label="// ARTWORK" help="Marks-only output for cutter-side file separation.">
            <Check icon="eraser" label="Remove artwork (create a cut-marks only file)" checked={!!s.removeArtwork} onChange={(v) => up({ removeArtwork: v })} />
          </Section>
        </>
      )}
    </>
  );
}
// 12 key-mark slots clockwise from the top-left corner, mirroring the engine.
function KeyMarkGrid({ slot, onSlot }: { slot: number; onSlot: (k: number) => void }) {
  const dot = (k: number, style: React.CSSProperties) => (
    <button key={k} className={`pe-keydot ${slot === k ? 'pe-on' : ''}`} style={style} onClick={() => onSlot(slot === k ? -1 : k)} />
  );
  return (
    <div className="pe-keygrid">
      {dot(0, { gridArea: '1/1' })}{dot(1, { gridArea: '1/2' })}{dot(2, { gridArea: '1/3' })}{dot(3, { gridArea: '1/4' })}
      {dot(11, { gridArea: '2/1' })}{dot(4, { gridArea: '2/4' })}
      {dot(10, { gridArea: '3/1' })}{dot(5, { gridArea: '3/4' })}
      {dot(9, { gridArea: '4/1' })}{dot(8, { gridArea: '4/2' })}{dot(7, { gridArea: '4/3' })}{dot(6, { gridArea: '4/4' })}
    </div>
  );
}

// ── Zine (fold-and-cut single-sheet booklets) ────────────────────────────────
function ZinePanel(p: PanelProps) {
  const { s, up, pageCount = 0 } = p;
  const fmt = s.format as ZineFormat;
  const { perSheet } = zinePanels(fmt);
  const M = Math.max(perSheet, Math.ceil(Math.max(1, pageCount) / perSheet) * perSheet);
  const numSheets = M / perSheet;
  const showSheet = Math.min(s.showSheet ?? 0, numSheets - 1);
  const grid = zineSheetLayout(fmt, M, showSheet, !!s.flipBackCover);
  const blanks = M - pageCount;
  const setGuide = (k: string, v: boolean) => up({ guides: { ...s.guides, [k]: v } });
  const setGw = (k: string, v: number) => up({ guideWeights: { ...s.guideWeights, [k]: v } });
  return (
    <>
      <Section label="// FORMAT" help="How many panels fold out of each sheet.">
        <Radio label={<span><b>Half (1/2)</b></span>} sub="2 panels per side — fold once" on={fmt === 'half'} onSelect={() => up({ format: 'half' })} />
        <Radio label={<span><b>Quarter (1/4)</b></span>} sub="4 panels — fold twice" on={fmt === 'quarter'} onSelect={() => up({ format: 'quarter' })} />
        <Radio label={<span><b>Mini (1/8)</b></span>} sub="8 panels — fold, slit, refold. No staples." on={fmt === 'mini'} onSelect={() => up({ format: 'mini' })} />
        <div className="pe-note">{pageCount || '—'} pages → {numSheets} sheet{numSheets === 1 ? '' : 's'} in {fmt === 'mini' ? 'Mini (1/8)' : fmt === 'quarter' ? 'Quarter (1/4)' : 'Half (1/2)'}</div>
      </Section>
      <Section label="// OPTIONS" help="Back-cover flip and signature splitting.">
        <Check icon="flip" label="Flip back cover" sub="Rotates the back cover 180° so a top-folded zine reads upright." checked={!!s.flipBackCover} onChange={(v) => up({ flipBackCover: v })} />
        <Check icon="booklet" label="Custom signature size" sub="Split long documents into stacked signatures instead of one nested booklet."
          checked={(s.signatureSheets ?? 0) > 0} onChange={(v) => up({ signatureSheets: v ? 2 : 0 })} />
        {(s.signatureSheets ?? 0) > 0 && (
          <div className="pe-row"><span className="pe-label pe-w96">Sheets / sig</span><NumRaw value={s.signatureSheets} onValue={(v) => up({ signatureSheets: Math.max(1, Math.round(v)) })} w={70} min={1} /></div>
        )}
        <div className="pe-label-sm" style={{ margin: '8px 0 6px' }}>Cutting guides</div>
        {([['margin', 'Margin guides'], ['center', 'Center guides'], ['fold', 'Fold guides']] as const).map(([k, label]) => (
          <div key={k} className="pe-row" style={{ marginBottom: 6 }}>
            <label className="pe-check" style={{ margin: 0, flex: 1 }}>
              <input type="checkbox" checked={!!s.guides?.[k]} onChange={(e) => setGuide(k, e.target.checked)} />
              <span className="pe-box">{s.guides?.[k] && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round"><path d="M5 12l5 5L19 6" /></svg>}</span>
              {label}
            </label>
            <NumRaw value={s.guideWeights?.[k] ?? 1} onValue={(v) => setGw(k, v)} w={56} />
            <span className="pe-label-sm">pt</span>
            <span className="pe-zine-guide-swatch" style={{ background: k === 'fold' ? 'var(--pe-accent)' : 'var(--pe-warn)' }} />
          </div>
        ))}
      </Section>
      <PaperSize {...p} />
      <Section label="// SHEET PREVIEW" help="Where each PDF page lands on the printed sheet. Upside-down numbers are rotated 180°.">
        {blanks > 0 && <div className="pe-note" style={{ marginTop: 0, marginBottom: 8 }}>Pages should be a multiple of {perSheet}; {blanks} blank page(s) will be added.</div>}
        <div className="pe-zine-diagram" style={{ aspectRatio: `${s.sheetWIn} / ${s.sheetHIn}` }}>
          {grid.map((row, r) => (
            <div key={r} className="pe-zine-row" style={{ height: `${100 / grid.length}%` }}>
              {row.map((cell, c) => (
                <div key={c} className={`pe-zine-cell ${cell.page === 1 ? 'pe-zine-cover' : ''}`} style={{ width: `${100 / row.length}%` }}>
                  {cell.page ? <span style={{ transform: cell.rot ? 'rotate(180deg)' : undefined }}>{cell.page > pageCount ? '·' : cell.page}</span> : ''}
                  {cell.page === 1 && <i className="pe-zine-front">FRONT</i>}
                </div>
              ))}
            </div>
          ))}
          {fmt === 'mini' && <span className="pe-zine-slit" />}
        </div>
        <div className="pe-zine-legend">
          <span><i className="pe-zl-fold" /> Fold</span><span><i className="pe-zl-cut" /> Cut</span>
          <span><i className="pe-zl-rot" /> Rotated 180°</span><span><i className="pe-zl-cover" /> Cover page</span>
        </div>
        {numSheets > 1 && (
          <>
            <div className="pe-label-sm" style={{ margin: '10px 0 5px' }}>Show printed sheet</div>
            <div className="pe-chipwrap">
              {Array.from({ length: numSheets }, (_, i) => (
                <button key={i} className={`pe-chipbtn ${showSheet === i ? 'pe-chip-on' : ''}`} onClick={() => up({ showSheet: i })}>{i + 1}</button>
              ))}
            </div>
          </>
        )}
        {fmt === 'mini' && (
          <div className="pe-note" style={{ marginTop: 12 }}>
            <div style={{ fontWeight: 700, color: 'var(--pe-violet)', marginBottom: 4 }}>How to fold</div>
            <div style={{ color: '#e5484d', fontWeight: 600, marginBottom: 6 }}>Print at 100% / Actual Size — do not scale to fit.</div>
            <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
              <li>Hold the page with the front cover at the bottom right.</li>
              <li>Fold in half (hamburger style).</li>
              <li>Cut along the top of the back cover to create a slit in the middle of the paper.</li>
              <li>Unfold, then fold in half (hotdog style).</li>
              <li>Push the two sides in, letting the middle pages split into a diamond.</li>
              <li>Starting with the back cover, fold the pages together until the back faces the front.</li>
            </ol>
          </div>
        )}
      </Section>
    </>
  );
}

// ── Gang sheet (jobs with per-page quantities) ───────────────────────────────
const WORK_STYLES = [
  { id: 'sheetwise', label: 'Sheetwise', cap: 'Front and back printed separately' },
  { id: 'workturn', label: 'Work and Turn', cap: 'Same plate; flip on the long edge' },
  { id: 'worktumble', label: 'Work and Tumble', cap: 'Same plate; flip on the short edge' },
  { id: 'perfecting', label: 'Perfecting', cap: 'Both sides in one pass' },
];

// Flat, cut-apart single-sheet tools that can offer the Replicate option.
// Excludes anything bound (booklet/comic/perfectbound), folded, large-format
// or packaging — replicate only makes sense for gang-on-a-sheet items.
export const REPLICABLE_SINGLE_SHEET = new Set<StepType>([
  'cards', 'grid', 'cutstack', 'trading', 'bookmark', 'flyer', 'indexcard', 'artprint', 'prooflabel',
  'business', 'postcard', 'rackcard', 'hangtag', 'label', 'namebadge', 'ticket',
  'coupon', 'placecard', 'greeting', 'doorhanger', 'envelope', 'coaster', 'contact', 'compslip',
]);

// How many copies Replicate will pack onto the SELECTED sheet (the engine mirror),
// plus the oriented cell size. N-up tools store the gutter as gutterIn/gutterYIn;
// the dedicated Replicate tool uses gutterXIn/gutterYIn — read whichever is present.
function replicateSheet(s: StepSettings, pageSizes: { wPt: number; hPt: number }[]) {
  const src = pageSizes[0];
  // Replicate tiles the image at its OWN native size — that's the whole point.
  let cellWIn = src ? src.wPt / 72 : 3.5;
  let cellHIn = src ? src.hPt / 72 : 5;
  let scaled = false;
  const base = {
    sheetWIn: s.sheetWIn ?? 8.5, sheetHIn: s.sheetHIn ?? 11, marginIn: s.marginIn ?? 0,
    gutterXIn: s.gutterXIn ?? s.gutterIn ?? 0, gutterYIn: s.gutterYIn ?? s.gutterIn ?? 0,
    // Mirror the engine exactly, or the panel's count is a different number.
    ...(s.addMarks
      ? { markOffIn: s.markOffIn ?? 0.125, markLenIn: s.markLenIn ?? 0.43, buttCut: !!s.buttCut }
      : {}),
  };
  let upright = replicateGrid({ ...base, cellWIn, cellHIn });
  let turned = replicateGrid({ ...base, cellWIn: cellHIn, cellHIn: cellWIn });
  // Engine mirror: art too big to gang natively falls back to the tool's own
  // cell size (label/card presets) rather than placing nothing.
  if (!upright.fits && !turned.fits && s.cellWIn && s.cellHIn) {
    cellWIn = s.cellWIn; cellHIn = s.cellHIn; scaled = true;
    upright = replicateGrid({ ...base, cellWIn, cellHIn });
    turned = replicateGrid({ ...base, cellWIn: cellHIn, cellHIn: cellWIn });
  }
  // Rotate the image 90° if that packs more copies onto the sheet (engine mirror).
  const rotated = turned.cols * turned.rows > upright.cols * upright.rows;
  const grid = rotated ? turned : upright;
  const { cols, rows, fits } = grid;
  /* Report the cell as PLACED, not as supplied. Without this swap the panel
     said "scaled to this tool's 3.000×5.000 cell … 10 fit (2×5)", which is a
     flat contradiction: 2 across by 5 down of a 3×5 card is 6×25" and does not
     go on a 17" sheet. The layout was right — the cards are turned, so each
     sits 5×3 — but the sentence described a sheet that cannot exist. */
  const placedWIn = rotated ? cellHIn : cellWIn;
  const placedHIn = rotated ? cellWIn : cellHIn;
  const extras = (s.extras ?? []) as { qty?: number }[];
  const extraCells = extras.reduce((n, e) => n + Math.max(1, Math.round(e.qty ?? 1)), 0);
  const N = cols * rows;
  return { cols, rows, N, cellWIn, cellHIn, placedWIn, placedHIn, rotated, scaled,
    extraCells, primaryCopies: Math.max(0, N - extraCells), fits, hasImage: !!src };
}

// Uploader + list for the additional images/PDFs that fill leftover cells.
// Shared by the Replicate tool and the Replicate option on N-up tools.
function ExtraArtSection({ s, up, n }: { s: StepSettings; up: (patch: StepSettings) => void; n: number }) {
  const extras = (s.extras ?? []) as { name: string; bytes: Uint8Array; page?: number; qty?: number }[];
  const extraCells = extras.reduce((acc, e) => acc + Math.max(1, Math.round(e.qty ?? 1)), 0);
  const patchExtra = (i: number, patch: Record<string, unknown>) => up({ extras: extras.map((e, k) => (k === i ? { ...e, ...patch } : e)) });
  return (
    <Section label="// ADDITIONAL ART" help="Optional. Drop other images or PDF pages into leftover cells. Each takes as many cells as its quantity; the rest fill with copies of the main image.">
      {extras.map((e, i) => (
        <div key={`${e.name}-${i}`} className="pe-gang-job">
          <div className="pe-row" style={{ marginBottom: 8 }}>
            <span className="pe-gang-thumb"><Ic name="file" size={16} /></span>
            <span className="pe-label" style={{ fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span>
            <button className="pe-iconbtn" aria-label="Remove art" title="Remove art" onClick={() => up({ extras: extras.filter((_, k) => k !== i) })}><Ic name="trash" size={14} /></button>
          </div>
          <div className="pe-grid2">
            <div className="pe-field-col"><span className="pe-label-sm">Page</span><NumRaw value={e.page ?? 1} onValue={(v) => patchExtra(i, { page: Math.max(1, Math.round(v)) })} min={1} /></div>
            <div className="pe-field-col"><span className="pe-label-sm">Cells</span><NumRaw value={e.qty ?? 1} onValue={(v) => patchExtra(i, { qty: Math.max(1, Math.round(v)) })} min={1} /></div>
          </div>
        </div>
      ))}
      {extraCells > n && <div className="pe-gang-warn">More extra cells ({extraCells}) than fit the sheet ({n}) — some extras won&apos;t be placed. Use a bigger sheet or smaller cell, or reduce quantities.</div>}
      <div className="pe-gang-addfiles" onClick={() => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'application/pdf,image/*'; inp.multiple = true;
        inp.onchange = async () => {
          const list = Array.from(inp.files ?? []);
          const next = [...extras];
          for (const f of list) {
            let bytes = new Uint8Array(await f.arrayBuffer());
            // Wrap a raster image in a one-page PDF so it embeds like any source.
            if (f.type.startsWith('image/')) {
              const { imageToPdf } = await import('@/lib/imposition-toolkit/impose');
              bytes = new Uint8Array(await imageToPdf(bytes, f.type));
            }
            next.push({ name: f.name, bytes, page: 1, qty: 1 });
          }
          up({ extras: next });
        };
        inp.click();
      }}>
        <Ic name="upload" size={20} />
        <div>Drag and drop or <span style={{ color: 'var(--pe-violet)' }}>browse</span> to add another image or PDF.</div>
      </div>
    </Section>
  );
}

// ── Replicate (fill the selected sheet with copies, single-sheet items only) ──
function ReplicatePanel(p: PanelProps) {
  const { s, up, unit, onUnit, thumbs = [], pageSizes = [] } = p;
  const sheet = replicateSheet(s, pageSizes);
  const { N, extraCells, primaryCopies } = sheet;
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Replicate <b>fills the selected sheet</b> with as many copies of your image <b>at its own native size</b> as safely fit — reserving room for the margins and cut marks. It never resizes or squishes the art.
        For flat, single-sheet items only (cards, labels, stickers). Not for booklets, saddle/perfect-bound or comics.
      </div>
      <PaperSize {...p} />
      {sheet.hasImage && !sheet.fits ? (
        <div className="pe-gang-warn" style={{ margin: '2px 0 12px' }}>
          ⚠ Your image ({sheet.cellWIn.toFixed(2)}×{sheet.cellHIn.toFixed(2)}&quot;) is larger than the printable area of the {s.sheetWIn}×{s.sheetHIn}&quot; sheet once margins and cut marks are reserved. Use a bigger sheet or smaller margins.
        </div>
      ) : (
        <div className="pe-note" style={{ margin: '2px 0 12px' }}>
          {sheet.hasImage ? <>Your image is <b>{sheet.cellWIn.toFixed(2)}×{sheet.cellHIn.toFixed(2)}&quot;</b>. </> : null}
          At its native size{sheet.rotated ? ' (rotated 90° to fit more)' : ''}, <b>{N}</b> safely fit ({sheet.cols}×{sheet.rows}) on the <b>{s.sheetWIn}×{s.sheetHIn}&quot;</b> sheet{extraCells > 0 ? ` (${extraCells} replaced by extra art)` : ''}.
        </div>
      )}
      <Section label="// WHITE SPACE" help="Paper margin around the whole grid and gutters between cells.">
        <div className="pe-row"><span className="pe-label">Margin</span></div>
        <div className="pe-row"><NumIn valueIn={s.marginIn} unit={unit} onIn={(v) => up({ marginIn: Math.max(0, v) })} /></div>
        <div className="pe-row" style={{ marginTop: 8 }}><span className="pe-label">Gutters</span></div>
        <div className="pe-grid2">
          <div className="pe-field-col"><span className="pe-label-sm">Horizontal</span><NumIn valueIn={s.gutterXIn} unit={unit} onIn={(v) => up({ gutterXIn: Math.max(0, v) })} /></div>
          <div className="pe-field-col"><span className="pe-label-sm">Vertical</span><NumIn valueIn={s.gutterYIn} unit={unit} onIn={(v) => up({ gutterYIn: Math.max(0, v) })} /></div>
        </div>
      </Section>
      <MarksSection {...p} />
      <ExtraArtSection s={s} up={up} n={N} />
      {thumbs[0] && <div className="pe-note" style={{ marginTop: 10 }}>Main image: copies fill every cell not used by additional art.</div>}
    </>
  );
}

// ── Divinity Box (four-panel box flat with white/varnish spots) ─────────────
function DivinityBoxPanel(p: PanelProps) {
  const { s, up, onLoadSource, sourceBytes } = p;
  // The shop prints the box FOLDED in the jig (owner, 2026-12-27) — one panel
  // per file. A job saved before that has no `layout` and runs folded too.
  const folded = s.layout !== 'flat';
  const panels: readonly { key: 'a' | 'b' | 'c' | 'd'; label: string; hMm: number; wMm: number }[] = folded
    ? DIVINITY_BOX_FOLDED_PANELS.map((q) => ({ ...q, wMm: s.sideBleed === false ? 300 : 306 }))
    : DIVINITY_BOX_PANELS;
  // Self-heal, same as the cover tool: panels attached in an earlier session
  // with no armed source leave the editor stuck on "Drop a PDF to start".
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current || sourceBytes) return;
    const first = (['a', 'b', 'c', 'd'] as const)
      .map((k) => s[k] as { bytes?: Uint8Array } | null).find((a) => a?.bytes)?.bytes;
    if (first) { armed.current = true; onLoadSource?.(new Uint8Array(first), 'divinity-box'); }
  }, [sourceBytes, s, onLoadSource]);
  const pickArt = (key: 'a' | 'b' | 'c' | 'd') => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf,image/*';
    inp.onchange = async () => {
      const f = inp.files?.[0]; if (!f) return;
      let bytes = new Uint8Array(await f.arrayBuffer());
      if (f.type.startsWith('image/')) {
        const { imageToPdf } = await import('@/lib/imposition-toolkit/impose');
        bytes = new Uint8Array(await imageToPdf(bytes, f.type));
      }
      up({ [key]: { name: f.name, bytes } });
      // Arm the editor so preview/export can run — this tool builds from its own
      // panels and ignores the working source.
      onLoadSource?.(new Uint8Array(bytes), 'divinity-box');
    };
    inp.click();
  };
  return (
    <>
      <Section label="// LAYOUT" help="How the box goes under the heads. Folded is the shop's workflow: the box is folded up, ready to ship, and each printed panel is its own file placed in the jig. Flat is the old 306 × 575 blank.">
        <Radio label="Folded box in the jig" sub="One panel per file — A 306 × 210, B 306 × 208. The 45 mm sides get crystal stickers." on={folded} onSelect={() => up({ layout: 'folded' })} />
        <Radio label="Flat blank (legacy)" sub="The whole 306 × 575 flat — panels 45 / 210 / 45 / 208 / 45 with 5 mm breaks" on={!folded} onSelect={() => up({ layout: 'flat' })} />
        {folded && (
          <div style={{ marginTop: 8 }}>
            <Check icon="crop" label="Keep the 3 mm side bleed (306 mm wide)" sub="Off: the panel is cut to its 300 mm trim" checked={s.sideBleed !== false} onChange={(v) => up({ sideBleed: v })} />
          </div>
        )}
      </Section>
      {folded ? (
        <div className="pe-note" style={{ marginBottom: 12 }}>
          Each face comes out as its <b>own page and its own TIFF</b> at the panel&apos;s exact size — <b>A 306 × 210</b>, <b>B 306 × 208 mm</b> (300 trim + 3 mm bleed each side, 1:1). The two 45 mm sides are not printed; they take a sheet of stickers. Nothing is laid out on a sheet: place each file in the RIP at the jig pocket&apos;s origin and print that face. The white under-base (spot <b>W1</b>) and the varnish (<b>V1</b>) are built exactly as before, per panel.
        </div>
      ) : (
        <div className="pe-note" style={{ marginBottom: 12 }}>
          Full flat box layout — <b>306 × 575 mm</b> incl. 3&nbsp;mm bleed left+right (trim 300 × 575, 1:1). A 2 mm offset at the top, then panels 45 / 210 / 45 / 208 / 45 with <b>5 mm hard breaks</b> between them; the offset and the breaks carry no art. Upload artwork for each printable panel below; art spans the full width so the side trims cut through ink.
          Because the box is black, a white under-base (spot <b>W1</b>) prints behind every panel; add gloss varnish (spot <b>V1</b>) if you need it.
        </div>
      )}
      <Section label="// PANELS" help={folded
        ? 'Each printed face takes its own artwork (PDF or image), fitted to the panel and clipped to it. A and B are the two big faces; the 45 mm sides are not printed (stickers), E is the glue tab.'
        : 'Each panel takes its own artwork (PDF or image), placed at its exact size on the flat and clipped to it — nothing prints in the 5 mm breaks. Panel E is a no-print glue tab.'}>
        {panels.map((panel) => {
          const art = s[panel.key] as { name: string } | null | undefined;
          return (
            <div key={panel.key} className="pe-gang-job">
              <div className="pe-row" style={{ marginBottom: 6 }}>
                <span className="pe-gang-thumb"><b style={{ fontSize: 13 }}>{panel.label}</b></span>
                <span className="pe-label" style={{ flex: 1 }}>Panel {panel.label} <span className="pe-label-sm">· {panel.wMm} × {panel.hMm} mm</span></span>
                {art && <button className="pe-iconbtn" aria-label="Remove art" title="Remove art" onClick={() => up({ [panel.key]: null })}><Ic name="trash" size={14} /></button>}
              </div>
              {art
                ? <div className="pe-note" style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>✓ {art.name} <button className="pe-chipbtn" style={{ marginLeft: 8 }} onClick={() => pickArt(panel.key)}>Replace</button></div>
                : <button className="pe-btn" onClick={() => pickArt(panel.key)}>Upload panel {panel.label}…</button>}
              {art && (
                <div style={{ marginTop: 8 }}>
                  <Check icon="droplet" label="White background is transparent"
                    sub="Knock the open white expanse out like a black one — no white, varnish or color there, the box shows. Small white areas and the subject keep printing."
                    checked={!!(s.whiteBg as Record<string, boolean> | undefined)?.[panel.key]}
                    onChange={(v) => up({ whiteBg: { ...((s.whiteBg as Record<string, boolean>) ?? {}), [panel.key]: v } })} />
                </div>
              )}
            </div>
          );
        })}
      </Section>
      <Section label="// FIT" help="How each panel's art fills its panel. Use full-coverage art so the panel prints edge to edge.">
        <select className="pe-select" value={s.fit ?? 'cover'} onChange={(e) => up({ fit: e.target.value })}>
          <option value="cover">Cover — fill the panel &amp; crop</option>
          <option value="contain">Contain — fit inside the panel</option>
          <option value="stretch">Stretch — distort to fill</option>
        </select>
      </Section>
      <Section label="// SPOT LAYERS" help="Named spot separations the RIP reads. W1 = white under-base (behind each panel); V1 = gloss varnish (on top).">
        <Check icon="droplet" label="White under-base (W1)" sub="Prints white behind every panel — required on black stock" checked={s.whiteUnder !== false} onChange={(v) => up({ whiteUnder: v })} />
        <Check icon="droplet" label="Gloss varnish (V1)" sub="Wherever the art prints, at full extent — the sealant over the image. Not choked; nothing on empty panel, gaps or flap" checked={!!s.varnish} onChange={(v) => up({ varnish: v })} />
      </Section>
      <Section label="// BLACK KNOCKOUT" help="Large open expanses of black need no ink on a black box: knocking them out lets the substrate show through, saves white and color, and reads deeper than black printed over a white base. ONLY big swaths qualify — blacks on the character, line art and bounded background elements are left alone.">
        <Check icon="droplet" label="Knock large black areas out of the plate" sub="Big black expanses print as bare box — no color, no W1, no V1" checked={s.knockoutBlack !== false} onChange={(v) => up({ knockoutBlack: v })} />
        {s.knockoutBlack !== false && (
          <>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label" style={{ flex: 1 }}>Smallest area to knock out</span>
              <select className="pe-select" value={s.knockoutMinAreaFrac ?? 0.02} onChange={(e) => up({ knockoutMinAreaFrac: Number(e.target.value) })} style={{ width: 150 }}>
                <option value={0.005}>0.5% of the panel</option>
                <option value={0.01}>1%</option>
                <option value={0.02}>2% (recommended)</option>
                <option value={0.05}>5%</option>
                <option value={0.1}>10% — only huge areas</option>
              </select>
            </div>
            <Check icon="crop" label="Protect the subject" sub="Segment the artwork so a black costume is never read as background (needs the segmentation models)" checked={s.protectSubject !== false} onChange={(v) => up({ protectSubject: v })} />
          </>
        )}
      </Section>
      {!folded && (
        <Section label="// MARKS" help="Off by default — no marks touch the artwork. Enable only if your finisher wants tiny fold ticks on the break centers (49.5 / 264.5 / 314.5 / 527.5 mm).">
          <Check icon="foldmarks" label="Fold ticks (off = no marks at all)" sub="Tiny guides in the panel gaps only — never over the art" checked={!!s.foldMarks} onChange={(v) => up({ foldMarks: v })} />
        </Section>
      )}
      <DivinityBoxTiffExport s={s} up={up} folded={folded} panels={panels} />
    </>
  );
}

// Production TIFF export: uncompressed, interleaved RGB + alpha + W1/V1 spot channels.
function DivinityBoxTiffExport({ s, up, folded, panels }: {
  s: StepSettings; up: (patch: StepSettings) => void; folded: boolean;
  panels: readonly { key: 'a' | 'b' | 'c' | 'd'; label: string; hMm: number; wMm: number }[];
}) {
  const [busy, setBusy] = useState<string>('');
  const [err, setErr] = useState('');
  const dpi = s.tiffDpi ?? 300;
  const art = (v: { bytes?: Uint8Array } | null | undefined) => (v?.bytes ? { bytes: v.bytes } : null);
  const withArt = panels.filter((q) => (s[q.key] as { bytes?: Uint8Array } | null)?.bytes);
  const hasArt = withArt.length > 0;
  const boxOpts = () => ({
    layout: (folded ? 'folded' : 'flat') as 'folded' | 'flat', sideBleed: s.sideBleed !== false,
    a: art(s.a), b: art(s.b), c: art(s.c), d: art(s.d),
    fit: (s.fit ?? 'cover') as 'cover' | 'contain' | 'stretch',
    whiteUnder: s.whiteUnder !== false, varnish: !!s.varnish, knockoutBlack: s.knockoutBlack !== false,
    knockoutMinAreaFrac: s.knockoutMinAreaFrac ?? 0.02, protectSubject: s.protectSubject !== false,
    whiteBg: (s.whiteBg ?? {}) as Partial<Record<'a' | 'b' | 'c' | 'd', boolean>>,
  });
  // Folded: ONE panel's TIFF, or every panel's in a zip. Flat: the whole flat.
  async function download(panel?: 'a' | 'b' | 'c' | 'd') {
    setBusy(panel ?? 'all'); setErr('');
    try {
      const { divinityBoxTiff, divinityBoxFoldedTiffs, downloadFile } = await import('@/lib/imposition-toolkit/impose');
      if (!folded) {
        downloadFile(await divinityBoxTiff({ ...boxOpts(), dpi }), 'divinity-box.tif', 'image/tiff');
      } else if (panel) {
        const label = panels.find((q) => q.key === panel)?.label ?? panel.toUpperCase();
        downloadFile(await divinityBoxTiff({ ...boxOpts(), dpi, panel }), `divinity-box-panel-${label}.tif`, 'image/tiff');
      } else {
        const files = await divinityBoxFoldedTiffs({ ...boxOpts(), dpi });
        const { zipStore } = await import('@/lib/imposition-toolkit/zip');
        downloadFile(zipStore(files.map((f) => ({ name: f.name, bytes: f.bytes }))), 'divinity-box-panels.zip', 'application/zip');
      }
    } catch (e) { setErr(e instanceof Error ? e.message : 'TIFF export failed.'); }
    finally { setBusy(''); }
  }
  // Proof PDF built from the SAME compositor as the TIFF, so its W1/V1 are real
  // Separation plates that follow the artwork (and the knockout and choke).
  async function downloadProof() {
    setBusy('proof'); setErr('');
    try {
      const { divinityBoxProof, downloadPdf } = await import('@/lib/imposition-toolkit/impose');
      const pdf = await divinityBoxProof({ ...boxOpts(), foldMarks: !folded && !!s.foldMarks, dpi: s.proofDpi ?? 150 });
      downloadPdf(pdf, 'divinity-box-proof.pdf');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Proof export failed.'); }
    finally { setBusy(''); }
  }
  return (
    <Section label="// TIFF EXPORT" help={folded
      ? 'One uncompressed, interleaved RGB TIFF per printed panel, with the W1 (white) and V1 (varnish) spot channels after the RGB and alpha — each the exact panel size, for the RIP to place at the jig pocket.'
      : 'Uncompressed, interleaved RGB TIFF with the W1 (white) and V1 (varnish) spot channels after it — the file your RIP opens for a black box.'}>
      <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
        <span className="pe-label" style={{ width: 56 }}>DPI</span>
        <select className="pe-select" value={dpi} onChange={(e) => up({ tiffDpi: Number(e.target.value) })} style={{ width: 130 }}>
          <option value={300}>300 (recommended)</option><option value={360}>360</option><option value={600}>600 (fine detail)</option>
        </select>
        <span style={{ flex: 1 }} />
        {!folded && <button className="pe-btn" onClick={() => download()} disabled={!!busy || !hasArt}>{busy === 'all' ? 'Rendering…' : 'Download TIFF'}</button>}
      </div>
      {folded && (
        <>
          {panels.map((q) => {
            const has = withArt.some((w) => w.key === q.key);
            return (
              <div key={q.key} className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                <span className="pe-label" style={{ flex: 1 }}>Panel {q.label} <span className="pe-label-sm">· {q.wMm} × {q.hMm} mm{has ? '' : ' · no art'}</span></span>
                <button className="pe-btn" onClick={() => download(q.key)} disabled={!!busy || !has}>{busy === q.key ? 'Rendering…' : `Download TIFF ${q.label}`}</button>
              </div>
            );
          })}
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>All panels with art</span>
            <button className="pe-btn" onClick={() => download()} disabled={!!busy || !hasArt}>{busy === 'all' ? 'Rendering…' : `Download all (${withArt.length}) as zip`}</button>
          </div>
        </>
      )}
      <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
        <span className="pe-label" style={{ width: 56 }}>Proof</span>
        <select className="pe-select" value={s.proofDpi ?? 150} onChange={(e) => up({ proofDpi: Number(e.target.value) })} style={{ width: 130 }}>
          <option value={100}>100 dpi</option><option value={150}>150 dpi</option><option value={300}>300 dpi</option>
        </select>
        <span style={{ flex: 1 }} />
        <button className="pe-btn" onClick={downloadProof} disabled={!!busy || !hasArt}>{busy === 'proof' ? 'Rendering…' : 'Download Proof PDF'}</button>
      </div>
      <div className="pe-note" style={{ marginTop: 8 }}>
        The proof carries <b>real W1/V1 separation plates</b> built by the same compositor as the TIFF{folded ? ', one page per panel' : ''}, so the knockout, the artwork&apos;s own transparency and the 3&nbsp;px white choke all show up when you check separations. (The step&apos;s own PDF stays a fast vector preview while you work; on export it carries the same real plates.)
      </div>
      <div className="pe-note" style={{ marginTop: 8 }}>
        Channels, in order: <b>R G B + transparency + W1 + V1</b> — 8-bit RGB with an alpha and the white/varnish spots, no compression, interleaved. (RGB, not CMYK, so it opens.) Transparency is respected everywhere: any area with no art — an empty panel, the gaps, around a logo — stays transparent and prints nothing, so the black box shows through. White & varnish follow the artwork, choked <b>3&nbsp;px</b> so no white halo shows past the art.
      </div>
      <div className="pe-note" style={{ marginTop: 6 }}>
        Use <b>300 dpi</b> — that&apos;s the file resolution an Epson X600 UV workflow wants. The head&apos;s 720×1440 is the RIP&apos;s output/screening resolution, not the file&apos;s; a 1440&nbsp;dpi file would be ~3&nbsp;GB and the RIP would just downsample it. 600 is only for very fine linework.
      </div>
      {err && <div className="form-error" style={{ marginTop: 8 }}>{err}</div>}
    </Section>
  );
}

function GangSheetPanel(p: PanelProps) {
  const { s, up, unit, onUnit, pageCount = 0, thumbs = [], pageSizes = [] } = p;
  // Sync one job per source page whenever the loaded document changes.
  useEffect(() => {
    if (pageCount > 0 && s.docPages !== pageCount) {
      up({
        docPages: pageCount,
        jobs: pageSizes.slice(0, pageCount).map((sz, i) => ({
          srcIdx: 0, page: i + 1, qty: 1, padPt: 0, allowRotate: false, wPt: sz.wPt, hPt: sz.hPt,
        })),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageCount, pageSizes]);

  const usableW = (s.sheetWIn - s.marginLeftIn - s.marginRightIn) * 72;
  const usableH = (s.sheetHIn - s.marginTopIn - s.marginBottomIn) * 72;
  const jobs = (s.jobs ?? []) as { srcIdx: number; page: number; qty: number; padPt: number; allowRotate: boolean; wPt?: number; hPt?: number }[];
  const jobFits = (j: typeof jobs[number]) => {
    if (!j.wPt || !j.hPt) return true;
    const bw = j.wPt + 2 * (j.padPt || 0), bh = j.hPt + 2 * (j.padPt || 0);
    return (bw <= usableW && bh <= usableH) || (j.allowRotate && bh <= usableW && bw <= usableH);
  };
  const patchJob = (i: number, patch: Record<string, unknown>) => up({ jobs: jobs.map((j, k) => (k === i ? { ...j, ...patch } : j)) });
  return (
    <>
      <PaperSize {...p} />
      <Section label="// OPTIONS" help="Press work style and planning allowances (recorded on the job; layout is unchanged).">
        <span className="pe-label-sm">Work Style</span>
        <div className="pe-cards2" style={{ marginTop: 6 }}>
          {WORK_STYLES.map((w) => (
            <SelCard key={w.id} on={s.workStyle === w.id} off={s.workStyle !== w.id} cap={w.label.toUpperCase()} onClick={() => up({ workStyle: w.id })}>
              <Ic name="gangsheet" size={20} />
            </SelCard>
          ))}
        </div>
        <div className="pe-label-sm" style={{ margin: '6px 0 10px' }}>{WORK_STYLES.find((w) => w.id === s.workStyle)?.cap}</div>
        <span className="pe-label-sm">Makeready sheet count</span>
        <div className="pe-row" style={{ marginTop: 5 }}><NumRaw value={s.makeready} onValue={(v) => up({ makeready: Math.max(0, Math.round(v)) })} /></div>
        <span className="pe-label-sm">Running spoilage</span>
        <div className="pe-row" style={{ marginTop: 5, marginBottom: 0 }}><NumRaw value={s.spoilagePct} onValue={(v) => up({ spoilagePct: Math.max(0, v) })} /><span className="pe-label-sm">%</span></div>
      </Section>
      <Section label="// WHITE SPACE" help="Margins around the sheet plus the gutter between jobs.">
        <div className="pe-row"><span className="pe-label">Margins</span><span style={{ flex: 1 }} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-gang-margins">
          <div className="pe-field-col" style={{ gridArea: 'top' }}><span className="pe-label-sm">Top</span><NumIn valueIn={s.marginTopIn} unit={unit} onIn={(v) => up({ marginTopIn: v })} /></div>
          <div className="pe-field-col" style={{ gridArea: 'left' }}><span className="pe-label-sm">Left</span><NumIn valueIn={s.marginLeftIn} unit={unit} onIn={(v) => up({ marginLeftIn: v })} /></div>
          <div className="pe-field-col" style={{ gridArea: 'right' }}><span className="pe-label-sm">Right</span><NumIn valueIn={s.marginRightIn} unit={unit} onIn={(v) => up({ marginRightIn: v })} /></div>
          <div className="pe-field-col" style={{ gridArea: 'bot' }}><span className="pe-label-sm">Bottom</span><NumIn valueIn={s.marginBottomIn} unit={unit} onIn={(v) => up({ marginBottomIn: v })} /></div>
        </div>
        <div className="pe-row" style={{ marginTop: 10 }}><span className="pe-label">Gutters</span></div>
        <div className="pe-field-col"><span className="pe-label-sm">Between jobs</span><NumIn valueIn={s.gutterIn} unit={unit} onIn={(v) => up({ gutterIn: v })} /></div>
      </Section>
      <MarksSection {...p} />
      <BleedsSection {...p} />
      <Section label="// JOBS" help="Each source page is a job: set its run quantity, padding and rotation.">
        {jobs.map((j, i) => (
          <div key={`${j.srcIdx}-${j.page}-${i}`} className="pe-gang-job">
            <div className="pe-row" style={{ marginBottom: 8 }}>
              <span className="pe-gang-thumb">{j.srcIdx === 0 && thumbs[j.page - 1] ? <img src={thumbs[j.page - 1]} alt="" /> : <Ic name="file" size={16} />}</span>
              <span className="pe-label" style={{ fontWeight: 600, flex: 1 }}>{j.srcIdx === 0 ? `Page ${j.page}` : `File ${j.srcIdx} · p${j.page}`}</span>
              <button className="pe-iconbtn" aria-label="Remove job" title="Remove job" onClick={() => up({ jobs: jobs.filter((_, k) => k !== i) })}><Ic name="trash" size={14} /></button>
            </div>
            <span className="pe-label-sm">Quantity</span>
            <div className="pe-row" style={{ marginTop: 4 }}><NumRaw value={j.qty} onValue={(v) => patchJob(i, { qty: Math.max(0, Math.round(v)) })} min={0} /></div>
            <span className="pe-label-sm">Padding</span>
            <div className="pe-row" style={{ marginTop: 4 }}>
              <NumRaw value={j.padPt} onValue={(v) => patchJob(i, { padPt: Math.max(0, v) })} />
              <span className="pe-label-sm">pt</span>
            </div>
            <Check icon="rotate" label="Allow rotation" checked={j.allowRotate} onChange={(v) => patchJob(i, { allowRotate: v })} />
            {!jobFits(j) && <div className="pe-gang-warn">Sheet too small to fit all jobs. Increase paper size or reduce margins/gutters.</div>}
          </div>
        ))}
        <div className="pe-gang-addfiles" onClick={() => {
          const inp = document.createElement('input');
          inp.type = 'file'; inp.accept = 'application/pdf'; inp.multiple = true;
          inp.onchange = async () => {
            const list = Array.from(inp.files ?? []);
            const { getPageSizes } = await import('@/lib/imposition-toolkit/impose');
            const files = [...(s.files ?? [])];
            const newJobs = [...jobs];
            for (const f of list) {
              const bytes = new Uint8Array(await f.arrayBuffer());
              const sizes = await getPageSizes(bytes);
              files.push({ name: f.name, bytes });
              sizes.forEach((sz, pi) => newJobs.push({ srcIdx: files.length, page: pi + 1, qty: 1, padPt: 0, allowRotate: false, wPt: sz.wPt, hPt: sz.hPt }));
            }
            up({ files, jobs: newJobs });
          };
          inp.click();
        }}>
          <Ic name="upload" size={20} />
          <div>Drag and drop a file here or <span style={{ color: 'var(--pe-violet)' }}>browse</span> to add it to the gang sheet.</div>
        </div>
      </Section>
    </>
  );
}

// ── Custom impose (per-cell page + rotation) ─────────────────────────────────
function fillCells(preset: string, cols: number, rows: number): { page: number; rot: 0 | 90 | 180 | 270 }[] {
  const n = cols * rows;
  if (preset === 'repeat') return Array.from({ length: n }, () => ({ page: 1, rot: 0 as const }));
  if (preset === 'cutstack') return Array.from({ length: n }, (_, i) => ({ page: i + 1, rot: 0 as const }));   // sheet count applied downstream
  if (preset === 'saddle' && n >= 4) {
    // 4-up quarto-style: top row rotated 180.
    const cells = Array.from({ length: n }, (_, i) => ({ page: i + 1, rot: (Math.floor(i / cols) === 0 ? 180 : 0) as 0 | 180 }));
    return cells as { page: number; rot: 0 | 90 | 180 | 270 }[];
  }
  return Array.from({ length: n }, (_, i) => ({ page: i + 1, rot: 0 as const }));
}

function CustomImposePanel(p: PanelProps) {
  const { s, up, pageCount = 0 } = p;
  const cells = (s.cells ?? []) as { page: number; rot: 0 | 90 | 180 | 270 }[];
  const [sel, setSel] = useState(0);
  const setGrid = (cols: number, rows: number) => {
    const next = Array.from({ length: cols * rows }, (_, i) => cells[i] ?? { page: i + 1, rot: 0 as const });
    up({ cols, rows, cells: next });
  };
  const cell = cells[sel];
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Custom Impose keeps pages at their original size ratio inside each cell. To change the page size first, chain a <b>Resize</b> step before this one.
      </div>
      <Section label="// GRID LAYOUT" help="Click a cell to select it, then set its page and rotation.">
        <div className="pe-grid2" style={{ marginBottom: 10 }}>
          <div className="pe-row" style={{ margin: 0 }}><span className="pe-label" style={{ width: 56 }}>Columns</span><NumRaw value={s.cols} onValue={(v) => setGrid(Math.max(1, Math.min(6, Math.round(v))), s.rows)} min={1} /></div>
          <div className="pe-row" style={{ margin: 0 }}><span className="pe-label" style={{ width: 40 }}>Rows</span><NumRaw value={s.rows} onValue={(v) => setGrid(s.cols, Math.max(1, Math.min(6, Math.round(v))))} min={1} /></div>
        </div>
        <div className="pe-ci-grid" style={{ gridTemplateColumns: `repeat(${s.cols}, 1fr)`, aspectRatio: `${s.sheetWIn} / ${s.sheetHIn}` }}>
          {cells.map((c, i) => (
            <button key={i} className={`pe-ci-cell ${sel === i ? 'pe-on' : ''}`} onClick={() => setSel(i)}>
              <span style={{ transform: c.rot ? `rotate(${c.rot}deg)` : undefined }}>{c.page || '—'}</span>
            </button>
          ))}
        </div>
        {cell && (
          <div style={{ marginTop: 12 }}>
            <div className="pe-row">
              <span className="pe-label pe-w96">Cell {sel + 1} page</span>
              <NumRaw value={cell.page} onValue={(v) => up({ cells: cells.map((c, i) => (i === sel ? { ...c, page: Math.max(0, Math.round(v)) } : c)) })} w={70} min={0} />
              <span className="pe-label-sm">0 = blank</span>
            </div>
            <div className="pe-row" style={{ marginBottom: 0 }}>
              <span className="pe-label pe-w96">Rotation</span>
              {([0, 90, 180, 270] as const).map((r) => (
                <button key={r} className={`pe-chipbtn ${cell.rot === r ? 'pe-chip-on' : ''}`} onClick={() => up({ cells: cells.map((c, i) => (i === sel ? { ...c, rot: r } : c)) })}>{r}°</button>
              ))}
            </div>
          </div>
        )}
      </Section>
      <Section label="// PRESETS" help="Fill strategies. You can edit cells afterwards.">
        <div className="pe-cards2">
          {[['sequential', 'Sequential'], ['repeat', 'Repeat'], ['saddle', 'Saddle Stitch'], ['cutstack', 'Cut and Stack']].map(([id, label]) => (
            <SelCard key={id} on={s.preset === id} off={s.preset !== id} cap={label!.toUpperCase()}
              onClick={() => up({ preset: id, cells: fillCells(id!, s.cols, s.rows) })}>
              <Ic name={id === 'saddle' ? 'booklet' : id === 'cutstack' ? 'cutstack' : id === 'repeat' ? 'cards' : 'grid'} size={20} />
            </SelCard>
          ))}
        </div>
        <div className="pe-note">Pick a strategy to fill cells automatically, then fine-tune any cell by hand ({pageCount || '—'} source pages).</div>
      </Section>
      <PaperSize {...p} />
      <Section label="// WHITE SPACE" help="Sheet margins and cell gutters.">
        <div className="pe-grid2">
          <div className="pe-field-col"><span className="pe-label-sm">Margin</span><NumIn valueIn={s.marginIn} unit={p.unit} onIn={(v) => up({ marginIn: v })} /></div>
          <div className="pe-field-col"><span className="pe-label-sm">Gutter</span><NumIn valueIn={s.gutterIn} unit={p.unit} onIn={(v) => up({ gutterIn: v })} /></div>
        </div>
      </Section>
      <MarksSection {...p} />
    </>
  );
}

// ── PDF Tools + Layers ───────────────────────────────────────────────────────
function PdfToolsPanel({ s, up }: PanelProps) {
  return (
    <Section label="// OPERATION" help="Whole-file maintenance. Encrypt, decrypt and linearize run on qpdf compiled to WebAssembly — still entirely in your browser.">
      <div className="pe-chipwrap" style={{ marginBottom: 12 }}>
        {([['optimize', '⚡ Optimize'], ['linearize', '🌐 Linearize'], ['encrypt', '🔒 Encrypt'], ['decrypt', '🔓 Decrypt'], ['repair', '🛠 Repair']] as const).map(([op, label]) => (
          <button key={op} className={`pe-chipbtn ${s.op === op ? 'pe-chip-on' : ''}`} onClick={() => up({ op })}>{label}</button>
        ))}
      </div>
      {s.op === 'optimize' && (
        <>
          <Check icon="layers" label="Generate object streams (smaller)" checked={s.useObjectStreams !== false} onChange={(v) => up({ useObjectStreams: v })} />
          <Check icon="trash" label="Remove unreferenced objects" checked={s.removeUnused !== false} onChange={(v) => up({ removeUnused: v })} />
          <div className="pe-note">Rebuilds the file with compressed object streams — often 10-40% smaller.</div>
        </>
      )}
      {s.op === 'linearize' && (
        <div className="pe-note">Rewrites the file for fast web view (byte-serving) via qpdf — first page renders before the rest downloads.</div>
      )}
      {s.op === 'encrypt' && (
        <>
          <span className="pe-label-sm">User password (to open)</span>
          <input className="pe-input" type="password" style={{ margin: '5px 0 10px' }} value={s.userPassword ?? ''} onChange={(e) => up({ userPassword: e.target.value })} />
          <span className="pe-label-sm">Owner password (permissions — optional)</span>
          <input className="pe-input" type="password" style={{ margin: '5px 0 10px' }} value={s.ownerPassword ?? ''} onChange={(e) => up({ ownerPassword: e.target.value })} />
          <div className="pe-note">AES-256 encryption via qpdf. Applied at export; the live preview shows the unencrypted content.</div>
        </>
      )}
      {s.op === 'decrypt' && (
        <>
          <span className="pe-label-sm">Password (leave blank for restriction-only files)</span>
          <input className="pe-input" type="password" style={{ margin: '5px 0 10px' }} value={s.password ?? ''} onChange={(e) => up({ password: e.target.value })} />
          <div className="pe-note">Removes encryption you are authorized to remove — with the password via qpdf, or directly for permission-flag-only files.</div>
        </>
      )}
      {s.op === 'repair' && (
        <>
          <Check icon="settings" label="Re-serialize PDF (fix xref, streams)" checked onChange={() => {}} />
          <Check icon="eraser" label="Strip metadata (title, author, etc.)" checked={!!s.stripMetadata} onChange={(v) => up({ stripMetadata: v })} />
          <Check icon="trash" label="Remove annotations" checked={!!s.removeAnnotations} onChange={(v) => up({ removeAnnotations: v })} />
          <Check icon="close" label="Remove JavaScript / actions" checked={s.removeJavaScript !== false} onChange={(v) => up({ removeJavaScript: v })} />
        </>
      )}
    </Section>
  );
}

function LayersPanel({ s, up, layerEntries = [], onToggleLayer, sourceBytes }: PanelProps) {
  const [pdfLayers, setPdfLayers] = useState<{ name: string }[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!sourceBytes) { setPdfLayers([]); return; }
    import('@/lib/imposition-toolkit/impose').then(({ readLayers }) => readLayers(sourceBytes.slice()))
      .then((ls) => { if (!cancelled) setPdfLayers(ls); })
      .catch(() => { if (!cancelled) setPdfLayers([]); });
    return () => { cancelled = true; };
  }, [sourceBytes]);
  const states = (s.states ?? []) as { name: string; state: 'on' | 'off' | 'default' }[];
  const stateOf = (name: string) => states.find((x) => x.name === name)?.state ?? 'default';
  const cycle = (name: string) => {
    const cur = stateOf(name);
    const next = cur === 'default' ? 'off' : cur === 'off' ? 'on' : 'default';
    up({ states: [...states.filter((x) => x.name !== name), { name, state: next }] });
  };
  const empty = (!pdfLayers || pdfLayers.length === 0) && layerEntries.length === 0;
  return (
    <Section label="// LAYERS" help="Optional-content (OCG) layers in the PDF, plus layers contributed by workflow steps.">
      {empty ? (
        <div className="pe-layers-empty">
          <Ic name="layers" size={26} />
          <div style={{ fontWeight: 600, marginTop: 8 }}>No layers detected</div>
          <div className="pe-label-sm" style={{ marginTop: 4, lineHeight: 1.5 }}>
            Add a Color Bar or Cutter Marks step with a layer name to create toggleable layers.
          </div>
        </div>
      ) : (
        <>
          {(pdfLayers ?? []).map((l) => {
            const st = stateOf(l.name);
            return (
              <div key={l.name} className="pe-row" style={{ marginBottom: 8 }}>
                <Ic name="layers" size={15} />
                <span className="pe-label" style={{ flex: 1 }}>{l.name} <span className="pe-label-sm">· PDF layer</span></span>
                <button className="pe-chipbtn" onClick={() => cycle(l.name)}>{st === 'default' ? 'Default' : st === 'on' ? 'Forced on' : 'Forced off'}</button>
              </div>
            );
          })}
          {layerEntries.map((l) => (
            <div key={l.stepId} className="pe-row" style={{ marginBottom: 8 }}>
              <Ic name="layers" size={15} />
              <span className="pe-label" style={{ flex: 1 }}>{l.name} <span className="pe-label-sm">· {l.stepLabel}</span></span>
              <button className={`pe-eye ${l.enabled ? '' : 'pe-eye-off'}`} style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                onClick={() => onToggleLayer?.(l.stepId)}><Ic name={l.enabled ? 'eye' : 'eyeoff'} size={16} /></button>
            </div>
          ))}
        </>
      )}
    </Section>
  );
}

// ── Compact panels for the remaining tools ───────────────────────────────────
function SimplePanels({ type, s, up, unit, onUnit, pageCount }: PanelProps & { type: StepType }) {
  switch (type) {
    case 'shuffle':
      return (
        <>
          <Section label="// PAGES" help="Page reordering expression.">
            <span className="pe-label-sm">Pattern</span>
            <input className="pe-input" style={{ marginTop: 5 }} value={s.pattern} onChange={(e) => up({ pattern: e.target.value })} />
            <div className="pe-note" style={{ marginTop: 12 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Syntax:</div>
              <div><code>all</code> — All pages · <code>1-5</code> Range · <code>5-1</code> Reverse</div>
              <div><code>odd</code>, <code>even</code>, <code>last</code>, <code>first</code></div>
              <div><code>5*(1)</code> Repeat · <code>[a, b]</code> Interleave</div>
            </div>
          </Section>
          <Section label="// QUICK ACTIONS" help="Common presets.">
            <div className="pe-row" style={{ flexWrap: 'wrap', marginBottom: 0 }}>
              <button className="pe-chipbtn" onClick={() => up({ pattern: 'last-1' })}><Ic name="shuffle" size={14} /> Reverse</button>
              <button className="pe-chipbtn" onClick={() => up({ pattern: 'odd' })}>Odd only</button>
              <button className="pe-chipbtn" onClick={() => up({ pattern: 'even' })}>Even only</button>
            </div>
          </Section>
        </>
      );
    case 'rotate':
      return (
        <Section label="// ROTATION" help="Rotate the selected pages.">
          <div className="pe-cards2" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
            {[90, 180, 270].map((d) => <SelCard key={d} on={s.angle === d} off={s.angle !== d} cap={`${d}°`} onClick={() => up({ angle: d })}><Ic name="rotate" size={22} /></SelCard>)}
          </div>
          <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}><span className="pe-label">Pages</span><input className="pe-input" value={s.pages} onChange={(e) => up({ pages: e.target.value })} /></div>
        </Section>
      );
    case 'flip':
      return (
        <Section label="// FLIP" help="Mirror page content (iron-on transfers, window clings).">
          <div className="pe-cards2">
            <SelCard on={s.dir === 'h'} off={s.dir !== 'h'} cap="HORIZONTAL" onClick={() => up({ dir: 'h' })}><Ic name="flip" size={22} /></SelCard>
            <SelCard on={s.dir === 'v'} off={s.dir !== 'v'} cap="VERTICAL" onClick={() => up({ dir: 'v' })}><Ic name="flip" size={22} /></SelCard>
          </div>
        </Section>
      );
    case 'crop':
      return (
        <Section label="// CROP" help="Inches trimmed from each edge (sets CropBox + TrimBox).">
          <div className="pe-grid2">
            {(['top', 'right', 'bottom', 'left'] as const).map((e) => (
              <div key={e} className="pe-field-col"><span className="pe-label-sm">{e[0]!.toUpperCase() + e.slice(1)}</span><NumIn valueIn={s[e]} unit={unit} onIn={(v) => up({ [e]: v })} /></div>
            ))}
          </div>
          <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}><UnitSel unit={unit} onChange={onUnit} /></div>
        </Section>
      );
    case 'resize':
      return (
        <Section label="// RESIZE" help="Scale by percent, or fit/stretch to a target size.">
          <select className="pe-select" value={s.mode} onChange={(e) => up({ mode: e.target.value })}>
            <option value="scale">Scale %</option><option value="fit">Fit to size</option><option value="stretch">Stretch to size</option>
          </select>
          {s.mode === 'scale' ? (
            <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}><span className="pe-label">Scale</span><NumRaw value={s.scalePct} onValue={(v) => up({ scalePct: v })} w={90} /><span className="pe-label-sm">%</span></div>
          ) : (
            <div className="pe-grid2" style={{ marginTop: 10 }}>
              <div className="pe-field-col"><span className="pe-label-sm">Width</span><NumIn valueIn={s.targetWIn} unit={unit} onIn={(v) => up({ targetWIn: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Height</span><NumIn valueIn={s.targetHIn} unit={unit} onIn={(v) => up({ targetHIn: v })} /></div>
            </div>
          )}
        </Section>
      );
    case 'split': {
      const mode: string = s.mode ?? (s.ranges?.trim() ? 'ranges' : 'each');
      const every = Math.max(1, Math.round(s.every ?? 2));
      const files = !pageCount ? 0 : mode === 'each' ? pageCount : mode === 'every' ? Math.ceil(pageCount / every)
        : String(s.ranges ?? '').split(',').filter((r) => /^\s*\d+(\s*-\s*\d+)?\s*$/.test(r)).length;
      return (
        <Section label="// SPLIT" help="How the output is cut into files when you click Download. The parts come down as one zip, named by the pages they hold. The preview shows the whole, un-split output.">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Radio label="Every page" sub="One PDF per page" on={mode === 'each'} onSelect={() => up({ mode: 'each' })} />
            <Radio label="Every N pages" sub="Files of N pages each" on={mode === 'every'} onSelect={() => up({ mode: 'every' })} />
            <Radio label="Page ranges" sub="Type the ranges yourself" on={mode === 'ranges'} onSelect={() => up({ mode: 'ranges' })} />
          </div>
          {mode === 'every' && (
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label-sm">Pages per file</span>
              <input className="pe-input" type="number" min={1} value={every} onChange={(e) => up({ every: Math.max(1, Number(e.target.value) || 1) })} style={{ width: 80 }} />
            </div>
          )}
          {mode === 'ranges' && (
            <input className="pe-input" style={{ marginTop: 8 }} value={s.ranges ?? ''} onChange={(e) => up({ ranges: e.target.value })} placeholder={pageCount ? `1-${pageCount}` : '1-5, 6-10'} />
          )}
          <div className="pe-note" style={{ marginTop: 8 }}>
            {pageCount ? <>{files} file{files === 1 ? '' : 's'} from {pageCount} page{pageCount === 1 ? '' : 's'}. </> : null}
            Download gives one zip of the parts{files === 1 ? ' (a single part comes down as a PDF)' : ''}.
          </div>
        </Section>
      );
    }
    case 'merge':
      return (
        <Section label="// FILES" help="PDFs appended after the loaded document, in order.">
          {(s.files as { name: string }[]).map((m, i) => (
            <div key={i} className="pe-row" style={{ marginBottom: 6 }}>
              <span className="pe-label-sm" style={{ flex: 1 }}>+ {m.name}</span>
              <button className="pe-iconbtn" aria-label="Remove file" title="Remove file" onClick={() => up({ files: (s.files as unknown[]).filter((_, j) => j !== i) })}><Ic name="close" size={14} /></button>
            </div>
          ))}
          <button className="pe-chipbtn" onClick={() => {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = 'application/pdf'; inp.multiple = true;
            inp.onchange = async () => {
              const list = Array.from(inp.files ?? []);
              const loaded = await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
              up({ files: [...(s.files as unknown[]), ...loaded] });
            };
            inp.click();
          }}><Ic name="addstep" size={14} /> Add PDFs</button>
        </Section>
      );
    case 'overlay':
      return (
        <Section label="// STAMP" help="A PDF drawn over every page of the document.">
          <button className="pe-chipbtn" onClick={() => {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = 'application/pdf';
            inp.onchange = async () => { const f = inp.files?.[0]; if (f) up({ stamp: new Uint8Array(await f.arrayBuffer()), stampName: f.name }); };
            inp.click();
          }}><Ic name="upload" size={14} /> {s.stampName || 'Choose stamp PDF'}</button>
          <div className="pe-row" style={{ marginTop: 10 }}><span className="pe-label pe-w96">Opacity</span><NumRaw value={Math.round(s.opacity * 100)} onValue={(v) => up({ opacity: Math.min(100, Math.max(0, v)) / 100 })} w={80} /><span className="pe-label-sm">%</span></div>
          <select className="pe-select" value={s.mode} onChange={(e) => up({ mode: e.target.value })}>
            <option value="center">Center</option><option value="fill">Fill</option><option value="tile">Tile</option>
          </select>
        </Section>
      );
    case 'distort': {
      const dia = s.cylinderDiaMm ?? 150, plate = s.plateThickMm ?? 1.7;
      const circ = Math.PI * dia, printCirc = Math.PI * (dia + 2 * plate);
      const cylFactor = (circ / printCirc) * 100;
      return (
        <>
          <Section label="// CALCULATION MODE" help="Compute the shrink factor from the cylinder, or type it directly.">
            <div className="pe-chipwrap" style={{ marginBottom: 12 }}>
              <button className={`pe-chipbtn ${s.calcMode !== 'custom' ? 'pe-chip-on' : ''}`} onClick={() => up({ calcMode: 'cylinder', factorPct: cylFactor })}>Cylinder</button>
              <button className={`pe-chipbtn ${s.calcMode === 'custom' ? 'pe-chip-on' : ''}`} onClick={() => up({ calcMode: 'custom' })}>Custom</button>
            </div>
            {s.calcMode !== 'custom' ? (
              <>
                <span className="pe-label-sm">Cylinder Diameter</span>
                <div className="pe-row" style={{ marginTop: 4 }}><NumRaw value={dia} onValue={(v) => up({ cylinderDiaMm: v, factorPct: (Math.PI * v / (Math.PI * (v + 2 * plate))) * 100 })} w={90} /><span className="pe-label-sm">mm</span></div>
                <span className="pe-label-sm">Plate Thickness</span>
                <div className="pe-row" style={{ marginTop: 4, marginBottom: 0 }}><NumRaw value={plate} onValue={(v) => up({ plateThickMm: v, factorPct: (Math.PI * dia / (Math.PI * (dia + 2 * v))) * 100 })} w={90} /><span className="pe-label-sm">mm</span></div>
              </>
            ) : (
              <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Factor</span><NumRaw value={s.factorPct} onValue={(v) => up({ factorPct: v })} w={90} /><span className="pe-label-sm">%</span></div>
            )}
          </Section>
          <Section label="// DIRECTION" help="Which axis pre-shrinks to cancel cylinder stretch.">
            <select className="pe-select" value={s.direction} onChange={(e) => up({ direction: e.target.value })}>
              <option value="circ">Circumferential (height only)</option><option value="cross">Cross-web (width)</option><option value="both">Both</option>
            </select>
            <div className="pe-name-preview" style={{ marginTop: 12 }}>
              <div className="pe-label-sm">COMPUTED RESULT</div>
              <div className="pe-mono" style={{ fontSize: 13, display: 'grid', gap: 3, marginTop: 6 }}>
                <span>Scale factor&nbsp;&nbsp;{((s.factorPct ?? 100) / 100).toFixed(6)}</span>
                <span>Percentage&nbsp;&nbsp;&nbsp;&nbsp;{(s.factorPct ?? 100).toFixed(3)}%</span>
                {s.calcMode !== 'custom' && <><span>Base circumference&nbsp;&nbsp;{circ.toFixed(2)} mm</span><span>Print circumference&nbsp;{printCirc.toFixed(2)} mm</span></>}
              </div>
            </div>
          </Section>
        </>
      );
    }
    case 'bleed':
      return (
        <Section label="// BLEED" help="Scales content outward to fabricate bleed; trim recorded in TrimBox.">
          <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Bleed</span><NumIn valueIn={s.bleedIn} unit={unit} onIn={(v) => up({ bleedIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        </Section>
      );
    case 'headerfooter':
      return (
        <Section label="// TEXT BANDS" help="Running header and footer. Tokens fill in per page at export.">
          <span className="pe-label-sm">Header</span>
          <input className="pe-input" style={{ margin: '5px 0 6px' }} value={s.header} onChange={(e) => up({ header: e.target.value })} />
          <span className="pe-label-sm">Footer</span>
          <input className="pe-input" style={{ margin: '5px 0 6px' }} value={s.footer} onChange={(e) => up({ footer: e.target.value })} />
          <div className="pe-label-sm" style={{ margin: '4px 0 5px' }}>Insert variable (into footer)</div>
          <div className="pe-chipwrap" style={{ marginBottom: 10 }}>
            {['[page]', '[pages]', '[file-name]', '[date]', '[time]'].map((t) => (
              <button key={t} className="pe-chipbtn pe-mono" onClick={() => up({ footer: `${s.footer ?? ''}${s.footer ? ' ' : ''}${t}` })}>{t}</button>
            ))}
          </div>
          <div className="pe-row" style={{ marginBottom: 0 }}>
            <select className="pe-select" value={s.align} onChange={(e) => up({ align: e.target.value })}>
              <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
            </select>
            <NumRaw value={s.fontSizePt} onValue={(v) => up({ fontSizePt: v })} w={70} /><span className="pe-label-sm">pt</span>
          </div>
        </Section>
      );
    case 'slugline':
      return (
        <>
          <Section label="// PRESETS" help="Common slug templates.">
            <div className="pe-chipwrap">
              {([['Standard', '[file-name] · [date] · [page-count]pp'], ['Minimal', '[file-name]'], ['Full Job Info', '[file-name] · [date] [time] · page [page] of [page-count]'], ['Proof', 'PROOF · [file-name] · [date] · NOT FOR PRODUCTION']] as const).map(([label, tpl]) => (
                <button key={label} className={`pe-chipbtn ${s.text === tpl ? 'pe-chip-on' : ''}`} onClick={() => up({ text: tpl })}>{label}</button>
              ))}
            </div>
          </Section>
          <Section label="// TEMPLATE" help="Click a token to insert it.">
            <input className="pe-input pe-mono" value={s.text} onChange={(e) => up({ text: e.target.value })} />
            <div className="pe-label-sm" style={{ margin: '8px 0 5px' }}>Insert token</div>
            <div className="pe-chipwrap">
              {['[file-name]', '[page]', '[page-count]', '[date]', '[time]'].map((t) => (
                <button key={t} className="pe-chipbtn pe-mono" onClick={() => up({ text: `${s.text ?? ''}${s.text ? ' · ' : ''}${t}` })}>{t}</button>
              ))}
            </div>
          </Section>
          <Section label="// PLACEMENT" help="Edge + size.">
            <div className="pe-row" style={{ marginBottom: 0 }}>
              <select className="pe-select" value={s.position} onChange={(e) => up({ position: e.target.value })}>
                <option value="bottom">Bottom</option><option value="top">Top</option>
              </select>
              <NumRaw value={s.fontSizePt} onValue={(v) => up({ fontSizePt: v })} w={70} /><span className="pe-label-sm">pt</span>
            </div>
          </Section>
        </>
      );
    case 'foldmarks':
      return (
        <Section label="// FOLD SCHEME" help="Fold position ticks.">
          <select className="pe-select" value={s.scheme} onChange={(e) => up({ scheme: e.target.value })}>
            {['half', 'letter', 'zfold', 'gate', 'doubleparallel', 'roll', 'accordion', 'custom'].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          {s.scheme === 'custom' && <input className="pe-input" style={{ marginTop: 8 }} placeholder="33,66 (%)" value={s.positions ?? ''} onChange={(e) => up({ positions: e.target.value })} />}
          <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}>
            <select className="pe-select" value={s.orientation} onChange={(e) => up({ orientation: e.target.value })}>
              <option value="vertical">Vertical folds</option><option value="horizontal">Horizontal folds</option>
            </select>
            <select className="pe-select" value={s.style} onChange={(e) => up({ style: e.target.value })}>
              <option value="dashed">Dashed</option><option value="solid">Solid</option><option value="dotted">Dotted</option>
            </select>
          </div>
        </Section>
      );
    case 'collating':
      return (
        <Section label="// COLLATING" help="Stepped spine ticks per signature.">
          <div className="pe-cards2">
            <SelCard on={s.edge === 'left'} off={s.edge !== 'left'} cap="LEFT SPINE" onClick={() => up({ edge: 'left' })}><Ic name="collating" size={22} /></SelCard>
            <SelCard on={s.edge === 'right'} off={s.edge !== 'right'} cap="RIGHT SPINE" onClick={() => up({ edge: 'right' })}><Ic name="collating" size={22} /></SelCard>
          </div>
          <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}><span className="pe-label pe-w96">Pages / sig</span><NumRaw value={s.pagesPerSig} onValue={(v) => up({ pagesPerSig: Math.max(2, Math.round(v)) })} w={80} /></div>
        </Section>
      );
    case 'omr':
      return (
        <Section label="// OMR" help="Optical marks for inserters / folders.">
          <div className="pe-row"><span className="pe-label pe-w96">Edge</span>
            <select className="pe-select" value={s.edge} onChange={(e) => up({ edge: e.target.value })}>
              {['left', 'right', 'top', 'bottom'].map((k) => <option key={k}>{k}</option>)}
            </select>
          </div>
          <div className="pe-row"><span className="pe-label pe-w96">Encoding</span>
            <select className="pe-select" value={s.encoding} onChange={(e) => up({ encoding: e.target.value })}>
              <option value="binary">Binary</option><option value="barheight">Bar height</option>
            </select>
          </div>
          <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Program</span><NumRaw value={s.program} onValue={(v) => up({ program: Math.max(0, Math.round(v)) })} w={70} /><span className="pe-label-sm">of</span><NumRaw value={s.bitCount} onValue={(v) => up({ bitCount: Math.max(4, Math.round(v)) })} w={70} /><span className="pe-label-sm">bits</span></div>
        </Section>
      );
    case 'gathering':
      return (
        <Section label="// GATHERING" help="Staircase marks on the gripper edge.">
          <div className="pe-cards2">
            <SelCard on={s.edge === 'bottom'} off={s.edge !== 'bottom'} cap="BOTTOM (GRIPPER)" onClick={() => up({ edge: 'bottom' })}><Ic name="gathering" size={22} /></SelCard>
            <SelCard on={s.edge === 'top'} off={s.edge !== 'top'} cap="TOP" onClick={() => up({ edge: 'top' })}><Ic name="gathering" size={22} /></SelCard>
          </div>
        </Section>
      );
    case 'laymarks':
      return (
        <Section label="// LAY MARKS" help="Front-lay + side-lay marks for hand-fed presses.">
          <div className="pe-row"><span className="pe-label pe-w96">Type</span>
            <select className="pe-select" value={s.markType} onChange={(e) => up({ markType: e.target.value })}>
              <option value="arrow">Arrow</option><option value="line">Line</option><option value="cross">Cross</option>
            </select>
          </div>
          <div className="pe-row"><span className="pe-label pe-w96">Edges</span>
            <select className="pe-select" value={s.edges} onChange={(e) => up({ edges: e.target.value })}>
              <option value="both">Gripper + side guide</option><option value="gripper">Gripper only</option><option value="sideguide">Side guide only</option>
            </select>
          </div>
          <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Side guide</span>
            <select className="pe-select" value={s.sideGuideSide} onChange={(e) => up({ sideGuideSide: e.target.value })}>
              <option value="left">Left</option><option value="right">Right</option>
            </select>
          </div>
        </Section>
      );
    case 'watermark':
      return (
        <>
          <Section label="// PRESETS" help="Common proof stamps.">
            <div className="pe-chipwrap">
              {['DRAFT', 'CONFIDENTIAL', 'PROOF', 'COPY', 'SAMPLE', 'DO NOT COPY'].map((t) => (
                <button key={t} className={`pe-chipbtn ${s.text === t ? 'pe-chip-on' : ''}`} onClick={() => up({ text: t })}>{t}</button>
              ))}
            </div>
          </Section>
          <Section label="// TEXT" help="The stamped text.">
            <input className="pe-input" value={s.text} onChange={(e) => up({ text: e.target.value })} />
          </Section>
          <Section label="// APPEARANCE" help="Size, opacity and angle.">
            <div className="pe-row"><span className="pe-label pe-w96">Font Size</span><NumRaw value={s.fontSizePt} onValue={(v) => up({ fontSizePt: v })} w={70} /><span className="pe-label-sm">pt</span></div>
            <div className="pe-row"><span className="pe-label pe-w96">Opacity</span><NumRaw value={Math.round(s.opacity * 100)} onValue={(v) => up({ opacity: Math.min(100, Math.max(1, v)) / 100 })} w={70} /><span className="pe-label-sm">%</span></div>
            <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Angle</span><NumRaw value={s.angleDeg} onValue={(v) => up({ angleDeg: v })} w={70} /><span className="pe-label-sm">degrees</span></div>
          </Section>
          <Section label="// PREVIEW" help="How the stamp will sit on the page.">
            <div className="pe-wm-preview"><span style={{ transform: `rotate(-${s.angleDeg}deg)`, opacity: Math.max(0.15, s.opacity * 2) }}>{s.text || 'DRAFT'}</span></div>
          </Section>
        </>
      );
    case 'pagenumbers':
      return (
        <Section label="// PAGE NUMBERS" help="Folio / Bates stamping.">
          <select className="pe-select" value={s.position} onChange={(e) => up({ position: e.target.value })}>
            {['bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left'].map((k) => <option key={k}>{k}</option>)}
          </select>
          <div className="pe-grid2" style={{ marginTop: 10 }}>
            <div className="pe-field-col"><span className="pe-label-sm">Prefix</span><input className="pe-input" value={s.prefix} onChange={(e) => up({ prefix: e.target.value })} /></div>
            <div className="pe-field-col"><span className="pe-label-sm">Suffix</span><input className="pe-input" value={s.suffix} onChange={(e) => up({ suffix: e.target.value })} /></div>
          </div>
          <div className="pe-row" style={{ marginTop: 10, marginBottom: 0 }}><span className="pe-label pe-w96">Start at</span><NumRaw value={s.startAt} onValue={(v) => up({ startAt: Math.round(v) })} w={70} /><NumRaw value={s.fontSizePt} onValue={(v) => up({ fontSizePt: v })} w={70} /><span className="pe-label-sm">pt</span></div>
        </Section>
      );
    case 'gangsheet':
      return (
        <>
          <Section label="// SHEET" help="Nest target media.">
            <div className="pe-grid2">
              <div className="pe-field-col"><span className="pe-label-sm">Width</span><NumIn valueIn={s.sheetWIn} unit={unit} onIn={(v) => up({ sheetWIn: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Height</span><NumIn valueIn={s.sheetHIn} unit={unit} onIn={(v) => up({ sheetHIn: v })} /></div>
            </div>
            <div className="pe-row" style={{ marginTop: 10 }}><span className="pe-label pe-w96">Margin</span><NumIn valueIn={s.marginIn} unit={unit} onIn={(v) => up({ marginIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
            <div className="pe-row"><span className="pe-label pe-w96">Spacing</span><NumIn valueIn={s.paddingIn} unit={unit} onIn={(v) => up({ paddingIn: v })} /></div>
            <Check icon="rotate" label="Allow 90° rotation" checked={!!s.allowRotate} onChange={(v) => up({ allowRotate: v })} />
            <Check icon="split" label="Roll media (variable length)" checked={!!s.roll} onChange={(v) => up({ roll: v })} />
            <Check icon="gangsheet" label="True-shape nesting" checked={!!s.trueShape} onChange={(v) => up({ trueShape: v })} />
            <Check icon="duplicate" label="Fill sheet with copies" checked={!!s.fillSheet} onChange={(v) => up({ fillSheet: v })} />
          </Section>
        </>
      );
    case 'stickers':
      return (
        <>
          <Section label="// MEDIA FORMAT" help="Stacked sheets or continuous roll.">
            <div className="pe-cards2">
              <SelCard on={!s.roll} off={!!s.roll} cap="STACKED SHEETS" onClick={() => up({ roll: false })}><Ic name="stickers" size={20} /></SelCard>
              <SelCard on={!!s.roll} off={!s.roll} cap="ROLL OF STICKERS" onClick={() => up({ roll: true })}><Ic name="split" size={20} /></SelCard>
            </div>
          </Section>
          <PaperSize {...{ s, up, unit, onUnit }} />
          <Section label="// REPEAT" help="Fill each sheet, or produce an exact copy count.">
            <Radio label="Fill sheet" on={!!s.fillSheet} onSelect={() => up({ fillSheet: true })} />
            <div className="pe-row">
              <Radio label="Copies" on={!s.fillSheet} onSelect={() => up({ fillSheet: false })} />
              <NumRaw value={s.copies} onValue={(v) => up({ copies: Math.max(1, Math.round(v)), fillSheet: false })} w={70} min={1} />
            </div>
          </Section>
          <Section label="// WHITESPACE" help="Padding between stickers and margins around the block.">
            <div className="pe-row"><span className="pe-label pe-w96">Padding</span><NumIn valueIn={s.paddingIn} unit={unit} onIn={(v) => up({ paddingIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
            <div className="pe-row"><span className="pe-label pe-w96">Margin</span><NumIn valueIn={s.marginTopIn} unit={unit} onIn={(v) => up({ marginTopIn: v, marginLeftIn: v, marginRightIn: v, marginBottomIn: v })} /></div>
          </Section>
          <Section label="// NESTING" help="Allow 90° rotation for tighter packing.">
            <Check icon="rotate" label="Allow rotations (0°, 90°)" checked={!!s.allowRotate} onChange={(v) => up({ allowRotate: v })} />
          </Section>
        </>
      );
    case 'insertpages':
      return (
        <>
          <Section label="// SOURCE FILE" help="The PDF whose pages get inserted.">
            <button className="pe-chipbtn" onClick={() => pickPdf((bytes, name) => up({ file: bytes, fileName: name }))}>
              <Ic name="upload" size={14} /> {s.fileName || 'Choose file'}
            </button>
          </Section>
          <Section label="// POSITION" help="Where the inserted pages land.">
            <div className="pe-row"><span className="pe-label pe-w96">Insert before page</span><NumRaw value={s.position} onValue={(v) => up({ position: Math.max(1, Math.round(v)), mode: 'at' })} w={70} min={1} /></div>
            <Check label={<span>and after every <b>{s.everyN}</b> pages</span>} checked={s.mode === 'everyN'} onChange={(v) => up({ mode: v ? 'everyN' : 'at' })} />
            {s.mode === 'everyN' && <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Every</span><NumRaw value={s.everyN} onValue={(v) => up({ everyN: Math.max(1, Math.round(v)) })} w={70} min={1} /><span className="pe-label-sm">pages</span></div>}
          </Section>
        </>
      );
    case 'calendar':
      return (
        <>
          <Section label="// PAGE LAYOUT" help="Wall calendars flip the back page so the hung spread reads upright.">
            <Radio label="Full Sheet" on={!s.halfSheet} onSelect={() => up({ halfSheet: false })} />
            <Radio label="Half Sheet" on={!!s.halfSheet} onSelect={() => up({ halfSheet: true })} />
            <Check icon="rotate" label="Rotate back page 180°" sub="Wall-calendar back flip" checked={!!s.rotateBack} onChange={(v) => up({ rotateBack: v })} />
          </Section>
          <MarksSection {...{ s, up, unit, onUnit }} />
        </>
      );
    case 'mix':
      return (
        <>
          <Section label="// SECOND DOCUMENT" help="Interleaved after each page of the working document.">
            <button className="pe-chipbtn" onClick={() => pickPdf((bytes, name) => up({ second: bytes, secondName: name }))}>
              <Ic name="upload" size={14} /> {s.secondName || 'Choose PDF'}
            </button>
            <div style={{ marginTop: 10 }}>
              <Check icon="reverse" label="Reverse second document" sub="For scanned backs collected in reverse order" checked={!!s.reverseB} onChange={(v) => up({ reverseB: v })} />
            </div>
          </Section>
          <div className="pe-note" style={{ marginBottom: 12 }}>
            Output order: Doc A page 1, Doc B page 1, Doc A page 2, Doc B page 2… Perfect for merging fronts and backs scanned separately.
          </div>
        </>
      );
    case 'nudge':
      return (
        <>
          <Section label="// PAGES" help="Which pages shift.">
            <input className="pe-input" value={s.pages} onChange={(e) => up({ pages: e.target.value })} />
          </Section>
          <Section label="// ROTATE" help="Tiny rotation correction.">
            <div className="pe-row">
              <button className="pe-chipbtn" onClick={() => up({ rotateDeg: s.rotateDeg - s.rotStepDeg })}>↺</button>
              <button className="pe-chipbtn" onClick={() => up({ rotateDeg: s.rotateDeg + s.rotStepDeg })}>↻</button>
              <span className="pe-label-sm" style={{ marginLeft: 'auto' }}>Current: {s.rotateDeg.toFixed(1)}°</span>
            </div>
            <div className="pe-row" style={{ marginBottom: 0 }}><NumRaw value={s.rotStepDeg} onValue={(v) => up({ rotStepDeg: v })} w={70} /><span className="pe-label-sm">degrees per step</span></div>
          </Section>
          <Section label="// MOVE" help="Cumulative content offset.">
            <div className="pe-nudge-pad">
              <button className="pe-chipbtn" style={{ gridArea: 'up' }} onClick={() => up({ dyIn: s.dyIn + s.stepIn })}>▲</button>
              <button className="pe-chipbtn" style={{ gridArea: 'left' }} onClick={() => up({ dxIn: s.dxIn - s.stepIn })}>◀</button>
              <button className="pe-chipbtn" style={{ gridArea: 'right' }} onClick={() => up({ dxIn: s.dxIn + s.stepIn })}>▶</button>
              <button className="pe-chipbtn" style={{ gridArea: 'down' }} onClick={() => up({ dyIn: s.dyIn - s.stepIn })}>▼</button>
            </div>
            <div className="pe-label-sm" style={{ margin: '8px 0' }}>Cumulative offset: X {fmtIn(s.dxIn, unit)} · Y {fmtIn(s.dyIn, unit)} {unit}</div>
            <div className="pe-row"><span className="pe-label pe-w96">Step</span><NumIn valueIn={s.stepIn} unit={unit} onIn={(v) => up({ stepIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
            <button className="pe-chipbtn" onClick={() => up({ dxIn: 0, dyIn: 0, rotateDeg: 0 })}><Ic name="undo" size={13} /> RESET</button>
          </Section>
        </>
      );
    case 'backdrop':
      return (
        <>
          <Section label="// BACKDROP FILE" help="Drawn behind your existing page content.">
            <button className="pe-chipbtn" onClick={() => pickPdf((bytes, name) => up({ file: bytes, fileName: name }))}>
              <Ic name="upload" size={14} /> {s.fileName || 'Choose File'}
            </button>
          </Section>
          <Section label="// SETTINGS" help="Placement of the backdrop underneath each page.">
            <Check icon="duplicate" label="Repeat across all pages" checked={s.repeat !== false} onChange={(v) => up({ repeat: v })} />
            <div className="pe-grid2">
              <div className="pe-field-col"><span className="pe-label-sm">Offset X (pt)</span><NumRaw value={s.offsetXPt} onValue={(v) => up({ offsetXPt: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Offset Y (pt)</span><NumRaw value={s.offsetYPt} onValue={(v) => up({ offsetYPt: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Scale (%)</span><NumRaw value={s.scalePct} onValue={(v) => up({ scalePct: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Opacity (%)</span><NumRaw value={s.opacity} onValue={(v) => up({ opacity: Math.min(100, Math.max(0, v)) })} /></div>
            </div>
          </Section>
        </>
      );
    case 'coloreffects':
      return (
        <>
          <Section label="// COLOR ADJUSTMENTS" help="Rasterizes pages and applies the filter stack.">
            {([['brightness', 'Brightness', 0, 200], ['contrast', 'Contrast', 0, 200], ['saturation', 'Saturation', 0, 200]] as const).map(([k, label, min, max]) => (
              <Slider key={k} label={label} value={s[k]} min={min} max={max} suffix="" onChange={(v) => up({ [k]: v })} />
            ))}
          </Section>
          <Section label="// EFFECTS" help="Grayscale, sepia, invert and hue rotation.">
            {([['grayscale', 'Grayscale', 0, 100, '%'], ['warmTone', 'Warm Tone', 0, 100, '%'], ['invert', 'Invert', 0, 100, '%'], ['hueRotate', 'Hue Rotate', 0, 360, '°']] as const).map(([k, label, min, max, suf]) => (
              <Slider key={k} label={label} value={s[k]} min={min} max={max} suffix={suf} onChange={(v) => up({ [k]: v })} />
            ))}
          </Section>
          <Section label="// OUTPUT QUALITY" help="Pages become images at this resolution.">
            <select className="pe-select" value={s.dpi} onChange={(e) => up({ dpi: +e.target.value })}>
              <option value={150}>150 DPI</option><option value={300}>300 DPI</option><option value={600}>600 DPI</option>
            </select>
          </Section>
          <button className="pe-chipbtn" style={{ width: '100%', justifyContent: 'center', marginBottom: 12 }}
            onClick={() => up({ brightness: 100, contrast: 100, saturation: 100, grayscale: 0, warmTone: 0, invert: 0, hueRotate: 0 })}>RESET ALL</button>
        </>
      );
    case 'colormanage':
      return (
        <>
          <Section label="// ICC PROFILE" help="Upload the destination profile (.icc/.icm). With a profile loaded, pixels go through a true LittleCMS proofing transform and the profile is embedded as the PDF OutputIntent.">
            <button className="pe-chipbtn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => {
              const inp = document.createElement('input');
              inp.type = 'file'; inp.accept = '.icc,.icm';
              inp.onchange = async () => {
                const f = inp.files?.[0]; if (!f) return;
                const bytes = new Uint8Array(await f.arrayBuffer());
                const { iccProfileInfo } = await import('./wasm-engines');
                const info = await iccProfileInfo(bytes);
                up({ icc: bytes, iccName: info?.name || f.name, destProfile: info?.name || f.name });
              };
              inp.click();
            }}><Ic name="upload" size={14} /> {s.iccName ? `✓ ${s.iccName}` : 'UPLOAD ICC PROFILE'}</button>
            {s.icc && <button className="pe-chipbtn" style={{ marginTop: 8 }} onClick={() => up({ icc: null, iccName: '', destProfile: '' })}><Ic name="trash" size={12} /> Remove profile</button>}
            <div className="pe-note">Accepts .icc and .icm. CMYK profiles cannot be bundled due to licensing — upload your own (e.g. FOGRA39, GRACoL 2006, SWOP).</div>
          </Section>
          <Section label="// COLOR TRANSFORM" help={s.icc ? 'True ICC transform via LittleCMS (WASM), rendered per pixel with your chosen intent.' : 'No profile uploaded — falls back to a built-in CMYK gamut approximation.'}>
            <span className="pe-label-sm">Source Profile</span>
            <select className="pe-select" style={{ margin: '5px 0 10px' }} value={s.sourceProfile} onChange={(e) => up({ sourceProfile: e.target.value })}>
              <option>sRGB (built-in)</option><option>Display P3 (approx.)</option>
            </select>
            <span className="pe-label-sm">Destination Profile</span>
            {s.icc ? (
              <input className="pe-input" style={{ margin: '5px 0 10px' }} disabled value={`${s.iccName} (LittleCMS)`} />
            ) : (
              <select className="pe-select" style={{ margin: '5px 0 10px' }} value={s.destProfile} onChange={(e) => up({ destProfile: e.target.value })}>
                <option value="">Select destination…</option><option>FOGRA39 (approx.)</option><option>GRACoL 2006 (approx.)</option><option>SWOP (approx.)</option>
              </select>
            )}
            <span className="pe-label-sm">Rendering Intent</span>
            <select className="pe-select" style={{ margin: '5px 0 10px' }} value={s.intent} onChange={(e) => up({ intent: e.target.value })}>
              <option value="relative">Relative Colorimetric</option><option value="perceptual">Perceptual</option>
              <option value="saturation">Saturation</option><option value="absolute">Absolute Colorimetric</option>
            </select>
            <Check icon="colormanageIc" label="Convert colors (not just tag)" sub="Rewrite pixels toward the CMYK gamut instead of only tagging" checked={!!s.convert} onChange={(v) => up({ convert: v })} />
            <Check icon="droplet" label="Black-point compensation" checked={s.blackPointComp !== false} onChange={(v) => up({ blackPointComp: v })} />
            <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Rasterize DPI</span>
              <select className="pe-select" style={{ width: 110, flex: '0 0 110px' }} value={s.dpi} onChange={(e) => up({ dpi: +e.target.value })}>
                <option value={150}>150</option><option value={300}>300</option><option value={600}>600</option>
              </select>
            </div>
          </Section>
          <Section label="// GAMUT WARNING" help="Paints out-of-gamut pixels bright green in the output.">
            <Check icon="eye" label="Show out-of-gamut colors" checked={!!s.gamutWarning} onChange={(v) => up({ gamutWarning: v })} />
          </Section>
          <div className="pe-note" style={{ marginBottom: 12 }}>
            ⓘ {s.icc
              ? 'Color conversion rasterizes each page, transforms pixels through your ICC profile with LittleCMS, re-embeds them and tags the output with the profile as its OutputIntent.'
              : 'Without an uploaded ICC profile this step approximates the CMYK gamut in-browser. Upload a profile above for a true LittleCMS transform.'}
          </div>
        </>
      );
    case 'pdfx':
      return (
        <>
          <Section label="// PDF/X STANDARD" help="Tags the file as PDF/X so color-managed RIPs recognize it. X-4 is the modern default (allows transparency and layers); X-1a is the older CMYK-flattened standard.">
            <div className="pe-cards2">
              <SelCard on={s.standard !== 'x-1a'} cap="PDF/X-4" onClick={() => up({ standard: 'x-4' })}><Ic name="pdfxIc" size={22} /></SelCard>
              <SelCard on={s.standard === 'x-1a'} off={s.standard !== 'x-1a'} cap="PDF/X-1a" onClick={() => up({ standard: 'x-1a' })}><Ic name="pdfxIc" size={22} /></SelCard>
            </div>
            <div className="pe-note" style={{ marginTop: 8 }}>
              Adds an output intent, sets TrimBox/BleedBox, writes PDF/X identification metadata and a document ID.
            </div>
          </Section>
          <Section label="// COLOR" help="Whether to convert page color to CMYK now, or leave it for your RIP.">
            <Check icon="colormanageIc" label="Convert colors to CMYK"
              sub="Leave OFF if your RIP or Fiery does color conversion (recommended). Converting rasterizes pages."
              checked={!!s.convertCmyk} onChange={(v) => up({ convertCmyk: v })} />
            {s.standard === 'x-1a' && !s.convertCmyk && (
              <div className="pe-note" style={{ color: '#f59e0b' }}>
                PDF/X-1a requires CMYK. If your artwork is RGB, either enable conversion here or supply CMYK artwork — otherwise the file won&apos;t be strictly X-1a conformant. Preflight will flag any RGB.
              </div>
            )}
            {s.convertCmyk && (
              <div className="pe-row" style={{ marginTop: 8, marginBottom: 0 }}><span className="pe-label pe-w96">Rasterize DPI</span>
                <select className="pe-select" style={{ width: 110, flex: '0 0 110px' }} value={s.dpi} onChange={(e) => up({ dpi: +e.target.value })}>
                  <option value={150}>150</option><option value={300}>300</option><option value={600}>600</option>
                </select>
              </div>
            )}
          </Section>
          <Section label="// OUTPUT INTENT (ICC)" help="The CMYK profile embedded as the PDF/X output intent. A generic profile is built in; upload your press's profile for accurate color.">
            <div className="pe-cards2" style={{ marginBottom: 8 }}>
              <SelCard on={s.iccSource !== 'upload'} cap="GENERIC CMYK" onClick={() => up({ iccSource: 'bundled' })}><Ic name="droplet" size={20} /></SelCard>
              <SelCard on={s.iccSource === 'upload'} off={s.iccSource !== 'upload'} cap={s.iccName ? `✓ ${s.iccName}`.slice(0, 16) : 'UPLOAD ICC'} onClick={() => {
                const inp = document.createElement('input');
                inp.type = 'file'; inp.accept = '.icc,.icm';
                inp.onchange = async () => {
                  const f = inp.files?.[0]; if (!f) return;
                  const bytes = new Uint8Array(await f.arrayBuffer());
                  const { iccProfileInfo } = await import('./wasm-engines');
                  const info = await iccProfileInfo(bytes);
                  up({ icc: bytes, iccName: info?.name || f.name, iccSource: 'upload' });
                };
                inp.click();
              }}><Ic name="upload" size={20} /></SelCard>
            </div>
            <div className="pe-note">
              The bundled profile is a generic CMYK approximation (fine as a default). For color-accurate work, upload the ICC profile your printer provides.
            </div>
          </Section>
          <div className="pe-note" style={{ marginBottom: 12 }}>
            ⓘ Not sending to a color-managed RIP? You may not need PDF/X at all — a plain export works too. This step is entirely optional.
          </div>
        </>
      );
    case 'fierybooklet':
      return (
        <>
          <Section label="// BINDING" help="Which edge is the spine on each page. Odd pages are right-hand (spine left); even pages are left-hand (spine right). RTL flips it.">
            <Check icon="booklet" label="Right-to-left binding" sub="Manga / RTL: flips which edge is the spine" checked={!!s.rtl} onChange={(v) => up({ rtl: v })} />
            <Check icon="file" label="Page 1 is a right-hand page" sub="On (default) treats page 1 as a recto (spine on its left)" checked={s.coverIsPage1 !== false} onChange={(v) => up({ coverIsPage1: v })} />
            <Check icon="scissors" label="Write TrimBox on each page" sub="Marks the finished size so the Fiery knows trim vs. bleed" checked={s.setTrimBox !== false} onChange={(v) => up({ setTrimBox: v })} />
          </Section>
          <div className="pe-note" style={{ marginBottom: 12 }}>
            ⓘ Trims a fixed <b>1/8&quot; (0.125&quot;)</b> bleed off the spine edge of every page — the Fiery standard. Exports single pages in reader order (not imposed spreads); each page keeps full bleed on its other three edges, so the Fiery / DFE booklet maker folds a clean booklet.
          </div>
        </>
      );
    case 'fieryserial': {
      const total = Math.max(1, Math.round(s.total || 1));
      const start = Math.min(total, Math.max(1, Math.round(s.start || 1)));
      const end = Math.min(total, Math.max(start, Math.round(s.end || total)));
      const count = end - start + 1;
      const preview = (s.template || '{n}/{total}').replace(/\{n\}/g, String(start)).replace(/\{total\}/g, String(total));
      return (
        <>
          <Section label="// BINDING" help="Same spine-bleed trim as Fiery Booklet. Odd pages are right-hand (spine left); even pages are left-hand (spine right). RTL flips it.">
            <Check icon="booklet" label="Right-to-left binding" sub="Manga / RTL: flips which edge is the spine" checked={!!s.rtl} onChange={(v) => up({ rtl: v })} />
            <Check icon="file" label="Page 1 is a right-hand page" sub="On (default) treats page 1 as a recto (spine on its left)" checked={s.coverIsPage1 !== false} onChange={(v) => up({ coverIsPage1: v })} />
            <Check icon="scissors" label="Write TrimBox on each page" sub="Marks the finished size so the Fiery knows trim vs. bleed" checked={s.setTrimBox !== false} onChange={(v) => up({ setTrimBox: v })} />
          </Section>
          <Section label="// EDITION NUMBER" help="Stamps a running serial number on page 1 only. Export produces one file per number (e.g. 1/200 … 200/200).">
            <div className="pe-grid2">
              <div className="pe-field-col"><span className="pe-label-sm">Edition size (total)</span><NumRaw value={s.total} onValue={(v) => up({ total: Math.max(1, Math.round(v)) })} min={1} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Format</span><input className="pe-input pe-mono" value={s.template ?? '{n}/{total}'} onChange={(e) => up({ template: e.target.value })} /></div>
            </div>
            <div className="pe-grid2" style={{ marginTop: 8 }}>
              <div className="pe-field-col"><span className="pe-label-sm">From #</span><NumRaw value={s.start} onValue={(v) => up({ start: Math.max(1, Math.round(v)) })} min={1} max={total} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">To # (0 = all)</span><NumRaw value={s.end} onValue={(v) => up({ end: Math.max(0, Math.round(v)) })} min={0} max={total} /></div>
            </div>
            <div className="pe-note" style={{ marginTop: 8 }}>
              Stamps <b>{preview}</b> in the bottom-right of page 1. Exports <b>{count}</b> numbered file{count === 1 ? '' : 's'} ({start}/{total} … {end}/{total}), one at a time.
            </div>
          </Section>
          <Section label="// PLACEMENT" help="Where the number sits on page 1, measured from the bottom-right corner of the trimmed page.">
            <div className="pe-grid2">
              <div className="pe-field-col"><span className="pe-label-sm">From right</span><NumIn valueIn={s.insetRightIn ?? 0.75} unit={unit} onIn={(v) => up({ insetRightIn: Math.max(0, v) })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">From bottom</span><NumIn valueIn={s.insetBottomIn ?? 0.75} unit={unit} onIn={(v) => up({ insetBottomIn: Math.max(0, v) })} /></div>
            </div>
            <div className="pe-row" style={{ marginTop: 8, gap: 8, alignItems: 'center' }}>
              <span className="pe-label-sm" style={{ width: 70 }}>Font size</span><NumRaw value={s.fontSizePt ?? 12} onValue={(v) => up({ fontSizePt: Math.max(4, v) })} min={4} /><span className="pe-label-sm">pt</span>
              <span style={{ flex: 1 }} />
              <Check icon="file" label="Bold" checked={s.bold !== false} onChange={(v) => up({ bold: v })} />
            </div>
          </Section>
          <div className="pe-note" style={{ marginBottom: 12 }}>
            ⓘ Same spine-bleed trim as Fiery Booklet (single pages, color preserved). The only addition is the serial number on <b>page 1 only</b>. Download emits one PDF per copy so a limited run of {total} becomes {total} numbered books.
          </div>
        </>
      );
    }
    case 'barcode':
      return (
        <>
          <Section label="// DATA" help="Static text or URL encoded into the symbol.">
            <input className="pe-input pe-mono" value={s.text} onChange={(e) => up({ text: e.target.value })} />
          </Section>
          <Section label="// SYMBOLOGY" help="QR fits URLs/text; Code 128 and EAN-13 are linear retail codes.">
            <select className="pe-select" value={s.symbology} onChange={(e) => up({ symbology: e.target.value })}>
              <option value="qr">QR Code</option><option value="code128">Code 128</option>
              <option value="datamatrix">DataMatrix</option><option value="ean13">EAN-13</option>
            </select>
            <div className="pe-grid2" style={{ marginTop: 10 }}>
              <div className="pe-field-col"><span className="pe-label-sm">Module size (pt)</span><NumRaw value={s.scale} onValue={(v) => up({ scale: Math.max(1, v) })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Quiet zone</span><NumRaw value={s.quietZone} onValue={(v) => up({ quietZone: Math.max(0, v) })} /></div>
            </div>
          </Section>
          <Section label="// POSITION" help="Anchor + offsets, like the reference 9-point grid.">
            <div className="pe-anchor-grid">
              {(['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'] as const).map((p2) => (
                <button key={p2} className={`pe-anchor ${s.position === p2 ? 'pe-on' : ''}`} onClick={() => up({ position: p2 })} />
              ))}
            </div>
            <div className="pe-grid2" style={{ marginTop: 10 }}>
              <div className="pe-field-col"><span className="pe-label-sm">X Offset (pt)</span><NumRaw value={s.xOffsetPt} onValue={(v) => up({ xOffsetPt: v })} /></div>
              <div className="pe-field-col"><span className="pe-label-sm">Y Offset (pt)</span><NumRaw value={s.yOffsetPt} onValue={(v) => up({ yOffsetPt: v })} /></div>
            </div>
            <span className="pe-label-sm" style={{ display: 'block', margin: '10px 0 5px' }}>Rotation</span>
            <div className="pe-chipwrap">
              {[0, 90, 180, 270].map((r) => <button key={r} className={`pe-chipbtn ${s.rotationDeg === r ? 'pe-chip-on' : ''}`} onClick={() => up({ rotationDeg: r })}>{r}°</button>)}
            </div>
          </Section>
          <Section label="// APPEARANCE" help="Background + human-readable text.">
            <Check icon="fillbg" label="Transparent background" checked={!!s.transparent} onChange={(v) => up({ transparent: v })} />
            <Check icon="barcodeIc" label="Human-readable text under linear codes" checked={!!s.showText} onChange={(v) => up({ showText: v })} />
            <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Pages</span><input className="pe-input" value={s.pages} onChange={(e) => up({ pages: e.target.value })} /></div>
          </Section>
        </>
      );
    case 'dimensions':
      return (
        <Section label="// DIMENSIONS" help="Labels the exact page sizes with arrows in the margins.">
          <div className="pe-note">Adds width/height dimension callouts (inches + points) to every page — handy on proofs so nobody guesses the trim.</div>
        </Section>
      );
    case 'whitevarnish':
      return (
        <>
          <Section label="// LAYER TYPE" help="White prints under the artwork as a base; varnish coats on top.">
            <div className="pe-cards2">
              <SelCard on={s.layerType === 'white'} off={s.layerType !== 'white'} cap="WHITE" onClick={() => up({ layerType: 'white', spotName: 'White' })}><Ic name="watermark" size={20} /></SelCard>
              <SelCard on={s.layerType === 'varnish'} off={s.layerType !== 'varnish'} cap="VARNISH" onClick={() => up({ layerType: 'varnish', spotName: 'Varnish' })}><Ic name="layers" size={20} /></SelCard>
            </div>
          </Section>
          <Section label="// APPEARANCE" help="Separation name sent to the RIP + coverage.">
            <span className="pe-label-sm">Separation Name</span>
            <input className="pe-input" style={{ margin: '5px 0 10px' }} value={s.spotName} onChange={(e) => up({ spotName: e.target.value })} />
            <Slider label="Coverage" value={Math.round(s.tint * 100)} min={0} max={100} suffix="%" onChange={(v) => up({ tint: v / 100 })} />
          </Section>
          <Section label="// TARGET BOX" help="The area the layer floods.">
            <div className="pe-chipwrap">
              {(['trim', 'bleed', 'flood'] as const).map((c) => (
                <button key={c} className={`pe-chipbtn ${s.coverage === c ? 'pe-chip-on' : ''}`} onClick={() => up({ coverage: c })}>{c === 'flood' ? 'Media' : c[0]!.toUpperCase() + c.slice(1)}</button>
              ))}
            </div>
          </Section>
        </>
      );
    case 'braille':
      return (
        <>
          <Section label="// BRAILLE TEXT" help="Grade-1 (uncontracted) transcription — proof against a certified source before embossing.">
            <input className="pe-input" placeholder="Type text to transcribe..." value={s.text} onChange={(e) => up({ text: e.target.value })} />
          </Section>
          <Section label="// POSITION" help="Corner anchor for the first cell.">
            <div className="pe-chipwrap">
              {([['bl', 'bottom-left'], ['tl', 'top-left']] as const).map(([v, label]) => (
                <button key={v} className={`pe-chipbtn ${s.position === v ? 'pe-chip-on' : ''}`} onClick={() => up({ position: v })}>{label}</button>
              ))}
            </div>
          </Section>
          <Section label="// APPEARANCE" help="Dot diameter (1.5 mm standard).">
            <div className="pe-row" style={{ marginBottom: 0 }}><span className="pe-label pe-w96">Dot size</span><NumRaw value={s.dotDiaPt} onValue={(v) => up({ dotDiaPt: Math.max(1, v) })} w={70} /><span className="pe-label-sm">pt</span></div>
          </Section>
        </>
      );
    case 'preflight':
      return null; // handled in StepPanelBody (needs sourceBytes/pageSizes)
    default:
      return null;
  }
}

function pickPdf(onLoaded: (bytes: Uint8Array, name: string) => void) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/pdf';
  inp.onchange = async () => { const f = inp.files?.[0]; if (f) onLoaded(new Uint8Array(await f.arrayBuffer()), f.name); };
  inp.click();
}
function Slider({ label, value, min, max, suffix, onChange }: { label: string; value: number; min: number; max: number; suffix: string; onChange: (v: number) => void }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="pe-row" style={{ marginBottom: 4 }}>
        <span className="pe-label-sm" style={{ flex: 1 }}>{label}</span>
        <span className="pe-label-sm pe-mono">{value}{suffix}</span>
      </div>
      <input type="range" className="pe-slider" min={min} max={max} value={value} onChange={(e) => onChange(+e.target.value)} />
    </div>
  );
}

// Live preflight report — runs standard prepress checks on the loaded PDF.
function PreflightPanel({ sourceBytes, pageSizes = [], pageCount = 0, onApplyFix }: PanelProps) {
  const [findings, setFindings] = useState<import('@/lib/imposition-toolkit/preflight').PreflightFinding[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);
  // Fix definitions, loaded lazily so the (pdf-lib) code isn't pulled unless used.
  const [fixes, setFixes] = useState<typeof import('@/lib/imposition-toolkit/preflight-fixes') | null>(null);
  useEffect(() => {
    if (onApplyFix && !fixes) import('@/lib/imposition-toolkit/preflight-fixes').then(setFixes).catch(() => {});
  }, [onApplyFix, fixes]);
  useEffect(() => {
    if (!sourceBytes) { setFindings(null); return; }
    let cancelled = false; setLoading(true);
    import('@/lib/imposition-toolkit/preflight')
      .then(({ runPreflight }) => runPreflight(sourceBytes.slice(), pageSizes, pageCount))
      .then((f) => { if (!cancelled) { setFindings(f); setLoading(false); } })
      .catch(() => { if (!cancelled) { setFindings([]); setLoading(false); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount]);

  const errors = findings?.filter((f) => f.level === 'error').length ?? 0;
  const warns = findings?.filter((f) => f.level === 'warning').length ?? 0;
  const dot = (lvl: string) => lvl === 'error' ? '#ef4444' : lvl === 'warning' ? '#f59e0b' : '#22c55e';
  const label = (lvl: string) => lvl === 'error' ? 'ERROR' : lvl === 'warning' ? 'WARN' : 'PASS';

  async function applyFix(fixId: string, run: (b: Uint8Array) => Promise<Uint8Array>, name: string) {
    if (!sourceBytes || !onApplyFix) return;
    setFixing(fixId);
    try { await onApplyFix(await run(sourceBytes.slice()), name); }
    catch { /* surfaced by the editor's error state */ }
    finally { setFixing(null); }
  }

  return (
    <Section label="// PREFLIGHT" help="Standard prepress checks. Fixes are opt-in — the file is only changed when you click a Fix button.">
      {!sourceBytes && <div className="pe-note">Add a PDF to run preflight.</div>}
      {sourceBytes && loading && <div className="pe-note">Running preflight checks…</div>}
      {findings && !loading && (
        <>
          <div className="pe-row" style={{ gap: 8, marginBottom: 10 }}>
            <span className="pe-label-sm pe-mono" style={{ color: errors ? '#ef4444' : '#22c55e' }}>{errors} errors</span>
            <span className="pe-label-sm pe-mono" style={{ color: warns ? '#f59e0b' : 'var(--muted)' }}>{warns} warnings</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {findings.map((f, i) => {
              const fix = onApplyFix ? fixes?.fixFor(f.title) : undefined;
              return (
                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <span style={{ marginTop: 5, width: 8, height: 8, borderRadius: 4, background: dot(f.level), flex: '0 0 auto' }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="pe-label-sm" style={{ fontWeight: 700 }}>
                      <span className="pe-mono" style={{ color: dot(f.level), marginRight: 6 }}>{label(f.level)}</span>{f.title}
                    </div>
                    <div className="pe-label-sm" style={{ color: 'var(--muted)' }}>{f.detail}</div>
                    {fix && (
                      <button
                        className="pe-btn"
                        style={{ marginTop: 6, padding: '3px 10px', fontSize: 12 }}
                        disabled={fixing !== null}
                        title={fix.note}
                        onClick={() => applyFix(fix.id, fix.run, fix.label)}
                      >
                        {fixing === fix.id ? 'Fixing…' : `Fix: ${fix.label}`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Section>
  );
}

// N-Up-driven layout tools (generic + domain presets) all use the N-Up panel.
const NUP_TOOLS = new Set<StepType>([
  'cards', 'grid', 'cutstack', 'perfectbound', 'trading', 'bookmark', 'flyer', 'indexcard', 'artprint', 'prooflabel',
  'business', 'postcard', 'rackcard', 'hangtag', 'label', 'namebadge', 'ticket', 'coupon', 'placecard', 'greeting',
  'doorhanger', 'envelope', 'coaster', 'contact', 'compslip',
  'trifold', 'zfold', 'gatefold', 'menu',
  'poster', 'banner', 'rollbanner', 'featherflag', 'yardsign',
  'boxcarton', 'presfolder',
]);

function RemoveBgPanel({ s, up }: PanelProps) {
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Finds the subject and makes everything around it transparent — a clean cutout for stickers, die-cuts, or art that has to sit on a colored stock. Runs <b>entirely in your browser</b>; the artwork never leaves your machine.
      </div>
      <Section label="// QUALITY" help="Resolution of the cut-out image and how softly the cut edge blends. The result is a raster image at this DPI.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label" style={{ width: 70 }}>DPI</span>
          <select className="pe-select" value={s.dpi ?? 300} onChange={(e) => up({ dpi: Number(e.target.value) })} style={{ width: 120 }}>
            <option value={150}>150</option><option value={300}>300 (recommended)</option><option value={600}>600</option>
          </select>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label" style={{ width: 70 }}>Edge</span>
          <select className="pe-select" value={s.featherPx ?? 1} onChange={(e) => up({ featherPx: Number(e.target.value) })} style={{ width: 120 }}>
            <option value={0}>Hard</option><option value={1}>Soft (recommended)</option><option value={2}>Softer</option><option value={4}>Softest</option>
          </select>
        </div>
      </Section>
      <div className="pe-note">
        If the segmentation models aren&apos;t installed on the server this step passes the artwork through unchanged (run <code>scripts/fetch-sam.sh</code>).
      </div>
    </>
  );
}

function PerfectCoverPanel({ s, up, onLoadSource, sourceBytes }: PanelProps) {
  // Self-heal: art may already be attached from a previous session while the
  // editor still has no source, which leaves the canvas on "Drop a PDF to
  // start" and blocks preview/export. Arm it from whatever art is present.
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current || sourceBytes) return;
    const first = (['front', 'back', 'spineArt', 'insideFront', 'insideBack'] as const)
      .map((k) => s[k] as { bytes?: Uint8Array } | null).find((a) => a?.bytes)?.bytes;
    if (first) { armed.current = true; onLoadSource?.(new Uint8Array(first), 'perfect-cover'); }
  }, [sourceBytes, s, onLoadSource]);
  const trimW = s.trimWIn ?? 6, trimH = s.trimHIn ?? 9;
  const pages = s.pages ?? 0, cal = s.caliperPerPageIn ?? 0.0025;
  const bleed = s.bleedIn ?? 0.125;
  const allowance = s.coverAllowanceIn ?? 0;
  // The calculator, matching the engine's spineWidthIn() exactly.
  const block = Math.max(0, Math.round(pages)) * Math.max(0, cal);
  const spine = block + Math.max(0, allowance);
  const ppi = cal > 0 ? Math.round(1 / cal) : 0;
  // A supplied spine file IS the authored spine width and wins by default.
  const spineArtInfo = s.spineArt as { wPt?: number; hPt?: number } | null;
  const spineFromFile = (spineArtInfo?.wPt ?? 0) / 72;
  const useFile = s.spineFromArt !== false && spineFromFile > 0;
  const effSpine = useFile ? spineFromFile : spine;
  const spineArtH = (spineArtInfo?.hPt ?? 0) / 72;
  const sheetW = 2 * trimW + effSpine + 2 * bleed, sheetH = trimH + 2 * bleed;
  /* The press sheet, and which way round it gets described — the same rule the
     engine uses, so the panel can never promise a placement it won't produce. */
  const mediaW = s.mediaWIn ?? 0, mediaH = s.mediaHIn ?? 0;
  const mFits = (w: number, h: number) => sheetW <= w + 0.01 && sheetH <= h + 0.01;
  const mSlack = (w: number, h: number) => Math.min(w - sheetW, h - sheetH);
  const pressTurned = mediaW > 0 && mediaH > 0 && (
    s.mediaOrient === 'portrait' ? mediaW > mediaH
      : s.mediaOrient === 'landscape' ? mediaH > mediaW
        : !mFits(mediaW, mediaH) && (mFits(mediaH, mediaW) || mSlack(mediaH, mediaW) > mSlack(mediaW, mediaH)));
  const pressW = pressTurned ? mediaH : mediaW, pressH = pressTurned ? mediaW : mediaH;
  const pressFits = mFits(pressW, pressH);
  type CoverArtKey = 'front' | 'back' | 'spineArt' | 'insideFront' | 'insideBack';
  const pickCoverArt = (key: CoverArtKey) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf,image/*';
    inp.onchange = async () => {
      const f = inp.files?.[0]; if (!f) return;
      let bytes = new Uint8Array(await f.arrayBuffer());
      if (f.type.startsWith('image/')) {
        const { imageToPdf } = await import('@/lib/imposition-toolkit/impose');
        bytes = new Uint8Array(await imageToPdf(bytes, f.type));
      }
      // Record the real page size so the panel can report it (and so a spine
      // file can drive the spine width instead of the calculator).
      let wPt = 0, hPt = 0;
      try {
        const { PDFDocument } = await import('pdf-lib');
        const d = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
        const p0 = d.getPages()[0];
        if (p0) { wPt = p0.getSize().width; hPt = p0.getSize().height; }
      } catch { /* size is a nicety, not a requirement */ }
      up({ [key]: { name: f.name, bytes, wPt, hPt } });
      // This tool builds the wrap from its OWN uploads, so the editor would
      // otherwise sit on "Drop a PDF to start" and never preview or export.
      // Arm it with the first thing uploaded (the pipeline still prefers the
      // per-panel files; the source is only a fallback for front/back).
      onLoadSource?.(new Uint8Array(bytes), 'perfect-cover');
    };
    inp.click();
  };
  const artRow = (key: CoverArtKey, label: string) => {
    const art = s[key] as { name?: string } | null;
    return (
      <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
        <span className="pe-label" style={{ width: 76 }}>{label}</span>
        {art?.name
          ? <div className="pe-note" style={{ margin: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              ✓ {art.name}
              <button className="pe-chipbtn" style={{ marginLeft: 8 }} onClick={() => pickCoverArt(key)}>Replace</button>
              <button className="pe-chipbtn" style={{ marginLeft: 4 }} onClick={() => up({ [key]: null })}>Remove</button>
            </div>
          : <button className="pe-btn" style={{ flex: 1 }} onClick={() => pickCoverArt(key)}>Upload {label.toLowerCase()}…</button>}
      </div>
    );
  };
  const num = (label: string, key: string, val: number, step = 0.125, hint?: string) => (
    <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span className="pe-label" style={{ flex: 1 }}>{label}{hint ? <span className="pe-label-sm"> · {hint}</span> : null}</span>
      <input className="pe-input" type="number" step={step} value={val} style={{ width: 110 }}
        onChange={(e) => up({ [key]: Number(e.target.value) })} />
    </div>
  );
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The wrap-around softcover: <b>back cover · spine · front cover</b> on one sheet.
      </div>
      <Section label="// ARTWORK" help="Front, back and spine are usually separate files. Anything you don't upload falls back to a page of the step's source PDF (page 1 front, page 2 back).">
        {artRow('front', 'Front')}
        {artRow('back', 'Back')}
        {artRow('spineArt', 'Spine')}
        <Check icon="crop" label="Trim bleed at the spine" sub="Front/back art stops at the fold instead of running into the spine" checked={s.trimSpineBleed !== false} onChange={(v) => up({ trimSpineBleed: v })} />
        <Check icon="crop" label="Use the spine file's width" sub="A spine file is the authored, measured spine — it overrides the calculator" checked={s.spineFromArt !== false} onChange={(v) => up({ spineFromArt: v })} />
        {spineArtH > 0 && Math.abs(spineArtH - trimH) > 0.02 && (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>
            ⚠ The spine file is {spineArtH.toFixed(3)}&quot; tall but the trim height is {trimH.toFixed(3)}&quot;. Set the trim height to match, or the spine art won&apos;t line up.
          </div>
        )}
        <Check icon="file" label="Spine file has bleed" sub="Off (normal): the spine file is the exact spine size, so it isn't stretched into the bleed" checked={!!s.spineHasBleed} onChange={(v) => up({ spineHasBleed: v })} />
        <div className="pe-note" style={{ marginTop: 8 }}>
          Each panel bleeds off its <b>outer</b> and top/bottom edges only — the spine-facing bleed is dropped so the art ends exactly at the fold: the back cover&apos;s right edge, the front cover&apos;s left, the inside front&apos;s right and the inside back&apos;s left. Leave the spine empty to use the spine text (or nothing) instead.
        </div>
      </Section>
      <Section label="// INSIDE COVERS" help="The reverse of the wrap, printed as page 2. Left and right are mirrored so the inside front lands behind the front cover once the sheet is turned over.">
        {artRow('insideFront', 'Inside front')}
        {artRow('insideBack', 'Inside back')}
        <Check icon="flip" label="Mirror inside left ↔ right" sub="Off if your press duplexes the other way" checked={s.mirrorInside !== false} onChange={(v) => up({ mirrorInside: v })} />
        <Check icon="file" label="Always add the inside sheet" sub="Even with no inside art — gives you the white glue zone" checked={!!s.insidePage} onChange={(v) => up({ insidePage: v || undefined })} />
        {num('Extra glue clearance', 'spineGlueClearIn', s.spineGlueClearIn ?? 0, 0.0625, 'inches past the spine')}
        <div className="pe-note" style={{ marginTop: 8 }}>
          The spine strip on the inside is masked back to <b>white</b> — exactly the spine&apos;s width{(s.spineGlueClearIn ?? 0) > 0 ? <> plus {s.spineGlueClearIn}&quot; each side</> : null} — because perfect-binding glue will not bond through ink or coating. It is knocked out on top of whatever inside art you upload.
        </div>
      </Section>
      <Section label="// BOOK" help="Trim size of the finished book and how many interior pages it has. Spine width is calculated from these.">
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {([[6, 9, '6×9'], [5.5, 8.5, '5.5×8.5'], [6.625, 10.25, 'Comic 6.625×10.25'], [8, 10.5, 'Magazine 8×10.5'], [8.5, 11, '8.5×11']] as [number, number, string][]).map(([tw, th, label]) => (
            <button key={label} className="pe-btn"
              style={pickStyle(Math.abs(trimW - tw) < 0.01 && Math.abs(trimH - th) < 0.01)}
              onClick={() => up({ trimWIn: tw, trimHIn: th })}>{label}</button>
          ))}
        </div>
        {num('Trim width', 'trimWIn', trimW)}
        {num('Trim height', 'trimHIn', trimH)}
        {num('Interior pages', 'pages', pages, 2, 'not leaves')}
      </Section>
      <Section label="// SPINE" help="Spine width = interior pages × the thickness one page contributes (1 ÷ PPI). Most binders want at least 0.125&quot; of spine for the glue to hold.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label" style={{ flex: 1 }}>Interior paper<span className="pe-label-sm"> · the book block</span></span>
          <select className="pe-select" value={cal} onChange={(e) => up({ caliperPerPageIn: Number(e.target.value) })} style={{ width: 210 }}>
            <option value={0.002252}>50# white uncoated (444 PPI)</option>
            <option value={0.0025}>60# offset / cream (400 PPI)</option>
            <option value={0.0029}>70# offset (345 PPI)</option>
            <option value={0.0022}>80# gloss text (455 PPI)</option>
            <option value={0.00425}>80# gloss cover (235 PPI)</option>
            <option value={0.0052}>80# uncoated cover (192 PPI) — sketch covers</option>
            <option value={0.0027}>100# gloss text (370 PPI)</option>
          </select>
        </div>
        {num('Thickness per page', 'caliperPerPageIn', cal, 0.0001, 'inches')}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 10 }}>
          <span className="pe-label" style={{ flex: 1 }}>Cover stock<span className="pe-label-sm"> · the wrap</span></span>
          <select className="pe-select" value={s.coverAllowanceIn ?? 0} onChange={(e) => up({ coverAllowanceIn: Number(e.target.value) })} style={{ width: 210 }}>
            <option value={0}>Self-cover / none</option>
            <option value={0.017}>80# gloss cover (0.0085&quot; ea)</option>
            <option value={0.0208}>80# uncoated cover (0.0104&quot; ea)</option>
            <option value={0.020}>100# gloss cover (0.010&quot; ea)</option>
            <option value={0.024}>12pt C1S (0.012&quot; ea)</option>
            <option value={0.028}>14pt C1S (0.014&quot; ea)</option>
            <option value={0.03}>Laminated cover (typical)</option>
          </select>
        </div>
        {num('Cover allowance', 'coverAllowanceIn', s.coverAllowanceIn ?? 0, 0.001, 'inches')}
        <div className="pe-note" style={{ marginTop: 6 }}>
          The wrap adds its own thickness at the spine, so the allowance is <b>2 × the cover&apos;s caliper</b> (it folds round the front and the back). Set it to zero for a self-cover.
        </div>
        <div className="pe-note" style={{ marginTop: 10, lineHeight: 1.7 }}>
          <div><b>Spine calculator</b></div>
          <div>{pages} pages × {cal.toFixed(4)}&quot;{ppi ? ` (${ppi} PPI)` : ''} = <b>{block.toFixed(4)}&quot;</b> book block</div>
          <div>+ cover allowance <b>{allowance.toFixed(4)}&quot;</b></div>
          <div style={{ borderTop: '1px solid currentColor', opacity: 0.9, marginTop: 4, paddingTop: 4 }}>
            = calculated spine <b>{spine.toFixed(3)}&quot;</b> ({(spine * 25.4).toFixed(2)} mm)
          </div>
          {spineFromFile > 0 && (
            <div style={{ marginTop: 4 }}>
              Spine file measures <b>{spineFromFile.toFixed(3)}&quot;</b> ({(spineFromFile * 25.4).toFixed(2)} mm)
              {s.spineFromArt !== false ? <> — <b>using this</b> for the wrap.</> : <> — not used (toggle below).</>}
            </div>
          )}
          <div style={{ marginTop: 4 }}>Cover sheet <b>{sheetW.toFixed(3)} × {sheetH.toFixed(3)}&quot;</b> ({(sheetW * 25.4).toFixed(1)} × {(sheetH * 25.4).toFixed(1)} mm) including {bleed}&quot; bleed</div>
        </div>
        {pages % 2 !== 0 && (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>⚠ Perfect binding needs an even page count — add one blank.</div>
        )}
        {effSpine < 0.125 && pages > 0 && (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>⚠ Under 0.125&quot; most binders can&apos;t hold a perfect-bound spine — consider saddle stitch.</div>
        )}
      </Section>
      <Section label="// MEDIA" help="The press sheet the wrap prints on. Without this the page IS the wrap, and the RIP is left to decide where a cover that size lands on the paper in the tray.">
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="pe-btn" style={pickStyle(!mediaW || !mediaH)}
            onClick={() => up({ mediaWIn: 0, mediaHIn: 0 })}>Cover size</button>
          {([[11, 17, '11 × 17'], [12, 18, '12 × 18'], [13, 19, '13 × 19'], [12.6, 17.72, 'SRA3']] as [number, number, string][]).map(([w, h, label]) => (
            <button key={label} className="pe-btn"
              style={pickStyle(Math.abs(mediaW - w) < 0.01 && Math.abs(mediaH - h) < 0.01)}
              onClick={() => up({ mediaWIn: w, mediaHIn: h })}>{label}</button>
          ))}
        </div>
        {mediaW > 0 && mediaH > 0 ? (
          <>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label" style={{ flex: 1 }}>Sheet size<span className="pe-label-sm"> · inches</span></span>
              <input className="pe-input" type="number" step={0.25} value={mediaW} style={{ width: 80 }}
                onChange={(e) => up({ mediaWIn: Number(e.target.value) })} />
              <span className="pe-label-sm">×</span>
              <input className="pe-input" type="number" step={0.25} value={mediaH} style={{ width: 80 }}
                onChange={(e) => up({ mediaHIn: Number(e.target.value) })} />
            </div>
            <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              {([['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']] as const).map(([v, label]) => (
                <button key={v} className="pe-btn" style={pickStyle((s.mediaOrient ?? 'auto') === v)}
                  onClick={() => up({ mediaOrient: v })}>{label}</button>
              ))}
            </div>
            <div className="pe-note" style={{ marginTop: 8, lineHeight: 1.7 }}>
              <div>Wrap <b>{sheetW.toFixed(3)} × {sheetH.toFixed(3)}&quot;</b> on a <b>{pressW} × {pressH}&quot;</b> sheet{pressTurned ? ' (turned)' : ''}</div>
              <div>Centered, with <b>{((pressW - sheetW) / 2).toFixed(3)}&quot;</b> each side and <b>{((pressH - sheetH) / 2).toFixed(3)}&quot;</b> top and bottom</div>
            </div>
            {!pressFits && (
              <div className="pe-gang-warn" style={{ marginTop: 8 }}>
                ⚠ The wrap is bigger than this sheet — it will hang off the edge. Pick a larger sheet, or reduce the trim size or bleed.
              </div>
            )}
          </>
        ) : (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>
            ⚠ No media chosen, so the page is the wrap itself ({sheetW.toFixed(3)} × {sheetH.toFixed(3)}&quot;) — a size no press has in its trays.
            The RIP then decides where it lands, and a Fiery answers that by rotating and scaling to taste.
            Pick the sheet that&apos;s actually loaded. New cover steps start on 11 × 17; this one predates that.
          </div>
        )}
      </Section>
      <Section label="// FINISHING" help="Bleed around the wrap, plus the hinge scores that let the cover open without cracking the spine glue.">
        {num('Bleed', 'bleedIn', bleed, 0.0625, 'inches')}
        {num('Hinge from spine', 'hingeIn', s.hingeIn ?? 6 / 25.4, 0.01,
          `${(((s.hingeIn ?? 6 / 25.4) * 25.4)).toFixed(1)} mm`)}
        <Check icon="foldmarks" label="Crease positions in mm" sub="Along the top, inside the bleed — trimmed off the finished cover"
          checked={s.creaseLabels !== false} onChange={(v) => up({ creaseLabels: v })} />
        {s.creaseLabels !== false ? <>
          {num('Label size', 'creaseLabelPt', s.creaseLabelPt ?? 4, 0.5, 'pt')}
          <div className="pe-note" style={{ marginTop: 8 }}>
            Every crease — both spine folds and both hinge scores — is measured from the sheet&apos;s <b>left edge</b> and printed above it, so whoever sets the creaser reads the number off the sheet instead of measuring a proof. The datum is stated on the sheet next to the figures. Each sits on a white knockout, because the bleed carries artwork and a number set straight onto it can land dark-on-dark. All of it is inside the bleed, so none of it survives the trim.
          </div>
        </> : null}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
          <span className="pe-label" style={{ flex: 1 }}>Spine text</span>
          <input className="pe-input" value={s.spineText ?? ''} placeholder="Title / author" style={{ width: 180 }}
            onChange={(e) => up({ spineText: e.target.value })} />
        </div>
        <Check icon="crop" label="Trim, fold & hinge marks" checked={s.addMarks !== false} onChange={(v) => up({ addMarks: v })} />
      </Section>
      <div className="pe-note">
        Keep titles and logos clear of the hinge zone either side of the spine — that area gets scored and creased.
      </div>
    </>
  );
}

function RaisedMetalPanel({ s, up, sourceBytes }: PanelProps) {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const run = async (pass: 'varnish' | 'color') => {
    setBusy(pass); setErr('');
    try {
      const { raisedMetalTiff, downloadFile, RAISED_METAL_DEFAULTS: D } =
        await import('@/lib/imposition-toolkit/impose');
      const src = sourceBytes;
      if (!src) { setErr('Load the artwork first.'); return; }
      /* Spread the shop defaults, then let anything the operator actually
         changed win. Listing each fallback by hand here is what let the export
         drift from the sliders. */
      const tiff = await raisedMetalTiff(src, {
        ...D, ...s, subjectOnly: !!s.subjectOnly,
        spotName: s.spotName || D.spotName, whiteName: s.whiteName || D.whiteName, pass,
      });
      downloadFile(tiff, pass === 'varnish' ? 'raised-metal-1-varnish.tif'
        : 'raised-metal-2-color.tif', 'image/tiff');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Export failed.'); }
    finally { setBusy(''); }
  };
  const rng = (label: string, key: string, val: number, min: number, max: number, step: number, hint: string) => (
    <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span className="pe-label" style={{ flex: 1 }}>{label}<span className="pe-label-sm"> · {hint}</span></span>
      <input type="range" min={min} max={max} step={step} value={val} style={{ width: 120 }}
        onChange={(e) => up({ [key]: Number(e.target.value) })} />
      <span className="pe-label-sm" style={{ width: 40, textAlign: 'right' }}>{val}</span>
    </div>
  );

  // ── Live preview ─────────────────────────────────────────────────────────
  // The artwork is rendered ONCE at preview size and cached; only the (cheap)
  // mask is recomputed as sliders move, so dragging stays responsive.
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const artRef = useRef<{ data: Uint8ClampedArray; w: number; h: number; canvas: HTMLCanvasElement } | null>(null);
  // Cached so dragging a slider never re-runs segmentation.
  const subjRef = useRef<Uint8Array | null>(null);
  const [ready, setReady] = useState(0);
  // A preview that silently fails to paint looks identical to one that has
  // nothing to show. Say which it is.
  const [artErr, setArtErr] = useState(false);
  const mode = s.previewMode ?? 'relief';

  // The subject cache is keyed on the artwork, so toggling the drop has to
  // clear it by hand.
  useEffect(() => { subjRef.current = null; }, [s.subjectOnly, s.matteTighten]);

  useEffect(() => {
    let dead = false;
    (async () => {
      artRef.current = null; subjRef.current = null; setArtErr(false); setReady((n) => n + 1);
      if (!sourceBytes) return;
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pdfjs: any = await import('pdfjs-dist');
        try { pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default; } catch { /* bundled */ }
        const doc = await pdfjs.getDocument({ data: sourceBytes.slice() }).promise;
        const pg = await doc.getPage(1);
        const v1 = pg.getViewport({ scale: 1 });
        const scale = Math.min(1, 460 / v1.width);
        const vp = pg.getViewport({ scale });
        const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const cx = c.getContext('2d', { willReadFrequently: true })!;
        await pg.render({ canvasContext: cx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
        if (dead) return;
        subjRef.current = null;
        artRef.current = { data: cx.getImageData(0, 0, w, h).data, w, h, canvas: c };
        setReady((n) => n + 1);
      } catch { if (!dead) setArtErr(true); }
    })();
    return () => { dead = true; };
  }, [sourceBytes]);

  useEffect(() => {
    const art = artRef.current, cv = canvasRef.current;
    if (!art || !cv) return;
    const { w, h } = art;
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d')!;
    let cancelled = false;
    const id = setTimeout(async () => {
      const { metalMaskFromPixels, subjectMask } = await import('@/lib/imposition-toolkit/impose');
      if (cancelled) return;
      // Background drop: segment once per artwork, then reuse. Applies to BOTH
      // plates — the varnish and the white must agree on what the subject is.
      if (s.subjectOnly && !subjRef.current) {
        subjRef.current = await subjectMask(art.canvas, w, h, art.data, `metalprev:${w}x${h}`, 2,
          s.matteTighten ?? 2.5);
        if (cancelled) return;
      }
      const subj = s.subjectOnly ? subjRef.current : null;
      const m = metalMaskFromPixels(art.data, w, h, {
        edgeGain: s.edgeGain ?? 1, highlightGain: s.highlightGain ?? 0.6,
        highlightFrom: s.highlightFrom ?? 200, toneGain: s.toneGain ?? 0.18,
        floor: s.floor ?? 24, gamma: s.gamma ?? 1,
      });
      // Multiply, never threshold — see raisedMetalTiff. The preview has to
      // show the same soft boundary the file carries.
      if (subj) for (let i = 0; i < m.length; i++) m[i] = Math.round((m[i]! * subj[i]!) / 255);
      const out = ctx.createImageData(w, h);
      const at = (x: number, y: number) => m[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, q = i * 4, v = m[i]!;
        if (mode === 'plate') {
          // V1 exactly as the FILE stores it — spot polarity is INVERTED:
          // BLACK = 100% ink, white = none (CLAUDE.md rule 6). This is what
          // you see opening the channel in Photoshop.
          const iv = 255 - v;
          out.data[q] = iv; out.data[q + 1] = iv; out.data[q + 2] = iv; out.data[q + 3] = 255;
        } else if (mode === 'white') {
          // W1 the same way: black where the white lays.
          // W1 follows the RAISED METAL, not the whole artwork — white only
          // goes under the relief so it reads reflective there.
          const wInk = art.data[q + 3]! === 0 ? 0 : v;   // v already carries the drop
          const ia = 255 - wInk;
          out.data[q] = ia; out.data[q + 1] = ia; out.data[q + 2] = ia; out.data[q + 3] = 255;
        } else if (mode === 'overlay') {
          // Artwork with the plate flagged in red.
          const t = v / 255;
          out.data[q] = Math.round(art.data[q]! * (1 - t) + 255 * t);
          out.data[q + 1] = Math.round(art.data[q + 1]! * (1 - t) * 1);
          out.data[q + 2] = Math.round(art.data[q + 2]! * (1 - t) * 1);
          out.data[q + 3] = 255;
        } else {
          // RELIEF: the plate as lit geometry on a NEUTRAL ground — the artwork
          // color is deliberately hidden. Composited over the art you cannot
          // judge the height at all: the picture just looks like the picture.
          const dx = (at(x + 1, y) - at(x - 1, y)) / 255;
          const dy = (at(x, y + 1) - at(x, y - 1)) / 255;
          const nz = 1 / Math.sqrt(dx * dx + dy * dy + 1);
          const nx = -dx * nz, ny = -dy * nz;
          const lx = -0.55, ly = -0.55, lz = 0.63;             // raking light
          const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
          const spec = Math.pow(diff, 26);
          const t = v / 255;
          // Dark substrate where there is no varnish; lit metal where there is.
          const val = 26 + t * (0.22 + 0.78 * diff) * 180 + t * spec * 255;
          out.data[q] = Math.min(255, Math.round(val * 1.02));
          out.data[q + 1] = Math.min(255, Math.round(val));
          out.data[q + 2] = Math.min(255, Math.round(val * 0.93));
          out.data[q + 3] = 255;
        }
      }
      ctx.putImageData(out, 0, 0);
    }, 60);                                         // debounce the slider drag
    return () => { cancelled = true; clearTimeout(id); };
  }, [ready, mode, s.subjectOnly, s.matteTighten, s.edgeGain, s.highlightGain, s.highlightFrom, s.toneGain, s.floor, s.gamma]);
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Raised metal in <b>two passes</b>. First print the <b>varnish plate</b> — line art plus a slight gray tone on the {s.spotName || 'V1'} channel, no color and no white — and cure it; repeating that pass builds the relief as high as you want it. Then the <b>color pass</b> caps it — the artwork with {s.whiteName || 'W1'} white laid <b>only under the raised metal</b>, so no white is wasted and no varnish is left exposed.
      </div>
      <Section label="// PREVIEW" help="Live, from the loaded artwork. The two plate views show each spot channel exactly as the file stores it — BLACK = 100% ink, white = none, the same inverted polarity you see opening the channel in Photoshop. Relief lights the varnish plate as a height map on a neutral ground so you can judge the height. Overlay flags the plate on the art.">
        <div className="pe-row" style={{ gap: 8 }}>
          {([['plate', `${s.spotName || 'V1'} plate`], ['white', `${s.whiteName || 'W1'} plate`], ['relief', 'Relief'], ['overlay', 'Overlay']] as const).map(([mdl, label]) => (
            <button key={mdl} className="pe-btn" aria-pressed={mode === mdl}
              style={{
                flex: 1, padding: '6px 4px', justifyContent: 'center',
                // The selected view is FILLED, not outlined — an outline on a
                // pale button reads as "all four look the same".
                background: mode === mdl ? 'var(--pe-violet)' : 'var(--pe-fill)',
                color: mode === mdl ? '#fff' : 'var(--pe-muted)',
              }}
              onClick={() => up({ previewMode: mdl })}>{label}</button>
          ))}
        </div>
        <div style={{ marginTop: 8, background: '#111', borderRadius: 6, padding: 6, textAlign: 'center' }}>
          {!sourceBytes
            ? <div className="pe-note" style={{ margin: 0, padding: 12 }}>Load the artwork to preview.</div>
            : artErr
              ? <div className="pe-note" style={{ margin: 0, padding: 12 }}>Couldn&apos;t render that PDF for the preview. The export still works.</div>
              : <canvas ref={canvasRef} style={{ maxWidth: '100%', height: 'auto', display: 'block', margin: '0 auto' }} />}
        </div>
      </Section>
      <Section label="// PLATE" help="How the varnish plate is derived from the artwork. Edges give you the linework, highlights catch the speculars, and the gray tone modulates the relief with the art's own shading.">
        {rng('Line art', 'edgeGain', s.edgeGain ?? RM.edgeGain, 0, 3, 0.1, 'edge strength')}
        {rng('Highlights', 'highlightGain', s.highlightGain ?? RM.highlightGain, 0, 2, 0.1, 'speculars')}
        {rng('Highlight point', 'highlightFrom', s.highlightFrom ?? RM.highlightFrom, 120, 250, 5, 'luminance')}
        {rng('Gray tone', 'toneGain', s.toneGain ?? RM.toneGain, 0, 1, 0.02, 'slight, from shading')}
        {rng('Noise floor', 'floor', s.floor ?? RM.floor, 0, 128, 2, 'drop weak specks')}
        {rng('Line weight', 'gamma', s.gamma ?? RM.gamma, 0.4, 2, 0.05, '<1 fatter, >1 thinner')}
        <Check icon="crop" label="Subject only" sub="Plate the subject and leave the background flat (needs the models)" checked={!!s.subjectOnly} onChange={(v) => up({ subjectOnly: v })} />
        {s.subjectOnly ? <>
          {rng('Edge tightness', 'matteTighten', s.matteTighten ?? RM.matteTighten, 1, 6, 0.1, 'pull the fringe in')}
          <div className="pe-note" style={{ marginTop: 8 }}>
            A subject-matting model does the separation — no prompt, so it cannot come back inverted, and it returns soft coverage rather than an in-or-out mask, which is what keeps the plate edge from stair-stepping. <b>Edge tightness</b> deals with the halo round hair: the fringe sits in the middle of the matte&apos;s range while the hair itself sits near the top, so raising this collapses the fringe and leaves the solid parts alone. It is a curve, not a cut — it cannot put a step in the edge. Raise it if the plate takes the background around her hair; drop it to 1 for the model&apos;s own edge.
          </div>
        </> : null}
      </Section>
      <Section label="// OUTPUT" help="Both files come out at the same pixel size so the two passes register on press.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label" style={{ width: 56 }}>DPI</span>
          <select className="pe-select" value={s.dpi ?? 300} onChange={(e) => up({ dpi: Number(e.target.value) })} style={{ width: 120 }}>
            <option value={300}>300</option><option value={600}>600</option>
          </select>
          <span style={{ flex: 1 }} />
          <input className="pe-input" value={s.spotName ?? 'V1'} style={{ width: 60 }} onChange={(e) => up({ spotName: e.target.value })} />
          <input className="pe-input" value={s.whiteName ?? 'W1'} style={{ width: 60 }} onChange={(e) => up({ whiteName: e.target.value })} />
        </div>
        <div className="pe-row" style={{ gap: 8, marginTop: 8 }}>
          <button className="pe-btn" style={{ flex: 1 }} disabled={!!busy} onClick={() => run('varnish')}>{busy === 'varnish' ? 'Rendering…' : '1 · Varnish'}</button>
          <button className="pe-btn" style={{ flex: 1 }} disabled={!!busy} onClick={() => run('color')}>{busy === 'color' ? 'Rendering…' : '2 · Color + white'}</button>
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>
The varnish goes down first, then the color pass caps it, so nothing is left as bare varnish. <b>1</b> builds the relief — run it as many times as the height needs. <b>2</b> prints the artwork with {s.whiteName || 'W1'} under the raised areas. Both files are the same pixel size, so they register.
        </div>
        {err && <div className="form-error" style={{ marginTop: 8 }}>{err}</div>}
      </Section>
    </>
  );
}

/* PDF Repair — run the export finisher over a file that is already imposed.
 *
 * This exists because of a real and expensive mistake: the only way to put a
 * finished job through the finisher used to be to load it into some other tool
 * and export it again — and that tool then RE-IMPOSED the job, destroying 16
 * covers that were already correct. Repair changes nothing about the layout.
 * Same pages, same placement, same size, same file name. It restates the page
 * boxes so the press images the page you see, adds the preview thumbnail, and
 * writes the file the conservative way (classic xref, no object streams, /ID). */
function PdfRepairPanel({ s, up, sourceBytes, pageCount = 0 }: PanelProps) {
  const [rep, setRep] = useState<import('@/lib/imposition-toolkit/pdf-finish').RepairReport | null | 'loading'>(null);
  useEffect(() => {
    if (!sourceBytes) { setRep(null); return; }
    let cancelled = false; setRep('loading');
    import('@/lib/imposition-toolkit/pdf-finish')
      .then(({ inspectPdfForRepair }) => inspectPdfForRepair(sourceBytes.slice()))
      .then((r) => { if (!cancelled) setRep(r); })
      .catch(() => { if (!cancelled) setRep(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount]);

  const mm = (pt: number) => (pt / 72 * 25.4).toFixed(1);
  const list = (n: number[]) => n.length > 6 ? `${n.slice(0, 6).join(', ')}… (${n.length})` : n.join(', ');
  const r = rep && rep !== 'loading' ? rep : null;
  const sized = r?.visiblePt && r.mediaPt
    && (Math.abs(r.visiblePt.wPt - r.mediaPt.wPt) > 0.5 || Math.abs(r.visiblePt.hPt - r.mediaPt.hPt) > 0.5);

  return (
    <>
      <Section label="// WHAT THIS DOES" help="The layout is never touched — no re-imposition, no rescaling, no page reordering.">
        <div className="pe-note">
          Drop a finished PDF in and take the same job back out, repaired for the RIP:
          every page box restated so the press images the page you see, a preview
          thumbnail added so the file is identifiable in the job list, and the file
          written the conservative way Adobe writes it. <b>The layout and the file
          name are left exactly as they are.</b>
        </div>
      </Section>

      <Section label="// FILE REPORT" help="What this file has wrong right now. Read-only — nothing is changed until you export.">
        {!sourceBytes && <div className="pe-note">Add a PDF to inspect it.</div>}
        {rep === 'loading' && <div className="pe-note">Reading the file…</div>}
        {rep === null && sourceBytes && <div className="pe-note">Could not read this file&rsquo;s structure. Repair will still run.</div>}
        {r && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Line ok label={`${r.pages} page${r.pages === 1 ? '' : 's'} · PDF ${r.version}`} />
            {sized ? (
              <Line
                label={`Page 1 measures ${mm(r.visiblePt!.wPt)} × ${mm(r.visiblePt!.hPt)} mm but images at ${mm(r.mediaPt!.wPt)} × ${mm(r.mediaPt!.hPt)} mm`}
                detail="This is the wrong-size-on-the-Fiery fault. Repair makes the visible page the imaged page."
              />
            ) : <Line ok label="Page size images as it measures" />}
            {r.cropMismatch.length > 0
              ? <Line label={`CropBox ≠ MediaBox on page ${list(r.cropMismatch)}`} detail="The crop becomes the page." />
              : <Line ok label="Page boxes agree" />}
            {r.offOrigin.length > 0
              ? <Line label={`Page origin is not 0,0 on page ${list(r.offOrigin)}`} detail="Content is shifted so the origin is 0,0." />
              : <Line ok label="Page origin at 0,0" />}
            {r.noMediaBox.length > 0 && <Line label={`No MediaBox on page ${list(r.noMediaBox)}`} detail="Left alone rather than guessed at." />}
            {r.hasThumb ? <Line ok label="Preview thumbnail present" /> : <Line label="No preview thumbnail" detail="The job shows as a blank rectangle in the spooler." />}
            {r.objectStreams ? <Line label="Object streams / xref stream (PDF 1.5+)" detail="Rewritten as a classic xref table with plain objects." /> : <Line ok label="Classic cross-reference table" />}
            {r.hasId ? <Line ok label="File identifier present" /> : <Line label="No /ID" detail="Spoolers key on it to tell two versions of a job apart." />}
          </div>
        )}
      </Section>

      <Section label="// PREVIEW THUMBNAIL" help="Written both as /Thumb (ISO 32000 12.3.4) and into the XMP packet, because different software looks in different places.">
        <div className="pe-row" style={{ marginBottom: 8 }}>
          <button className={`pe-chipbtn ${s.thumbnails !== false ? 'pe-chip-on' : ''}`} onClick={() => up({ thumbnails: true })}>On</button>
          <button className={`pe-chipbtn ${s.thumbnails === false ? 'pe-chip-on' : ''}`} onClick={() => up({ thumbnails: false })}>Off</button>
        </div>
        {s.thumbnails !== false && (
          <>
            <div className="pe-row" style={{ marginBottom: 8 }}>
              <span className="pe-label pe-w96">Size</span>
              <NumRaw value={s.thumbPx ?? 128} onValue={(v) => up({ thumbPx: Math.max(32, Math.min(512, Math.round(v))) })} w={70} />
              <span className="pe-label-sm">px</span>
            </div>
            <div className="pe-row" style={{ marginBottom: 0 }}>
              <span className="pe-label pe-w96">First</span>
              <NumRaw value={s.maxThumbPages ?? 32} onValue={(v) => up({ maxThumbPages: Math.max(1, Math.round(v)) })} w={70} />
              <span className="pe-label-sm">pages get one</span>
            </div>
            <div className="pe-note" style={{ marginTop: 8 }}>
              Each thumbnail costs a small render. A spooler only shows page 1, so
              there is no reason to raise this for a long book.
            </div>
          </>
        )}
      </Section>
    </>
  );
}

function Line({ ok, label, detail }: { ok?: boolean; label: string; detail?: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
      <span style={{ marginTop: 5, width: 8, height: 8, borderRadius: 4, flex: '0 0 auto', background: ok ? '#22c55e' : '#f59e0b' }} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="pe-label-sm">{label}</div>
        {detail && <div className="pe-label-sm" style={{ color: 'var(--muted)' }}>{detail}</div>}
      </div>
    </div>
  );
}

/* Media Size Fix — put a finished file on the sheet it really prints on.
 *
 * A cover wrap exported at its own size (13.75 × 10.5", say) is a page no press
 * has in its trays. Send that to a Fiery loaded with 11×17 and the RIP decides
 * what to do with it — and it decides by rotating and scaling to taste. The
 * artwork is the right size in the PDF and the wrong size off the press. This
 * settles it in the file: name the media, center the job on it at 1:1, done. */
function FlattenPanel({ s, up, sourceBytes, pageSizes = [], pageCount = 0 }: PanelProps) {
  const [rep, setRep] = useState<import('@/lib/imposition-toolkit/flatten').TransparencyReport | null | 'loading'>(null);
  useEffect(() => {
    if (!sourceBytes) { setRep(null); return; }
    let dead = false; setRep('loading');
    import('@/lib/imposition-toolkit/flatten')
      .then(({ inspectTransparency }) => inspectTransparency(sourceBytes.slice()))
      .then((r) => { if (!dead) setRep(r); })
      .catch(() => { if (!dead) setRep(null); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount]);
  const r = rep && rep !== 'loading' ? rep : null;
  const dpi = s.dpi ?? 300, fmt = s.format === 'png' ? 'png' : 'jpeg';
  const first = pageSizes[0];
  const px = first ? `${Math.round(first.wPt / 72 * dpi)} × ${Math.round(first.hPt / 72 * dpi)} px` : '';
  const found: [string, number][] = r ? [
    ['soft masks', r.softMasks], ['transparency groups', r.transparencyGroups], ['blend modes', r.blendModes],
    ['partial opacity', r.constantAlpha], ['image masks', r.imageMasks], ['wrapper XObjects', r.formXObjects],
  ].filter(([, n]) => (n as number) > 0) as [string, number][] : [];
  return (
    <>
      <Section label="// WHAT THIS DOES" help="The one flattening nothing survives: every page is rendered the way Acrobat shows it and written back as a single opaque image at the resolution you pick. Text becomes pixels, so pick 450–600 dpi for lettering-heavy pages.">
        <div className="pe-note">
          For files that import into Affinity or InDesign as a pile of masks and groups, or come up blank on some pages. Acrobat&apos;s flattener and PDF/X-1a leave the groups and clip masks behind; this does not. Trim and bleed boxes carry over, so the file imposes like the original.
        </div>
      </Section>
      <Section label="// THIS FILE" help="Counted from the PDF's objects before anything is done to it. After flattening, every count is zero.">
        {!sourceBytes ? <div className="pe-note">Add a PDF to see what it carries.</div>
          : rep === 'loading' ? <div className="pe-note">Reading…</div>
          : !r ? <div className="pe-note">Could not read this file&apos;s objects.</div>
          : r.flat ? <div className="pe-note">✓ {r.pages} page{r.pages === 1 ? '' : 's'}, already flat: no masks, groups or blend modes. Flattening it only rasterizes.</div>
          : (
            <div className="pe-note">
              <b>{r.pages} page{r.pages === 1 ? '' : 's'}, {r.rasters} image{r.rasters === 1 ? '' : 's'}.</b> Carries {found.map(([k, n]) => `${n} ${k}`).join(', ')}. These are what Affinity shows as Mask / Group / Clipping Mask layers.
            </div>
          )}
      </Section>
      <Section label="// OUTPUT" help="Resolution is the FILE's. The press screens at its own. 300 dpi is standard for comic interiors and photos; 600 for fine lettering or line art.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label-sm" style={{ width: 90 }}>Resolution</span>
          <select className="pe-select" value={dpi} onChange={(e) => up({ dpi: Number(e.target.value) })} style={{ width: 130 }}>
            {[150, 200, 300, 400, 450, 600].map((d) => <option key={d} value={d}>{d} dpi</option>)}
          </select>
          {px ? <span className="pe-note" style={{ margin: 0 }}>{px} a page</span> : null}
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 90 }}>Format</span>
          <select className="pe-select" value={fmt} onChange={(e) => up({ format: e.target.value })} style={{ width: 130 }}>
            <option value="jpeg">JPEG</option>
            <option value="png">PNG (lossless)</option>
          </select>
          {fmt === 'jpeg' && (
            <>
              <span className="pe-label-sm">Quality</span>
              <input className="pe-input" type="number" min={60} max={100} value={s.quality ?? 92} onChange={(e) => up({ quality: Math.max(60, Math.min(100, Number(e.target.value) || 92)) })} style={{ width: 70 }} />
            </>
          )}
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>
          The preview flattens at screen resolution so it stays quick; the export renders at {dpi} dpi. A 48-page interior takes about a minute.
        </div>
      </Section>
    </>
  );
}

/* ── Divinity Stickers ────────────────────────────────────────────────────── */
function DivinityStickersPanel({ s, up, sourceBytes, pageSizes = [], pageCount = 0 }: PanelProps) {
  const [rep, setRep] = useState<import('@/lib/imposition-toolkit/stickers').StickerReport | null | 'loading'>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const page = Math.min(Math.max(1, s.page ?? 1), Math.max(1, pageCount || 1));
  const whiteBg = s.whiteBg !== false;
  useEffect(() => {
    if (!sourceBytes) { setRep(null); return; }
    let dead = false; setRep('loading');
    import('@/lib/imposition-toolkit/stickers')
      .then(({ inspectStickerSheet }) => inspectStickerSheet(sourceBytes.slice(), { page, whiteBg }))
      .then((r) => { if (!dead) setRep(r); })
      .catch(() => { if (!dead) setRep(null); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount, page, whiteBg]);
  const r = rep && rep !== 'loading' ? rep : null;
  const sz = pageSizes[page - 1];
  const mmOf = (px: number) => r && sz ? (px / r.w) * (sz.wPt / 72 * 25.4) : 0;
  const smallest = r && r.stickers.length ? r.stickers.reduce((a, b) => (a.areaPx < b.areaPx ? a : b)) : null;
  async function downloadLayers() {
    if (!sourceBytes) return;
    setBusy(true); setErr('');
    try {
      const { divinityStickersLayers } = await import('@/lib/imposition-toolkit/stickers');
      const { downloadFile } = await import('@/lib/imposition-toolkit/impose');
      const { zipStore } = await import('@/lib/imposition-toolkit/zip');
      const { files } = await divinityStickersLayers(sourceBytes.slice(), {
        page, dpi: s.tiffDpi ?? 300, chokePx: s.chokePx ?? 3, whiteBg, mirror: !!s.mirror,
        baseName: `divinity-stickers${pageCount > 1 ? `-p${page}` : ''}`,
      });
      downloadFile(zipStore(files), `divinity-stickers${pageCount > 1 ? `-p${page}` : ''}-layers.zip`, 'application/zip');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Layer export failed.'); }
    finally { setBusy(false); }
  }
  async function download() {
    if (!sourceBytes) return;
    setBusy(true); setErr('');
    try {
      const { divinityStickersTiff } = await import('@/lib/imposition-toolkit/stickers');
      const { downloadFile } = await import('@/lib/imposition-toolkit/impose');
      const { tiff } = await divinityStickersTiff(sourceBytes.slice(), {
        page, dpi: s.tiffDpi ?? 300, chokePx: s.chokePx ?? 3, varnish: s.varnish !== false, whiteBg, mirror: !!s.mirror,
      });
      downloadFile(tiff, `divinity-stickers${pageCount > 1 ? `-p${page}` : ''}.tif`, 'image/tiff');
    } catch (e) { setErr(e instanceof Error ? e.message : 'TIFF export failed.'); }
    finally { setBusy(false); }
  }
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The sheet goes to the flatbed 1:1 with a <b>W1</b> white under-base laid under every sticker&apos;s exact shape, nothing between them. The page&apos;s white background is treated as transparent; a white sticker with a border keeps its white.
      </div>
      <Section label="// THIS SHEET" help="Read from the sheet before anything is done to it: the stickers are the connected areas of ink left once the background is gone. If the count is wrong, the background is not flat white or two stickers touch.">
        {!sourceBytes ? <div className="pe-note">Add the sticker sheet (PDF, PNG or JPEG) to see what it carries.</div>
          : rep === 'loading' ? <div className="pe-note">Reading…</div>
          : !r ? <div className="pe-note">Could not read this sheet.</div>
          : (
            <div className="pe-note">
              <b>{r.stickers.length} sticker{r.stickers.length === 1 ? '' : 's'} found</b>{sz ? ` on a ${(sz.wPt / 72 * 25.4).toFixed(0)} × ${(sz.hPt / 72 * 25.4).toFixed(0)} mm sheet` : ''}, {(r.coverageFrac * 100).toFixed(1)}% of it ink.
              {smallest ? <> Smallest is {mmOf(smallest.w).toFixed(0)} × {mmOf(smallest.h).toFixed(0)} mm.</> : null}
              {r.hadTransparency ? ' The file carries its own transparency.' : ' The file has no transparency of its own, so the white page is what gets knocked out.'}
            </div>
          )}
        {pageCount > 1 && (
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
            <span className="pe-label-sm">Sheet (page)</span>
            <input className="pe-input" type="number" min={1} max={pageCount} value={page} onChange={(e) => up({ page: Math.min(pageCount, Math.max(1, Number(e.target.value) || 1)) })} style={{ width: 70 }} />
            <span className="pe-note" style={{ margin: 0 }}>of {pageCount} — one TIFF per sheet</span>
          </div>
        )}
      </Section>
      <Section label="// PLATES" help="W1 follows each sticker's shape, choked a few pixels inside its edge so a hair of misregistration never shows a white halo. V1 is the sealant over the print, never choked.">
        <Check icon="droplet" label="White page is transparent" sub="Flood from the sheet's edges through white: what it reaches is background and gets no ink; white inside a bordered sticker stays" checked={whiteBg} onChange={(v) => up({ whiteBg: v })} />
        <Check icon="flip" label="Mirror the sheet" sub="Off: the file is the sheet as you see it. Tick only for a reverse print on clear film viewed through the back." checked={!!s.mirror} onChange={(v) => up({ mirror: v })} />
        <Check icon="droplet" label="Gloss varnish (V1)" sub="The first layer down on clear stock, against the film; unchoked" checked={s.varnish !== false} onChange={(v) => up({ varnish: v })} />
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm">White choke</span>
          <input className="pe-input" type="number" min={0} max={8} value={s.chokePx ?? 3} onChange={(e) => up({ chokePx: Math.max(0, Math.min(8, Number(e.target.value) || 0)) })} style={{ width: 60 }} />
          <span className="pe-label-sm">px</span>
          <span className="pe-label-sm" style={{ marginLeft: 12 }}>Resolution</span>
          <select className="pe-select" value={s.tiffDpi ?? 300} onChange={(e) => up({ tiffDpi: Number(e.target.value) })} style={{ width: 120 }}>
            {[300, 450, 600].map((d) => <option key={d} value={d}>{d} dpi</option>)}
          </select>
        </div>
      </Section>
      <Section label="// THREE LAYER FILES" help="Three TIFFs whose channels are exactly RGB, R, G, B, W1 and V1 — no transparency channel — identical pixel size, each carrying ink in only its own layer, numbered in print order: 1 varnish (V1 only — first down, against the clear film), 2 color (RGB only), 3 white (W1 only, choked — last, the backing). The RGB of the varnish and white files is white, so they lay down no color.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <button className="pe-btn" onClick={downloadLayers} disabled={busy || !sourceBytes}>{busy ? 'Rendering…' : 'Download 3 layer TIFFs (zip)'}</button>
          {err ? <span className="pe-note" style={{ margin: 0, color: '#c0392b' }}>{err}</span> : null}
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>Run them through the RIP exactly as the box file goes through it: it reads the W1 and V1 channels, so the varnish file prints only varnish and the white file prints only white. Never load them as color images.</div>
      </Section>
      <Section label="// ONE TIFF WITH SPOT CHANNELS" help="Uncompressed, interleaved 8-bit RGB with the transparency and the W1 (white) and V1 (varnish) spot channels after it, Photoshop polarity (black = ink), sRGB-tagged — the same file the box and the pens use, for a RIP that reads spot channels.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <button className="pe-btn" onClick={download} disabled={busy || !sourceBytes}>{busy ? 'Rendering…' : 'Download combined TIFF'}</button>
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>Layer order is the RIP&apos;s print mode, not the file&apos;s: for clear stock it is varnish, then color, then white on top as the backing.</div>
      </Section>
    </>
  );
}

/* ── Divinity Pens ─────────────────────────────────────────────────────────── */
const PEN_JIG_FIELDS: { k: keyof import('@/lib/imposition-toolkit/fit/divinity-pens').PenJigSpec; label: string; help: string }[] = [
  { k: 'jigWMm', label: 'Jig width (along the pens)', help: 'The short side, stylus edge to stylus edge.' },
  { k: 'jigLMm', label: 'Jig length (down the rows)', help: 'The long side.' },
  { k: 'rows', label: 'Rows', help: 'Both halves together.' },
  { k: 'pitchMm', label: 'Row pitch', help: 'Pen axis to pen axis.' },
  { k: 'firstRowMm', label: 'First row', help: 'Row 1 axis from the top edge.' },
  { k: 'rowsPerHalf', label: 'Rows per half', help: 'Where the seam falls.' },
  { k: 'halfGapMm', label: 'Extra gap at the seam', help: '0 when the pitch runs straight through.' },
  { k: 'penStartMm', label: 'Stylus end from the edge', help: 'Column A from the left; column B is the mirror from the right.' },
  { k: 'zoneStartMm', label: 'Zone start along the pen', help: 'From the stylus end to where the long barrel begins (past the clip band).' },
  { k: 'zoneLenMm', label: 'Zone length', help: 'The long barrel, clip band to the double rings.' },
  { k: 'zoneHMm', label: 'Band height', help: 'How much of the barrel’s top prints cleanly; ~7 of a 10 mm pen.' },
];

function DivinityPensTiffExport({ s, up, hasContent }: { s: StepSettings; up: (patch: StepSettings) => void; hasContent: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const dpi = s.tiffDpi ?? 300;
  async function download() {
    setBusy(true); setErr('');
    try {
      const { divinityPensTiff } = await import('@/lib/imposition-toolkit/pens');
      const { downloadFile } = await import('@/lib/imposition-toolkit/impose');
      const img = s.image as { bytes?: Uint8Array; name?: string } | null;
      const tiff = await divinityPensTiff({
        jig: s.jig ?? {}, text: s.text ?? '', perPen: !!s.perPen, font: s.font ?? 'Helvetica-Bold',
        color: s.color ?? '#ffffff', sizePt: s.sizePt ?? 0,
        image: img?.bytes ? { bytes: img.bytes, name: img.name } : null,
        imagePos: s.imagePos ?? 'left', imageFrac: s.imageFrac ?? 0.3,
        readToward: s.readToward ?? 'tip', align: s.align ?? 'center', turnB: s.turnB !== false,
        whiteUnder: s.whiteUnder !== false, varnish: s.varnish !== false, testGrid: !!s.testGrid,
        bed: s.bed ?? null, dpi, chokePx: s.chokePx ?? 2,
      });
      downloadFile(tiff, 'divinity-pens.tif', 'image/tiff');
    } catch (e) { setErr(e instanceof Error ? e.message : 'TIFF export failed.'); }
    finally { setBusy(false); }
  }
  return (
    <Section label="// TIFF FOR THE FLATBED" help="The same file the box uses: uncompressed, interleaved 8-bit RGB with the transparency and the W1 (white) and V1 (varnish) spot channels after it, Photoshop polarity (black = ink). W1 and V1 follow the ink exactly — an empty zone gets nothing.">
      <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
        <span className="pe-label-sm" style={{ width: 60 }}>Resolution</span>
        <select className="pe-select" value={dpi} onChange={(e) => up({ tiffDpi: Number(e.target.value) })} style={{ width: 130 }}>
          {[300, 450, 600].map((d) => <option key={d} value={d}>{d} dpi</option>)}
        </select>
        <span className="pe-label-sm">White choke</span>
        <input className="pe-input" type="number" min={0} max={6} value={s.chokePx ?? 2} onChange={(e) => up({ chokePx: Math.max(0, Math.min(6, Number(e.target.value) || 0)) })} style={{ width: 60 }} />
        <span className="pe-label-sm">px</span>
      </div>
      <Check icon="droplet" label="Gloss varnish (V1)" sub="Over every mark, unchoked — the sealant" checked={s.varnish !== false} onChange={(v) => up({ varnish: v })} />
      <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
        <button className="pe-btn" onClick={download} disabled={busy || !hasContent}>{busy ? 'Rendering…' : 'Download TIFF'}</button>
        {err ? <span className="pe-note" style={{ margin: 0, color: '#c0392b' }}>{err}</span> : null}
      </div>
      <div className="pe-note" style={{ marginTop: 8 }}>
        The PDF download is the layout for checking; <b>this TIFF is what goes to the X600</b>. W1 is choked {s.chokePx ?? 2} px inside the glyphs so a hair of misregistration never shows a white edge; V1 is not choked.
      </div>
    </Section>
  );
}

function DivinityPensPanel(p: PanelProps) {
  const { s, up, onLoadSource, sourceBytes } = p;
  const [geo, setGeo] = useState<typeof import('@/lib/imposition-toolkit/fit/divinity-pens') | null>(null);
  useEffect(() => { import('@/lib/imposition-toolkit/fit/divinity-pens').then(setGeo).catch(() => setGeo(null)); }, []);
  const jig = (s.jig ?? {}) as Record<string, number>;
  const spec = geo ? { ...geo.PEN_JIG_DEFAULTS, ...jig } : null;
  const problems = geo && spec ? geo.penJigProblems(spec) : [];
  const pens = geo && spec ? geo.penZones(spec).length : 50;
  const img = s.image as { name?: string; bytes?: Uint8Array } | null | undefined;
  const hasContent = !!(String(s.text ?? '').trim() || img?.bytes);
  // Self-arm: this tool builds from its own text and logo, not a working file.
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current || sourceBytes || !hasContent) return;
    armed.current = true;
    import('pdf-lib').then(async ({ PDFDocument }) => {
      const d = await PDFDocument.create(); d.addPage([330 * 72 / 25.4, 425 * 72 / 25.4]);
      onLoadSource?.(new Uint8Array(await d.save()), 'divinity-pens');
    }).catch(() => { armed.current = false; });
  }, [sourceBytes, hasContent, onLoadSource]);
  const pickLogo = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,application/pdf';
    inp.onchange = async () => {
      const f = inp.files?.[0]; if (!f) return;
      up({ image: { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } });
    };
    inp.click();
  };
  const setJig = (k: string, v: number) => up({ jig: { ...jig, [k]: v } });
  const hex = /^#[0-9a-f]{6}$/i.test(String(s.color ?? '')) ? String(s.color) : '#ffffff';
  const lineCount = String(s.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).length;
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The pen jig on the flatbed, 1:1: <b>{spec ? `${spec.jigWMm} × ${spec.jigLMm} mm` : '330 × 425 mm'}</b>, {pens} pens in two columns pointing at each other. Every pen&apos;s long barrel gets the same text and logo, in the color you pick, with a <b>W1</b> white under-base beneath it. Column B is turned 180° so it reads the same way along the pen.
      </div>
      <Section label="// TEXT" help="One line prints on every pen. Tick 'one line per pen' to give each pen its own: lines go to A1…A25 down column A, then B1…B25; a short list repeats.">
        <textarea className="pe-input" rows={s.perPen ? 6 : 2} value={s.text ?? ''} onChange={(e) => up({ text: e.target.value })}
          placeholder={s.perPen ? 'Ann\nBob\nCarla' : 'DIVINITY COMICS'} style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
        <Check icon="list" label="One line per pen" sub={s.perPen ? `${lineCount} line${lineCount === 1 ? '' : 's'} for ${pens} pens` : 'Off: the first line prints on every pen'}
          checked={!!s.perPen} onChange={(v) => up({ perPen: v })} />
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Font</span>
          <select className="pe-select" value={s.font ?? 'Helvetica-Bold'} onChange={(e) => up({ font: e.target.value })} style={{ flex: 1 }}>
            <option value="Helvetica-Bold">Helvetica Bold</option>
            <option value="Helvetica">Helvetica</option>
            <option value="Times-Bold">Times Bold</option>
            <option value="Times-Roman">Times</option>
            <option value="Courier-Bold">Courier Bold</option>
          </select>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Color</span>
          <input type="color" value={hex} onChange={(e) => up({ color: e.target.value })} style={{ width: 44, height: 30, padding: 0, border: '1px solid var(--pe-line)', borderRadius: 6, background: 'none' }} aria-label="Text color" />
          <input className="pe-input" value={s.color ?? '#ffffff'} onChange={(e) => up({ color: e.target.value })} style={{ width: 100 }} />
          <span className="pe-row" style={{ gap: 4 }}>
            {['#ffffff', '#000000', '#ff4f1f', '#ffd400', '#00b4e6', '#e6007e'].map((c) => (
              <button key={c} className="pe-chipbtn" title={c} onClick={() => up({ color: c })}
                style={{ width: 18, height: 18, padding: 0, borderRadius: 9, background: c, border: '1px solid var(--pe-line)' }} aria-label={`Use ${c}`} />
            ))}
          </span>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Size</span>
          <select className="pe-select" value={s.sizePt ? 'pt' : 'auto'} onChange={(e) => up({ sizePt: e.target.value === 'auto' ? 0 : 14 })} style={{ width: 130 }}>
            <option value="auto">Fit the zone</option>
            <option value="pt">Fixed</option>
          </select>
          {s.sizePt ? <><input className="pe-input" type="number" min={4} max={40} step={0.5} value={s.sizePt} onChange={(e) => up({ sizePt: Math.max(4, Number(e.target.value) || 14) })} style={{ width: 70 }} /><span className="pe-label-sm">pt</span></> : null}
        </div>
      </Section>
      <Section label="// LOGO" help="PNG, JPEG or a one-page PDF. A PNG's transparency shapes the white under-base; an opaque logo gets white under its whole box.">
        {img?.bytes
          ? <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}><span className="pe-note" style={{ margin: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>✓ {img.name}</span><button className="pe-chipbtn" onClick={pickLogo}>Replace</button><button className="pe-chipbtn" onClick={() => up({ image: null })}>Remove</button></div>
          : <button className="pe-btn" onClick={pickLogo}>Upload logo…</button>}
        {img?.bytes && (
          <>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label-sm" style={{ width: 60 }}>Place</span>
              <select className="pe-select" value={s.imagePos ?? 'left'} onChange={(e) => up({ imagePos: e.target.value })} style={{ width: 170 }}>
                <option value="left">Before the text</option>
                <option value="right">After the text</option>
                <option value="only">Logo only, no text</option>
              </select>
            </div>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label-sm" style={{ width: 60 }}>Width</span>
              <input type="range" min={10} max={90} value={Math.round((s.imageFrac ?? 0.3) * 100)} onChange={(e) => up({ imageFrac: Number(e.target.value) / 100 })} style={{ flex: 1 }} />
              <span className="pe-note" style={{ margin: 0, width: 80 }}>{Math.round((s.imageFrac ?? 0.3) * 100)}% of zone</span>
            </div>
          </>
        )}
      </Section>
      <Section label="// LAYOUT" help="Which way the text reads along the pen, and where it sits in the zone when it does not fill it.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Reads</span>
          <select className="pe-select" value={s.readToward ?? 'tip'} onChange={(e) => up({ readToward: e.target.value })} style={{ width: 170 }}>
            <option value="tip">Clip → tip</option>
            <option value="clip">Tip → clip</option>
          </select>
          <span className="pe-label-sm">Align</span>
          <select className="pe-select" value={s.align ?? 'center'} onChange={(e) => up({ align: e.target.value })} style={{ width: 110 }}>
            <option value="center">Center</option>
            <option value="left">Clip end</option>
            <option value="right">Tip end</option>
          </select>
        </div>
        <Check icon="rotate" label="Turn column B 180°" sub="Column B's pens point the other way (stylus at the right edge). Turned, every pen reads the same way along itself; it looks upside down on the sheet but not on the pen. Untick to lay all the text the same way on the sheet."
          checked={s.turnB !== false} onChange={(v) => up({ turnB: v })} />
        <Check icon="droplet" label="White under-base (W1)" sub="The same glyphs and logo in spot W1 beneath the color, so it reads on a dark barrel" checked={s.whiteUnder !== false} onChange={(v) => up({ whiteUnder: v })} />
        <Check icon="grid" label="Test grid" sub="Outline every zone and pen axis with its row number — print it on the jig (or a sheet laid on it) and read where the outlines land against the barrels" checked={!!s.testGrid} onChange={(v) => up({ testGrid: v })} />
      </Section>
      <DivinityPensTiffExport s={s} up={up} hasContent={hasContent} />
      <Section label="// JIG" help="Measured off the photos against a steel rule, so each figure is ±1 mm. Hone with the test grid: an outline that lands 1 mm toward the stylus on every pen means the zone start is 1 mm short, so add it here. Blank fields use the measured defaults.">
        {PEN_JIG_FIELDS.map((f) => (
          <div key={f.k} className="pe-row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }} title={f.help}>
            <span className="pe-label-sm" style={{ flex: 1 }}>{f.label}</span>
            <input className="pe-input" type="number" step={f.k === 'rows' || f.k === 'rowsPerHalf' ? 1 : 0.5}
              value={jig[f.k] ?? ''} placeholder={geo ? String(geo.PEN_JIG_DEFAULTS[f.k]) : ''}
              onChange={(e) => { const v = e.target.value; const next = { ...jig }; if (v === '') delete next[f.k]; else next[f.k] = Number(v); up({ jig: next }); }}
              style={{ width: 84 }} />
            <span className="pe-label-sm" style={{ width: 24 }}>{f.k === 'rows' || f.k === 'rowsPerHalf' ? '' : 'mm'}</span>
          </div>
        ))}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
          <span className="pe-label-sm" style={{ flex: 1 }}>Columns</span>
          <select className="pe-select" value={jig.cols ?? 2} onChange={(e) => setJig('cols', Number(e.target.value))} style={{ width: 84 }}>
            <option value={2}>2</option><option value={1}>1</option>
          </select>
          <span style={{ width: 24 }} />
        </div>
        {Object.keys(jig).length > 0 && <button className="pe-chipbtn" onClick={() => up({ jig: {} })}><Ic name="undo" size={12} /> Back to the measured figures</button>}
        {problems.length > 0 && <div className="pe-gang-warn" style={{ marginTop: 8 }}>{problems.map((m) => <div key={m}>⚠ {m}</div>)}</div>}
        <div style={{ marginTop: 10 }}>
          <Check icon="resize" label="Place the jig on a bed" sub="Page = the bed; the jig sits at the offset from its top-left corner" checked={!!s.bed} onChange={(v) => up({ bed: v ? { wMm: 600, hMm: 450, jigXMm: 0, jigYMm: 0 } : null })} />
          {s.bed && (
            <div className="pe-grid2" style={{ marginTop: 6 }}>
              {([['wMm', 'Bed width'], ['hMm', 'Bed height'], ['jigXMm', 'Jig X'], ['jigYMm', 'Jig Y']] as const).map(([k, label]) => (
                <div key={k} className="pe-field-col"><span className="pe-label-sm">{label} (mm)</span>
                  <input className="pe-input" type="number" step={0.5} value={(s.bed as Record<string, number>)[k] ?? 0} onChange={(e) => up({ bed: { ...(s.bed as Record<string, number>), [k]: Number(e.target.value) || 0 } })} /></div>
              ))}
            </div>
          )}
        </div>
      </Section>
    </>
  );
}

/* ── Divinity Lighter Case ─────────────────────────────────────────────────── */
const LIGHTER_FIELDS: { k: keyof import('@/lib/imposition-toolkit/fit/divinity-lighters').LighterSpec; label: string; help: string; int?: boolean }[] = [
  { k: 'faceWMm', label: 'Face width', help: 'Across the case, edge to edge.' },
  { k: 'faceHMm', label: 'Face height', help: 'Down the case, edge to edge.' },
  { k: 'radiusMm', label: 'Corner radius', help: 'The art is clipped to it.' },
  { k: 'insetMm', label: 'Safe inset', help: 'How far inside the metal edge the print stops.' },
  { k: 'cols', label: 'Columns', help: 'Cases across the jig.', int: true },
  { k: 'rows', label: 'Rows', help: 'Cases down the jig.', int: true },
  { k: 'pitchXMm', label: 'Column pitch', help: 'Face left edge to the next face left edge.' },
  { k: 'pitchYMm', label: 'Row pitch', help: 'Face top edge to the next face top edge.' },
  { k: 'originXMm', label: 'First face from the left', help: 'Its left edge from the jig edge.' },
  { k: 'originYMm', label: 'First face from the top', help: 'Its top edge from the jig edge.' },
  { k: 'jigWMm', label: 'Jig width', help: 'The page.' },
  { k: 'jigLMm', label: 'Jig length', help: 'The page.' },
];

function DivinityLightersPanel(p: PanelProps) {
  const { s, up, onLoadSource, sourceBytes } = p;
  const [geo, setGeo] = useState<typeof import('@/lib/imposition-toolkit/fit/divinity-lighters') | null>(null);
  useEffect(() => { import('@/lib/imposition-toolkit/fit/divinity-lighters').then(setGeo).catch(() => setGeo(null)); }, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const sp = (s.spec ?? {}) as Record<string, number>;
  const spec = geo ? { ...geo.LIGHTER_DEFAULTS, ...sp } : null;
  const problems = geo && spec ? geo.lighterProblems(spec) : [];
  const faces = geo && spec ? geo.lighterFaces(spec).length : 1;
  const img = s.image as { name?: string; bytes?: Uint8Array } | null | undefined;
  const hasContent = !!(String(s.text ?? '').trim() || img?.bytes || s.fillColor);
  // Self-arm: this tool builds from its own art and text, not a working file.
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current || sourceBytes || !hasContent) return;
    armed.current = true;
    import('pdf-lib').then(async ({ PDFDocument }) => {
      const d = await PDFDocument.create(); d.addPage([81 * 72 / 25.4, 105 * 72 / 25.4]);
      onLoadSource?.(new Uint8Array(await d.save()), 'divinity-lighter-case');
    }).catch(() => { armed.current = false; });
  }, [sourceBytes, hasContent, onLoadSource]);
  const pickArt = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,application/pdf';
    inp.onchange = async () => {
      const f = inp.files?.[0]; if (!f) return;
      up({ image: { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } });
    };
    inp.click();
  };
  const hex = /^#[0-9a-f]{6}$/i.test(String(s.color ?? '')) ? String(s.color) : '#ffffff';
  const fillHex = /^#[0-9a-f]{6}$/i.test(String(s.fillColor ?? '')) ? String(s.fillColor) : '#000000';
  const lineCount = String(s.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).length;
  const dpi = s.tiffDpi ?? 300;
  async function download() {
    setBusy(true); setErr('');
    try {
      const { divinityLightersTiff } = await import('@/lib/imposition-toolkit/lighters');
      const { downloadFile } = await import('@/lib/imposition-toolkit/impose');
      const tiff = await divinityLightersTiff({
        spec: s.spec ?? {}, image: img?.bytes ? { bytes: img.bytes, name: img.name } : null,
        fit: s.fit === 'contain' ? 'contain' : 'cover', text: s.text ?? '', perFace: !!s.perFace,
        font: s.font ?? 'Helvetica-Bold', color: s.color ?? '#ffffff', sizePt: s.sizePt ?? 0,
        textPos: s.textPos ?? 'bottom', textVertical: !!s.textVertical, fillColor: s.fillColor ?? null,
        bed: s.bed ?? null, dpi, chokePx: s.chokePx ?? 3, varnish: s.varnish !== false, varnishFace: !!s.varnishFace,
      });
      downloadFile(tiff, 'divinity-lighter-case.tif', 'image/tiff');
    } catch (e) { setErr(e instanceof Error ? e.message : 'TIFF export failed.'); }
    finally { setBusy(false); }
  }
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The lighter-case jig on the flatbed, 1:1: <b>{spec ? `${spec.jigWMm} × ${spec.jigLMm} mm` : '81 × 105 mm'}</b>, {faces} case{faces === 1 ? '' : 's'}, each face <b>{spec ? `${spec.faceWMm} × ${spec.faceHMm} mm` : '61 × 85 mm'}</b> with {spec ? spec.radiusMm : 8} mm corners. The art is fitted to the face and clipped to its corners, the text goes over it, and the metal shows wherever there is no ink.
      </div>
      <Section label="// ART" help="PNG, JPEG or a one-page PDF, the same on every face. Cover fills the face and clips what hangs over; Contain shows the whole image inside it.">
        {img?.bytes
          ? <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}><span className="pe-note" style={{ margin: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>✓ {img.name}</span><button className="pe-chipbtn" onClick={pickArt}>Replace</button><button className="pe-chipbtn" onClick={() => up({ image: null })}>Remove</button></div>
          : <button className="pe-btn" onClick={pickArt}>Upload art…</button>}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Fit</span>
          <select className="pe-select" value={s.fit === 'contain' ? 'contain' : 'cover'} onChange={(e) => up({ fit: e.target.value })} style={{ width: 170 }}>
            <option value="cover">Cover the face</option>
            <option value="contain">Fit inside the face</option>
          </select>
        </div>
        <Check icon="droplet" label="Fill the face with a color" sub="A solid color under the art and text, edge to edge inside the inset" checked={!!s.fillColor} onChange={(v) => up({ fillColor: v ? '#000000' : null })} />
        {s.fillColor && (
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 4 }}>
            <span className="pe-label-sm" style={{ width: 60 }}>Fill</span>
            <input type="color" value={fillHex} onChange={(e) => up({ fillColor: e.target.value })} style={{ width: 44, height: 30, padding: 0, border: '1px solid var(--pe-line)', borderRadius: 6, background: 'none' }} aria-label="Fill color" />
            <input className="pe-input" value={s.fillColor ?? ''} onChange={(e) => up({ fillColor: e.target.value })} style={{ width: 100 }} />
          </div>
        )}
      </Section>
      <Section label="// TEXT" help="Lines stack on the face. Tick 'one line per case' to give each case its own: lines go to A1, A2, … across the first row, then B1 …; a short list repeats.">
        <textarea className="pe-input" rows={3} value={s.text ?? ''} onChange={(e) => up({ text: e.target.value })}
          placeholder={'DIVINITY\nCOMICS'} style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
        <Check icon="list" label="One line per case" sub={s.perFace ? `${lineCount} line${lineCount === 1 ? '' : 's'} for ${faces} case${faces === 1 ? '' : 's'}` : 'Off: every line prints on every case'}
          checked={!!s.perFace} onChange={(v) => up({ perFace: v })} />
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Font</span>
          <select className="pe-select" value={s.font ?? 'Helvetica-Bold'} onChange={(e) => up({ font: e.target.value })} style={{ flex: 1 }}>
            <option value="Helvetica-Bold">Helvetica Bold</option>
            <option value="Helvetica">Helvetica</option>
            <option value="Times-Bold">Times Bold</option>
            <option value="Times-Roman">Times</option>
            <option value="Courier-Bold">Courier Bold</option>
          </select>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Color</span>
          <input type="color" value={hex} onChange={(e) => up({ color: e.target.value })} style={{ width: 44, height: 30, padding: 0, border: '1px solid var(--pe-line)', borderRadius: 6, background: 'none' }} aria-label="Text color" />
          <input className="pe-input" value={s.color ?? '#ffffff'} onChange={(e) => up({ color: e.target.value })} style={{ width: 100 }} />
          <span className="pe-row" style={{ gap: 4 }}>
            {['#ffffff', '#000000', '#ff4f1f', '#ffd400', '#00b4e6', '#e6007e'].map((c) => (
              <button key={c} className="pe-chipbtn" title={c} onClick={() => up({ color: c })}
                style={{ width: 18, height: 18, padding: 0, borderRadius: 9, background: c, border: '1px solid var(--pe-line)' }} aria-label={`Use ${c}`} />
            ))}
          </span>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm" style={{ width: 60 }}>Size</span>
          <select className="pe-select" value={s.sizePt ? 'pt' : 'auto'} onChange={(e) => up({ sizePt: e.target.value === 'auto' ? 0 : 18 })} style={{ width: 130 }}>
            <option value="auto">Fit the face</option>
            <option value="pt">Fixed</option>
          </select>
          {s.sizePt ? <><input className="pe-input" type="number" min={4} max={120} step={0.5} value={s.sizePt} onChange={(e) => up({ sizePt: Math.max(4, Number(e.target.value) || 18) })} style={{ width: 70 }} /><span className="pe-label-sm">pt</span></> : null}
          <span className="pe-label-sm" style={{ marginLeft: 8 }}>Place</span>
          <select className="pe-select" value={s.textPos ?? 'bottom'} onChange={(e) => up({ textPos: e.target.value })} style={{ width: 110 }}>
            <option value="top">Top</option>
            <option value="middle">Middle</option>
            <option value="bottom">Bottom</option>
          </select>
        </div>
        <Check icon="rotate" label="Text up the long side" sub="Turned 90° to read from the bottom of the case to the top" checked={!!s.textVertical} onChange={(v) => up({ textVertical: v })} />
      </Section>
      <Section label="// PLATES" help="W1 is the white under everything, choked a few pixels inside the ink so a hair of misregistration never shows a white edge on the metal. V1 is the varnish over everything, never choked.">
        <Check icon="droplet" label="White under-base (W1)" sub="In the PDF too, as a real spot plate under every mark" checked={s.whiteUnder !== false} onChange={(v) => up({ whiteUnder: v })} />
        <Check icon="droplet" label="Gloss varnish (V1)" sub="Over every mark, unchoked — the top coat" checked={s.varnish !== false} onChange={(v) => up({ varnish: v })} />
        {s.varnish !== false && <Check icon="grid" label="Varnish the whole face" sub="One uniform coat over the full rounded face, bare metal included — not only where the ink is" checked={!!s.varnishFace} onChange={(v) => up({ varnishFace: v })} />}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label-sm">White choke</span>
          <input className="pe-input" type="number" min={0} max={8} value={s.chokePx ?? 3} onChange={(e) => up({ chokePx: Math.max(0, Math.min(8, Number(e.target.value) || 0)) })} style={{ width: 60 }} />
          <span className="pe-label-sm">px</span>
          <span className="pe-label-sm" style={{ marginLeft: 12 }}>Resolution</span>
          <select className="pe-select" value={dpi} onChange={(e) => up({ tiffDpi: Number(e.target.value) })} style={{ width: 120 }}>
            {[300, 450, 600].map((d) => <option key={d} value={d}>{d} dpi</option>)}
          </select>
        </div>
        <Check icon="grid" label="Test grid" sub="Outline every face and its inset with its label — print it on the jig and read where the outlines land against the metal" checked={!!s.testGrid} onChange={(v) => up({ testGrid: v })} />
      </Section>
      <Section label="// TIFF FOR THE FLATBED" help="One file, the same as the box: uncompressed, interleaved 8-bit RGB with the transparency and the W1 (white) and V1 (varnish) spot channels after it, Photoshop polarity (black = ink). Not mirrored — the case is printed face-up.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <button className="pe-btn" onClick={download} disabled={busy || !hasContent}>{busy ? 'Rendering…' : 'Download TIFF'}</button>
          {err ? <span className="pe-note" style={{ margin: 0, color: '#c0392b' }}>{err}</span> : null}
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>
          The PDF download is the layout for checking; <b>this TIFF is what goes to the X600</b>: white on the bottom, color, varnish on top.
        </div>
      </Section>
      <Section label="// JIG" help="Measured off the photo against a steel rule, so each figure is ±1 mm. Hone with the test grid: an outline that lands 1 mm left of the metal edge on every case means the first face is 1 mm too far left, so add it here. Blank fields use the measured defaults.">
        {LIGHTER_FIELDS.map((f) => (
          <div key={f.k} className="pe-row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }} title={f.help}>
            <span className="pe-label-sm" style={{ flex: 1 }}>{f.label}</span>
            <input className="pe-input" type="number" step={f.int ? 1 : 0.5} min={f.int ? 1 : undefined}
              value={sp[f.k] ?? ''} placeholder={geo ? String(geo.LIGHTER_DEFAULTS[f.k]) : ''}
              onChange={(e) => { const v = e.target.value; const next = { ...sp }; if (v === '') delete next[f.k]; else next[f.k] = Number(v); up({ spec: next }); }}
              style={{ width: 84 }} />
            <span className="pe-label-sm" style={{ width: 24 }}>{f.int ? '' : 'mm'}</span>
          </div>
        ))}
        {Object.keys(sp).length > 0 && <button className="pe-chipbtn" onClick={() => up({ spec: {} })}><Ic name="undo" size={12} /> Back to the measured figures</button>}
        {problems.length > 0 && <div className="pe-gang-warn" style={{ marginTop: 8 }}>{problems.map((m) => <div key={m}>⚠ {m}</div>)}</div>}
        <div style={{ marginTop: 10 }}>
          <Check icon="resize" label="Place the jig on a bed" sub="Page = the bed; the jig sits at the offset from its top-left corner" checked={!!s.bed} onChange={(v) => up({ bed: v ? { wMm: 600, hMm: 450, jigXMm: 0, jigYMm: 0 } : null })} />
          {s.bed && (
            <div className="pe-grid2" style={{ marginTop: 6 }}>
              {([['wMm', 'Bed width'], ['hMm', 'Bed height'], ['jigXMm', 'Jig X'], ['jigYMm', 'Jig Y']] as const).map(([k, label]) => (
                <div key={k} className="pe-field-col"><span className="pe-label-sm">{label} (mm)</span>
                  <input className="pe-input" type="number" step={0.5} value={(s.bed as Record<string, number>)[k] ?? 0} onChange={(e) => up({ bed: { ...(s.bed as Record<string, number>), [k]: Number(e.target.value) || 0 } })} /></div>
              ))}
            </div>
          )}
        </div>
      </Section>
    </>
  );
}

/* ── Replace Pages ─────────────────────────────────────────────────────────── */
type ReplaceRow = { page: number; file: Uint8Array | null; fileName: string; filePages: number; srcPage: number; whole: boolean };

function ReplacePagesPanel({ s, up, pageCount = 0 }: PanelProps) {
  const rows = (Array.isArray(s.items) && s.items.length ? s.items : [{ page: 1, file: null, fileName: '', filePages: 0, srcPage: 1, whole: false }]) as ReplaceRow[];
  const setRow = (i: number, patch: Partial<ReplaceRow>) => up({ items: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const pick = (i: number) => pickPdf(async (bytes, name) => {
    let filePages = 0;
    try { const { PDFDocument } = await import('pdf-lib'); filePages = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount(); } catch { filePages = 0; }
    setRow(i, { file: bytes, fileName: name, filePages, srcPage: 1 });
  });
  const ready = rows.filter((r) => r.file?.length).length;
  const beyond = pageCount ? rows.filter((r) => r.file?.length && r.page > pageCount).map((r) => r.page) : [];
  const dup = rows.map((r) => r.page).filter((p, i, a) => a.indexOf(p) !== i);
  return (
    <>
      <Section label="// REPLACEMENTS" help="Pick the page of the working document, then the PDF that replaces it. The upload's first page goes in unless you choose another, or all of its pages in that one slot. Add a row for every page you want swapped.">
        {rows.map((r, i) => (
          <div key={i} className="pe-card" style={{ padding: 10, marginBottom: 8, border: '1px solid var(--pe-line)', borderRadius: 8 }}>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
              <span className="pe-label-sm" style={{ width: 70 }}>Replace page</span>
              {pageCount > 0
                ? <select className="pe-select" value={Math.min(Math.max(1, r.page), Math.max(pageCount, r.page))} onChange={(e) => setRow(i, { page: Number(e.target.value) })} style={{ width: 90 }}>
                    {Array.from({ length: pageCount }, (_, k) => <option key={k + 1} value={k + 1}>{k + 1}</option>)}
                    {r.page > pageCount && <option value={r.page}>{r.page}</option>}
                  </select>
                : <input className="pe-input" type="number" min={1} value={r.page} onChange={(e) => setRow(i, { page: Math.max(1, Math.round(Number(e.target.value) || 1)) })} style={{ width: 90 }} />}
              <span style={{ flex: 1 }} />
              {rows.length > 1 && <button className="pe-iconbtn" aria-label="Remove this replacement" title="Remove" onClick={() => up({ items: rows.filter((_, j) => j !== i) })}><Ic name="close" size={14} /></button>}
            </div>
            <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
              <span className="pe-label-sm" style={{ width: 70 }}>With</span>
              <button className="pe-chipbtn" onClick={() => pick(i)} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <Ic name="upload" size={14} /> {r.fileName || 'Choose PDF'}
              </button>
            </div>
            {r.file?.length ? (
              <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                <span className="pe-label-sm" style={{ width: 70 }}>Its page</span>
                <select className="pe-select" value={r.whole ? 'all' : String(Math.min(Math.max(1, r.srcPage || 1), Math.max(1, r.filePages || 1)))}
                  onChange={(e) => e.target.value === 'all' ? setRow(i, { whole: true }) : setRow(i, { whole: false, srcPage: Number(e.target.value) })} style={{ width: 150 }}>
                  {Array.from({ length: Math.max(1, r.filePages || 1) }, (_, k) => <option key={k + 1} value={k + 1}>{k + 1}{r.filePages ? ` of ${r.filePages}` : ''}</option>)}
                  {r.filePages > 1 && <option value="all">All {r.filePages} pages</option>}
                </select>
              </div>
            ) : null}
          </div>
        ))}
        <button className="pe-chipbtn" onClick={() => up({ items: [...rows, { page: Math.min(pageCount || 9999, (rows[rows.length - 1]?.page ?? 0) + 1), file: null, fileName: '', filePages: 0, srcPage: 1, whole: false }] })}>
          <Ic name="addstep" size={14} /> Add another page
        </button>
        {dup.length > 0 && <div className="pe-gang-warn" style={{ marginTop: 8 }}>⚠ Page {[...new Set(dup)].join(', ')} is listed more than once — the last row wins.</div>}
        {beyond.length > 0 && <div className="pe-gang-warn" style={{ marginTop: 8 }}>⚠ This document has {pageCount} page{pageCount === 1 ? '' : 's'}; page {[...new Set(beyond)].join(', ')} will be left alone.</div>}
        <div className="pe-note" style={{ marginTop: 8 }}>
          {ready ? <>{ready} page{ready === 1 ? '' : 's'} will be replaced. </> : <>Choose a PDF for each row. </>}
          The replacement comes in at its own page size; everything else keeps its order and boxes.
        </div>
      </Section>
      <Section label="// BULK" help="Run the same swaps over many files.">
        <div className="pe-note">
          These rows are the step&apos;s settings, so <b>Batch Process</b> applies them to every file you drop in — page 3 of each gets this page 3, and so on. A file that does not have one of the pages is left as it is there.
        </div>
      </Section>
    </>
  );
}

/* ── Art Print to TC ──────────────────────────────────────────────────────── */
function ArtPrintToCardPanel({ s, up, unit, onUnit, pageCount = 0 }: PanelProps) {
  const fit: string = s.fit ?? 'cover';
  const cw = s.cardWIn ?? 2.5, ch = s.cardHIn ?? 3.5, b = s.bleedIn ?? 0.125;
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Cuts the <b>{s.artWIn ?? 11} × {s.artHIn ?? 17}&quot;</b> art out of its canvas and makes it a <b>{cw} × {ch}&quot;</b> trading card with a {b}&quot; bleed. Every page of the file becomes one card{pageCount ? ` — ${pageCount} here` : ''}.
      </div>
      <Section label="// ART ON THE CANVAS" help="Where the art sits on the print. A print that carries a TrimBox (the Art Prints tool writes one) is cut at it; otherwise a box of this size centred on the page is cut out. The canvas, its margins and its cut marks never come through.">
        <div className="pe-row"><span className="pe-label pe-w96">Art width</span><NumIn valueIn={s.artWIn ?? 11} unit={unit} onIn={(v) => up({ artWIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Art height</span><NumIn valueIn={s.artHIn ?? 17} unit={unit} onIn={(v) => up({ artHIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
          {([[11, 17, '11 × 17'], [6.63, 10.25, 'Comic 6.63 × 10.25'], [8.5, 11, '8.5 × 11']] as [number, number, string][]).map(([w, h, l]) => (
            <button key={l} className="pe-btn" style={pickStyle(Math.abs((s.artWIn ?? 11) - w) < 0.01 && Math.abs((s.artHIn ?? 17) - h) < 0.01)} onClick={() => up({ artWIn: w, artHIn: h })}>{l}</button>
          ))}
        </div>
      </Section>
      <Section label="// CARD" help="The finished card and its bleed. The output page is card + bleed all round, with the card written as the TrimBox so the card tools take it as the cell.">
        <div className="pe-row"><span className="pe-label pe-w96">Card width</span><NumIn valueIn={cw} unit={unit} onIn={(v) => up({ cardWIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Card height</span><NumIn valueIn={ch} unit={unit} onIn={(v) => up({ cardHIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Bleed</span><NumIn valueIn={b} unit={unit} onIn={(v) => up({ bleedIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
          {([[2.5, 3.5, 'Trading 2.5 × 3.5'], [3.5, 2.5, 'Landscape 3.5 × 2.5'], [2.48, 3.46, '63 × 88 mm']] as [number, number, string][]).map(([w, h, l]) => (
            <button key={l} className="pe-btn" style={pickStyle(Math.abs(cw - w) < 0.01 && Math.abs(ch - h) < 0.01)} onClick={() => up({ cardWIn: w, cardHIn: h })}>{l}</button>
          ))}
        </div>
        <div className="pe-note" style={{ marginTop: 6 }}>Output page {(cw + 2 * b).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} × {(ch + 2 * b).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}&quot;, trim {cw} × {ch}&quot;.</div>
      </Section>
      <Section label="// FIT" help="An 11 × 17 is taller than a 2.5 × 3.5 card. Fill scales it to cover the card and its bleed, trimming a little off the long ends evenly, so the bleed is real art. Contain keeps the whole print inside the card with the card's own margins. Stretch fills the box exactly.">
        <Radio label="Fill the card" sub="Cover the card + bleed; the long ends are cropped evenly" on={fit === 'cover'} onSelect={() => up({ fit: 'cover' })} />
        <Radio label="Keep the whole print" sub="Contained inside the card; margins where it does not fill" on={fit === 'contain'} onSelect={() => up({ fit: 'contain' })} />
        <Radio label="Stretch" sub="Fills the box exactly, proportions change" on={fit === 'stretch'} onSelect={() => up({ fit: 'stretch' })} />
        <Check label="Turn the art to suit the card" sub="A landscape print goes on a portrait card turned 90°" checked={s.autoRotate !== false} onChange={(v) => up({ autoRotate: v })} />
      </Section>
    </>
  );
}

/* ── Divinity Calendar ─────────────────────────────────────────────────────── */
function DivinityCalendarPanel({ s, up, sourceBytes, pageCount = 0, unit, onUnit }: PanelProps) {
  const [rep, setRep] = useState<{ sheets: number; padded: number; pages: number; coverPages: number[]; problems: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const cover = s.cover as { name?: string; bytes?: Uint8Array; pages?: number } | null | undefined;
  const fiery = s.mode !== 'flat';
  const coverFrom: string = s.coverFrom ?? 'file4';
  const hasCover = coverFrom === 'file4' || coverFrom === 'file2' ? !!rep?.coverPages.length : coverFrom === 'upload' ? !!cover?.bytes : false;
  const sig = `${s.mode}|${coverFrom}|${s.trimWIn}|${s.trimHIn}|${s.bleedIn}|${s.sheet}|${s.flip}|${cover?.bytes?.length ?? 0}`;
  useEffect(() => {
    if (!sourceBytes) { setRep(null); return; }
    let dead = false;
    import('@/lib/imposition-toolkit/divinity-calendar')
      .then((m) => m.imposeDivinityCalendar(sourceBytes.slice(), { ...calendarOpts(s, true), addMarks: false }))
      .then((r) => { if (!dead) setRep({ sheets: r.sheets, padded: r.padded, pages: r.pages, coverPages: r.coverPages, problems: r.problems }); })
      .catch(() => { if (!dead) setRep(null); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount, sig]);
  const pickCover = () => pickPdf(async (bytes, name) => {
    let pages = 0;
    try { const { PDFDocument } = await import('pdf-lib'); pages = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount(); } catch { pages = 0; }
    up({ cover: { name, bytes, pages } });
  });
  async function downloadCover() {
    if (!sourceBytes || !hasCover) return;
    setBusy(true); setErr('');
    try {
      const [{ imposeDivinityCalendar }, { downloadFile }] = await Promise.all([
        import('@/lib/imposition-toolkit/divinity-calendar'), import('@/lib/imposition-toolkit/impose')]);
      const r = await imposeDivinityCalendar(sourceBytes.slice(), calendarOpts(s, true));
      if (!r.cover) throw new Error('The cover could not be built.');
      downloadFile(r.cover, 'divinity-calendar-cover.pdf', 'application/pdf');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Cover export failed.'); }
    finally { setBusy(false); }
  }
  async function downloadBoth() {
    if (!sourceBytes) return;
    setBusy(true); setErr('');
    try {
      const [{ imposeDivinityCalendar }, { downloadFile }, { zipStore }] = await Promise.all([
        import('@/lib/imposition-toolkit/divinity-calendar'), import('@/lib/imposition-toolkit/impose'), import('@/lib/imposition-toolkit/zip')]);
      const r = await imposeDivinityCalendar(sourceBytes.slice(), calendarOpts(s, true));
      const files = [{ name: 'divinity-calendar-interior.pdf', bytes: r.interior }];
      if (r.cover) files.unshift({ name: 'divinity-calendar-cover.pdf', bytes: r.cover });
      downloadFile(zipStore(files), 'divinity-calendar.zip', 'application/zip');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Export failed.'); }
    finally { setBusy(false); }
  }
  const coverPages = cover?.pages ?? 0;
  const coverHow = coverPages >= 4 ? 'front, inside front, inside back, back' : coverPages === 3 ? 'front, inside front, inside back; back blank'
    : coverPages === 2 ? 'front + back; insides blank' : coverPages === 1 ? 'front only' : '';
  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        A wall calendar that hangs from its fold: <b>{s.trimWIn ?? 10.25} × {s.trimHIn ?? 8.5}&quot;</b> landscape pages, saddle-stitched along the TOP edge. The file is <b>one PDF, covers included, every page spun 90° to the left</b> (sideways, the calendar&apos;s top on the left), in reading order.
      </div>
      <Section label="// OUTPUT" help="Fiery: like the Fiery Booklet tool — single pages in order, only the spine-side bleed trimmed (left edge of odd pages, right of even — the spun pages run as an ordinary left-bound booklet and the book is turned to hang), and the booklet maker folds, turns and pads. Flat: the 10.25 × 17 leaves are imposed here for a press that does not.">
        <Radio label="Fiery single pages" sub="Spine bleed trimmed; the booklet maker folds" on={fiery} onSelect={() => up({ mode: 'fiery' })} />
        <Radio label="Imposed leaves" sub="10.25 × 17 flats on a press sheet" on={!fiery} onSelect={() => up({ mode: 'flat' })} />
        {fiery ? <div className="pe-note" style={{ marginTop: 6 }}>Run the pages through the booklet maker as a normal <b>left-bound</b> saddle booklet of {s.trimHIn ?? 8.5} × {s.trimWIn ?? 10.25}&quot; portrait pages; it pads to a multiple of 4 itself. A page that arrives upright is spun left here.</div> : null}
      </Section>
      <Section label="// COVER PAGES" help="Which pages of the file are the cover. First 2 + last 2 = front, inside front, inside back, back. First + last = front and back with blank insides. Or a separate 4-page upload.">
        <Radio label="First 2 + last 2 pages of this file" sub="Front, inside front, inside back, back" on={coverFrom === 'file4'} onSelect={() => up({ coverFrom: 'file4' })} />
        <Radio label="First + last page" sub="Front and back; insides blank" on={coverFrom === 'file2'} onSelect={() => up({ coverFrom: 'file2' })} />
        <Radio label="Separate cover upload" on={coverFrom === 'upload'} onSelect={() => up({ coverFrom: 'upload' })} />
        <Radio label="No cover" sub="Every page is interior" on={coverFrom === 'none'} onSelect={() => up({ coverFrom: 'none' })} />
      </Section>
      <Section label="// INTERIOR" help={fiery ? "What is left after the cover pages, in reading order, passed through at its own size with the spine bleed cut off each page. The booklet maker pads to a multiple of 4." : "What is left after the cover pages, in reading order. Padded to a multiple of 4 with blanks at the end. Each page's trim is centred on its panel at 1:1 — never rescaled."}>
        {!sourceBytes ? <div className="pe-note">Load the calendar PDF to see the sheet count.</div>
          : rep ? <div className="pe-note">{rep.coverPages.length ? <>Cover: pages <b>{rep.coverPages.join(', ')}</b>. </> : null}<b>{rep.pages} interior page{rep.pages === 1 ? '' : 's'} → {rep.sheets} sheet{rep.sheets === 1 ? '' : 's'}</b>{rep.padded !== rep.pages ? ` (${rep.padded} with ${fiery ? "the booklet maker's" : ''} blanks)` : ''}, {rep.sheets * 2} press sides.</div>
          : <div className="pe-note">Reading…</div>}
        {rep?.problems.length ? <div className="pe-gang-warn" style={{ marginTop: 6 }}>{rep.problems.map((m) => <div key={m}>⚠ {m}</div>)}</div> : null}
      </Section>
      <Section label="// COVER PDF" help="The cover is its own PDF on heavier stock: always 4 single pages (front, inside front, inside back, back) so it runs as a one-sheet booklet. With a separate upload: 4 pages; 2 = front and back with blank insides; 1 = the front only.">
        {coverFrom === 'upload' ? (cover?.bytes
          ? <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}><span className="pe-note" style={{ margin: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>✓ {cover.name} · {coverPages} page{coverPages === 1 ? '' : 's'}: {coverHow}</span><button className="pe-chipbtn" onClick={pickCover}>Replace</button><button className="pe-chipbtn" onClick={() => up({ cover: null })}>Remove</button></div>
          : <button className="pe-btn" onClick={pickCover}>Upload cover PDF…</button>) : null}
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 10 }}>
          <button className="pe-btn" onClick={downloadCover} disabled={busy || !sourceBytes || !hasCover}>{busy ? 'Building…' : 'Download cover PDF'}</button>
          <button className="pe-btn" onClick={downloadBoth} disabled={busy || !sourceBytes}>{busy ? 'Building…' : 'Download both (zip)'}</button>
        </div>
        {err ? <div className="pe-note" style={{ color: '#c0392b' }}>{err}</div> : null}
        <div className="pe-note" style={{ marginTop: 8 }}>The main Download button gives the <b>interior</b> (the cover pages taken out); the cover is built here from the same settings.</div>
      </Section>
      <Section label="// PAGE &amp; SHEET" help={fiery ? "The finished page and its bleed. The bleed is read off each page's TrimBox when it has one; this figure is used when it does not." : "The finished page, its bleed, and the press sheet the leaf is centred on. A 10.25 × 17 leaf with bleed needs 12 × 18 — on 11 × 17 the bleed and marks are clipped."}>
        <div className="pe-row"><span className="pe-label pe-w96">Page width</span><NumIn valueIn={s.trimWIn ?? 10.25} unit={unit} onIn={(v) => up({ trimWIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Page height</span><NumIn valueIn={s.trimHIn ?? 8.5} unit={unit} onIn={(v) => up({ trimHIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        <div className="pe-row"><span className="pe-label pe-w96">Bleed</span><NumIn valueIn={s.bleedIn ?? 0.125} unit={unit} onIn={(v) => up({ bleedIn: v })} /><UnitSel unit={unit} onChange={onUnit} /></div>
        {fiery ? null : <>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
          <span className="pe-label pe-w96">Press sheet</span>
          <select className="pe-select" value={s.sheet ?? '12x18'} onChange={(e) => up({ sheet: e.target.value })} style={{ width: 200 }}>
            <option value="12x18">12 × 18</option>
            <option value="13x19">13 × 19</option>
            <option value="11x17">11 × 17 (bleed clipped)</option>
            <option value="flat">Leaf + bleed only</option>
          </select>
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
          <span className="pe-label pe-w96">Duplex flip</span>
          <select className="pe-select" value={s.flip ?? 'long'} onChange={(e) => up({ flip: e.target.value })} style={{ width: 200 }}>
            <option value="long">Long edge</option>
            <option value="short">Short edge</option>
          </select>
        </div>
        <div className="pe-note" style={{ marginTop: 6 }}>Backs are laid for the flip the press makes. Long edge: both back panels turned 180°. Short edge: both upright. Get it wrong and every other page hangs upside down.</div>
        </>}
      </Section>
      {fiery ? null : <Section label="// MARKS" help="Crop marks at the leaf's corners and dashed fold ticks at the fold, all outside the bleed.">
        <Check icon="crop" label="Crop marks" checked={s.addMarks !== false} onChange={(v) => up({ addMarks: v })} />
        <Check icon="registration" label="Fold ticks" sub="Dashed, at the fold line, both sides" checked={s.foldTicks !== false} onChange={(v) => up({ foldTicks: v })} />
      </Section>}
    </>
  );
}

function MediaFixPanel({ s, up, sourceBytes, pageSizes = [], pageCount = 0 }: PanelProps) {
  const mw = s.mediaWIn ?? 11, mh = s.mediaHIn ?? 17;
  /* The file's RAW boxes. A tool that places a page has to agree with the viewer
     about how big that page IS; when it does not, these numbers are the only
     thing that says why. Shown so a screenshot of this panel is evidence. */
  const [raw, setRaw] = useState<import('@/lib/imposition-toolkit/pdf-finish').RepairReport | null>(null);
  useEffect(() => {
    if (!sourceBytes) { setRaw(null); return; }
    let dead = false;
    import('@/lib/imposition-toolkit/pdf-finish')
      .then(({ inspectPdfForRepair }) => inspectPdfForRepair(sourceBytes.slice()))
      .then((r) => { if (!dead) setRaw(r); })
      .catch(() => { if (!dead) setRaw(null); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBytes, pageCount]);
  const MEDIA: [number, number, string][] = [
    [11, 17, '11 × 17'], [12, 18, '12 × 18'], [13, 19, '13 × 19'],
    [12.6, 17.72, 'SRA3'], [8.5, 11, '8.5 × 11'], [8.5, 14, '8.5 × 14'],
  ];
  const EPS = 0.01;

  /* Work out what happens to each page, here, from the page sizes the editor
     already has — so the answer is on screen before anything is exported. */
  const rows = pageSizes.map((p) => {
    const aw = p.wPt / 72, ah = p.hPt / 72;
    const fits = (w: number, h: number) => aw <= w + EPS && ah <= h + EPS;
    const slack = (w: number, h: number) => Math.min(w - aw, h - ah);
    let turnSheet = false;
    if (s.orient === 'portrait') turnSheet = mw > mh;
    else if (s.orient === 'landscape') turnSheet = mh > mw;
    else if (!fits(mw, mh)) turnSheet = fits(mh, mw) || slack(mh, mw) > slack(mw, mh);
    const shW = turnSheet ? mh : mw, shH = turnSheet ? mw : mh;
    const turnArt = !!s.rotateArt && !fits(shW, shH) && ah <= shW + EPS && aw <= shH + EPS;
    const pw = turnArt ? ah : aw, ph = turnArt ? aw : ah;
    const over = pw > shW + EPS || ph > shH + EPS;
    return { aw, ah, shW, shH, turnArt, over, pw, ph };
  });
  const oversize = rows.filter((r) => r.over).length;
  const first = rows[0];

  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The artwork is <b>never re-imposed and never re-scaled</b> — it keeps its exact
        size and gains the paper around it. Drop finished files in, pick the sheet
        that&apos;s in the tray, take them back out with the same name.
      </div>

      <Section label="// MEDIA" help="The sheet loaded on the press. This becomes the PDF's page size, so the RIP has nothing left to decide.">
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {MEDIA.map(([w, h, label]) => (
            <button key={label} className="pe-btn"
              style={pickStyle(Math.abs(mw - w) < EPS && Math.abs(mh - h) < EPS)}
              onClick={() => up({ mediaWIn: w, mediaHIn: h })}>{label}</button>
          ))}
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span className="pe-label" style={{ flex: 1 }}>Sheet size<span className="pe-label-sm"> · inches</span></span>
          <input className="pe-input" type="number" step={0.25} value={mw} style={{ width: 80 }}
            onChange={(e) => up({ mediaWIn: Number(e.target.value) })} />
          <span className="pe-label-sm">×</span>
          <input className="pe-input" type="number" step={0.25} value={mh} style={{ width: 80 }}
            onChange={(e) => up({ mediaHIn: Number(e.target.value) })} />
        </div>
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          {([['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']] as const).map(([v, label]) => (
            <button key={v} className="pe-btn" style={pickStyle((s.orient ?? 'auto') === v)}
              onClick={() => up({ orient: v })}>{label}</button>
          ))}
        </div>
        <div className="pe-note" style={{ marginTop: 8 }}>
          <b>Auto</b> describes the sheet whichever way round the job fits — 11×17 and
          17×11 are one piece of paper fed the other direction, so this costs nothing
          and never turns your artwork.
        </div>
      </Section>

      <Section label="// PLACEMENT" help="Where the job sits on the sheet, and what to do when it doesn't fit.">
        <div className="pe-row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="pe-label" style={{ width: 76 }}>Across</span>
          {([['left', 'Left'], ['center', 'Center'], ['right', 'Right']] as const).map(([v, l]) => (
            <button key={v} className="pe-chipbtn" style={pickStyle((s.alignX ?? 'center') === v)} onClick={() => up({ alignX: v })}>{l}</button>
          ))}
        </div>
        <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 6 }}>
          <span className="pe-label" style={{ width: 76 }}>Down</span>
          {([['bottom', 'Bottom'], ['center', 'Center'], ['top', 'Top']] as const).map(([v, l]) => (
            <button key={v} className="pe-chipbtn" style={pickStyle((s.alignY ?? 'center') === v)} onClick={() => up({ alignY: v })}>{l}</button>
          ))}
        </div>
        <Check icon="rotate" label="Turn the artwork 90° if that's the only way it fits"
          sub="Off by default — turning the sheet is free, turning the art changes how the job feeds"
          checked={!!s.rotateArt} onChange={(v) => up({ rotateArt: v })} />
        <Check icon="resize" label="Shrink an oversized page to fit"
          sub="Off by default. A cover that comes back at 96% is a reprint — leave this off and an overhang shows itself instead"
          checked={!!s.shrinkOversize} onChange={(v) => up({ shrinkOversize: v })} />
        <Check icon="crop" label="Center the artwork, ignoring blank space"
          sub="Leave OFF for full-bleed work — a cover wrap IS its page. Only for a file whose page box is bigger than the job drawn on it"
          checked={!!s.centerArt} onChange={(v) => up({ centerArt: v })} />
      </Section>

      <Section label="// WHAT YOU'LL GET" help="Measured from the loaded file's real page sizes, before anything is exported.">
        {!sourceBytes && <div className="pe-note">Add a PDF to see where it lands.</div>}
        {sourceBytes && !rows.length && <div className="pe-note">Reading page sizes…</div>}
        {first && (
          <div className="pe-note" style={{ lineHeight: 1.7 }}>
            <div>Artwork <b>{first.aw.toFixed(3)} × {first.ah.toFixed(3)}&quot;</b> ({(first.aw * 25.4).toFixed(1)} × {(first.ah * 25.4).toFixed(1)} mm){pageCount > 1 ? ` — page 1 of ${pageCount}` : ''}</div>
            <div>Sheet <b>{first.shW} × {first.shH}&quot;</b>{first.shW !== mw ? ' (turned)' : ''}</div>
            <div>Margin <b>{((first.shW - first.pw) / 2).toFixed(3)}&quot;</b> each side, <b>{((first.shH - first.ph) / 2).toFixed(3)}&quot;</b> top and bottom</div>
            {first.turnArt && <div>Artwork turned 90° to fit.</div>}
          </div>
        )}
        {raw?.rawPt && (() => {
          const r = raw.rawPt!;
          const inch = (b: number[]) => `${((b[2]! - b[0]!) / 72).toFixed(3)} × ${((b[3]! - b[1]!) / 72).toFixed(3)}"`;
          const odd = r.rotate !== 0 || r.userUnit !== 1
            || (r.crop ? Math.abs((r.crop[2]! - r.crop[0]!) - (r.media[2]! - r.media[0]!)) > 0.5 : false);
          return (
            <div className="pe-note pe-mono" style={{ marginTop: 10, lineHeight: 1.6, fontSize: 11 }}>
              <div style={{ fontWeight: 700 }}>FILE AS READ · page 1</div>
              <div>MediaBox {inch(r.media)}</div>
              <div>CropBox&nbsp; {r.crop ? inch(r.crop) : '— none —'}</div>
              <div>/Rotate {r.rotate}°{r.userUnit !== 1 ? ` · UserUnit ${r.userUnit}` : ''}</div>
              {odd && <div style={{ color: '#f59e0b' }}>↑ this file&apos;s boxes disagree — that is what to send me</div>}
            </div>
          );
        })()}
        {oversize > 0 && (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>
            ⚠ {oversize === rows.length ? 'The artwork is' : `${oversize} of ${rows.length} pages are`} bigger
            than this sheet and will hang off the edge. Pick a larger sheet, or turn the artwork —
            {s.shrinkOversize ? ' shrinking is on, so it will be scaled down instead (the finished job will not be full size).' : ' shrinking is deliberately off, so nothing is silently resized.'}
          </div>
        )}
      </Section>
    </>
  );
}

/* Divinity Trading Cards — the shop's card template, to the printer's spec.
 * The geometry is FIXED (fit/divinity-cards.ts), so this panel is mostly a
 * statement of what you are going to get rather than a set of dials. The one
 * real decision is which sheet. */
const round2 = (v: number) => Math.round(v * 100) / 100;

/* PAGE sizes, which on the doubled stocks are the landscape layout stood up —
   nothing from this tool comes off landscape. */
const SHEET_LABEL: Record<string, string> = {
  letter: '215.9 × 279.4 mm (8.5 × 11", honed to the 2102-F)',
  tabloid: '279.4 × 431.8 mm (11 × 17 portrait)',
  a4: '210 × 297 mm (A4)', a3: '297 × 420 mm (A3 portrait)',
};
const DOUBLED = new Set(['tabloid', 'a3']);

function DivinityCardsPanel({ s, up, pageSizes = [], pageCount = 0 }: PanelProps) {
  /* Live from the fit module so the panel can never quote a margin the engine
     is not using — that is how it came to advertise an 89 x 63 cell. */
  const SHEET = (s.sheet ?? 'letter') as DivinityCardSheet;
  const FIT = fitDivinityCards(SHEET, {
    marginXMm: s.marginXMm, marginTopMm: s.marginTopMm,
    gutterXMm: s.gutterXMm,
    gutterEMm: s.gutterEMm, gutterFMm: s.gutterFMm, gutterGMm: s.gutterGMm,
  });
  /* Each stock starts from its OWN template, so the defaults come from the
     fit module per sheet and nothing typed for one stock leaks into another. */
  const DEFS = sheetDefaults(SHEET);
  const untyped = { marginXMm: undefined, marginTopMm: undefined, gutterXMm: undefined,
    gutterEMm: undefined, gutterFMm: undefined, gutterGMm: undefined };
  /* Spinning the backs mirrors the block across, so A and C trade places. The
     panel shows the EFFECTIVE pair — what the sheet in front of you actually
     has — rather than the stored one, because a switch whose numbers do not
     move is a switch nobody can tell is working. Typing while spun writes back
     through the mirror, so the field you edit is the gap you measured. */
  /* Typing C moves A, and typing H moves D — the block slides, the cards and
     the one gutter never change size. B stays exactly what it is set to. */
  const setC = (v: number) => up({ marginXMm: round2(FIT.sheetWMm - FIT.blockWMm - v) });
  const setH = (v: number) => up({ marginTopMm: round2(FIT.sheetHMm - FIT.blockHMm - v) });

  const spun = !!s.spinBacks;
  const effA = spun ? FIT.marginRightMm : FIT.marginXMm;
  const effC = spun ? FIT.marginXMm : FIT.marginRightMm;
  const setA = (v: number) => (spun ? setC(v) : up({ marginXMm: v }));
  const setEffC = (v: number) => (spun ? up({ marginXMm: v }) : setC(v));
  /* Live from the fit module so the panel can never quote a margin the engine
     is not actually using — that is how it came to advertise an 89 x 63 cell. */

  const MM = 25.4 / 72;
  const src = pageSizes[Math.max(0, Math.min(pageSizes.length - 1, (s.page ?? 1) - 1))];
  const wMm = src ? src.wPt * MM : 0, hMm = src ? src.hPt * MM : 0;
  // Judged on aspect, not exact size, so a card with a millimeter of slop still
  // reads as correct — same rule the engine uses to decide the quarter turn.
  const ratio = wMm && hMm ? Math.max(wMm, hMm) / Math.min(wMm, hMm) : 0;
  const wanted = 88.9 / 63.5;   // a 2.5 x 3.5 card, either way round
  const off = ratio ? Math.abs(ratio - wanted) / wanted : 0;

  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        Upload <b>one card</b> and it fills the sheet. A standard <b>2.5 × 3.5&quot;</b> card
        lying <b>sideways</b>. Every one of the <b>8</b> is cut at
        <b> {[...new Set(FIT.cellWsMm.map(round2))].join(' / ')} × {round2(FIT.cellHMm)} mm</b> — the
        card as this stock&apos;s blades cut it{FIT.cellWsMm.length > 1 && round2(FIT.cellWsMm[0]!) !== round2(FIT.cellWsMm[1]!)
          ? ', left column / right column' : ''} — with the art <b>stretched</b> to that plus
        {' '}{round2(LAYOUT_BLEED_MM)} on every side (the manufacturer&apos;s layout size,
        {' '}{round2(LAYOUT_W_MM)} × {round2(LAYOUT_L_MM)} on their 89 card). Pick the stock below to match what is in the tray.
      </div>

      <Section label="// SHEET" help="The stock in the tray. Letter is 8.5 x 11; A4 is 17.6 mm TALLER, which is why an A4 file run on Letter paper loses the top row.">
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {([['letter', 'Letter', '8 cards'], ['tabloid', '11 × 17', '16 cards'],
             ['a4', 'A4', '8 cards'], ['a3', 'A3', '16 cards']] as const).map(([id, label, sub]) => (
            <button key={id} className="pe-btn" style={pickStyle((s.sheet ?? 'letter') === id)}
              onClick={() => up({ sheet: id, ...untyped })}>{label} · {sub}</button>
          ))}
        </div>
        <div className="pe-note" style={{ marginTop: 8, lineHeight: 1.7 }}>
          <div>Sheet <b>{SHEET_LABEL[s.sheet ?? 'letter']}</b> — <b>{FIT.n} cards</b>,
            {' '}{DOUBLED.has(s.sheet ?? 'letter') ? 'two blocks of 2 × 4' : '2 × 4'}</div>
          {!DOUBLED.has(s.sheet ?? 'letter') && (s.sheet ?? 'letter') === 'letter' && (
            <div style={{ marginTop: 4 }}>
              <b>The manufacturer&apos;s template, converted and honed.</b> Their A4 drawing puts the
              cuts at 9.5 / 98.5 / 111.5 / 200.5 — the blades sit <b>±6.5</b> and <b>±95.5</b> from
              the machine&apos;s center line and never move. A Letter sheet centered on that same
              line would meet them at 12.45 / 101.45 / 114.45 / 203.45. The test cuts with the red
              lines then put the four blades where they actually are on a Letter sheet —
              <b> {LETTER_BLADES_MM.map(round2).join(' / ')}</b> — so A is
              <b> {round2(DEFS.marginXMm)}</b>, the cells {FIT.cellWsMm.map(round2).join(' and ')}
              (the two blade pairs are not the same width), B <b>{round2(DEFS.gutterXMm)}</b>, and C
              what is left. Down the sheet the first cut lands at <b>{round2(DEFS.marginTopMm)}</b>
              and the rows step <b>{round2(FIT.cellHMm + DEFS.gutterEMm)}</b> — not the panel&apos;s
              7.6 and 66: the red lines showed the tops shrinking down the sheet and a bottom
              appearing on the last row, which only a longer pitch does.
              No mark: it runs frontal. Honed over six test cuts with a {round2(CUT_LINE_MM)} mm
              red line on every cut; the lines are off now. 11 × 17 is two of these side by side.
            </div>
          )}
          {DOUBLED.has(s.sheet ?? 'letter') && (
            <div>Cut <b>across</b> at <b>{round2(FIT.cutXMm[0] ?? 0)} mm</b> from the foot for two
              identical sheets — each half carries its own A and C, so the two are
              interchangeable. The cut is marked on both sides.
              <br />The page is <b>stood up</b> rather than re-laid: the block is worked out
              landscape and the whole page turned a quarter turn, so every gutter is the one you
              typed and no card moves in its cell.</div>
          )}
          <div style={{ marginTop: 4 }}>
            Set this to the paper that is actually <b>in the tray</b>. An A4 file on Letter
            stock is 17.6 mm too tall and the top row runs off the sheet — the PDF measures
            correct and the press still clips it.
          </div>
        </div>
      </Section>

      <Section label="// GUTTERS" help="Every gap on the sheet, in millimeters. A and B place the columns, D and E F G place the rows; C and H are what is left over.">
        {([
          /* IN LETTER ORDER, A to H — the order the sheet is lettered and the
             order the operator reads a ruler across it, then down it. C and H
             are the remainders and used to be tacked on the end for that
             reason, but a lettered sheet whose boxes run A B D E F G C H is a
             sheet nobody can check against the drawing. They are written back
             through A and D, so the arithmetic still cannot disagree with
             itself; only the reading order changed.
             A (and C with it) is shown and written THROUGH the mirror when the
             backs are spun, so each field always names the gap you can measure
             on the sheet that comes out. */
          ['A', 'Left edge to card', round2(effA), setA],
          ['B', 'Between the columns', round2(FIT.gutterXMm),
            (v: number) => up({ gutterXMm: v })],
          ['C', 'Card to right edge', round2(effC), setEffC],
          ['D', 'Head to row 1', round2(FIT.marginTopMm),
            (v: number) => up({ marginTopMm: v })],
          ['E', 'Row 1 to row 2', round2(FIT.rowGapsMm[0]),
            (v: number) => up({ gutterEMm: v })],
          ['F', 'Row 2 to row 3', round2(FIT.rowGapsMm[1]),
            (v: number) => up({ gutterFMm: v })],
          ['G', 'Row 3 to row 4', round2(FIT.rowGapsMm[2]),
            (v: number) => up({ gutterGMm: v })],
          ['H', 'Row 4 to foot', round2(FIT.marginBottomMm), setH],
        ] as const).map(([tag, what, value, set]) => (
          <div key={tag} className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>{tag}<span className="pe-label-sm"> · {what}</span></span>
            <NumRaw value={value} onValue={set} w={70} />
          </div>
        ))}
        {(() => {
          /* A slitter advances ONE pitch per row and repeats it. Unequal row
             gutters cannot describe that, and the disagreement compounds — by
             row 4 the blade is millimeters into the art. Worth shouting about:
             this is exactly the fault that made every cut stack come out wrong. */
          const [e, f, g] = FIT.rowGapsMm;
          if (Math.abs(e - f) < 1e-9 && Math.abs(f - g) < 1e-9) return null;
          return (
            <div className="pe-gang-warn" style={{ marginTop: 10, lineHeight: 1.6 }}>
              ⚠ <b>E, F and G are not equal.</b> The cutter steps one constant pitch per row
              (card + gutter) and repeats it — it cannot cut {round2(e)}, then {round2(f)}, then
              {' '}{round2(g)}. Every row after the first would be cut further out of place than
              the last. Set all three to the machine&apos;s programmed gutter.
            </div>
          );
        })()}
        <div className="pe-note" style={{ marginTop: 12, lineHeight: 1.7 }}>
          {spun && (
            <div style={{ marginBottom: 6 }}>
              <b>Backs pass:</b> A and C are <b>swapped</b> — the block is mirrored so this
              sheet lands behind its fronts.
            </div>
          )}
          <b>A {round2(DEFS.marginXMm)} · B {round2(DEFS.gutterXMm)} · D {round2(DEFS.marginTopMm)} ·
          E F G {round2(DEFS.gutterEMm)}</b> is this stock&apos;s template. The file steps
          exactly what the machine steps — <b>{round2(FIT.cellHMm + DEFS.gutterEMm)}</b> mm a row,
          the same every row. C and H are the remainder — C <b>{round2(effC)}</b> and
          H <b>{round2(FIT.marginBottomMm)}</b>.
          <br />Every number here places a <b>cut</b>. The art is laid at the manufacturer&apos;s
          <b> layout size</b> — the cell plus <b>{round2(LAYOUT_BLEED_MM)}</b> on every side,
          {' '}{round2(FIT.cellWMm + 2 * LAYOUT_BLEED_MM)} × {round2(FIT.cellHMm + 2 * LAYOUT_BLEED_MM)} here —
          so it runs the same past every cut on every card and each card is cropped identically. Past that the art&apos;s edge is carried on —
          across the margin outside the block, to the middle of the gap between cards — so a
          blade a few millimeters off still lands in ink on both sides of the cut. None of it
          moves a cut.
          {' '}<button className="pe-chipbtn" style={{ marginLeft: 6 }}
            onClick={() => up({ ...untyped })}>
            Reset to this stock&apos;s template</button>
        </div>
      </Section>

      <Section label="// CARD" help="Which page of the uploaded file is the card. Portrait art is turned a quarter turn to lie in the cell.">
        {pageCount > 1 && (
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>Page<span className="pe-label-sm"> · of {pageCount}</span></span>
            <NumRaw value={s.page ?? 1} onValue={(v) => up({ page: Math.max(1, Math.min(pageCount, Math.round(v))) })} w={70} />
          </div>
        )}
        {src ? (
          <div className="pe-note" style={{ lineHeight: 1.7 }}>
            <div>Your card measures <b>{wMm.toFixed(1)} × {hMm.toFixed(1)} mm</b></div>
            {off > 0.02 && (
              <div style={{ marginTop: 4 }}>
                Its shape doesn&apos;t match a 2.5 × 3.5&quot; card, so it will be filled to
                the cell and the overflow trimmed. Re-export it at 63.5 × 88.9 mm to
                keep everything inside the trim.
              </div>
            )}
          </div>
        ) : <div className="pe-note">Add the card artwork to check its size.</div>}
        {off > 0.02 && src && (
          <div className="pe-gang-warn" style={{ marginTop: 8 }}>
            ⚠ Card is {wMm.toFixed(1)} × {hMm.toFixed(1)} mm, not 63.5 × 88.9 (2.5 × 3.5&quot;).
          </div>
        )}
      </Section>

      <Section label="// BACKS" help="Spins the back artwork half a turn in its cell.">
        <Check icon="rotate" label="Spin backs 180°"
          checked={!!s.spinBacks} onChange={(v) => up({ spinBacks: v })} />
      </Section>

      <Section label="// BACKGROUND" help="Floods the sheet behind the cards so it comes off the press ready to cut, with no white showing between them.">
        <Check icon="fillbg" label="Black background"
          sub="Rich black 100/100/100/100 behind everything, 1.5 mm of white left all round the sheet"
          checked={!!s.blackBg} onChange={(v) => up({ blackBg: v })} />
        {!!s.blackBg && (
          <div className="pe-note" style={{ marginTop: 8, lineHeight: 1.7 }}>
            Every gutter above goes <b>black</b> — the numbers still place the cuts, you just
            cannot see them as white any more. The flood is <b>DeviceCMYK</b>, so it reaches the
            plate as a four-plate black rather than whatever a RIP decides to do with an RGB
            zero. Cut marks turn <b>white</b> so they stay readable on it.
          </div>
        )}
      </Section>

      <Section label="// REGISTRATION" help="For a slitter's MARK mode: one black bar on the edge that feeds in first. The single eye at the throat sees paper, then black, and indexes every cut off that step.">
        <Check icon="crop" label="Registration mark"
          sub="A black bar on the feed edge, on a white pad so the eye still sees a clean step with the background flood on"
          checked={s.regMarks ?? FIT.regTest}
          onChange={(v) => up({ regMarks: v })} />
        {(s.regMarks ?? FIT.regTest) && (() => {
          const shape = s.regShape ?? 'bar';
          const edge = s.regEdge ?? 'top';
          const inset = s.regInsetMm ?? (shape === 'bar' ? 3 : 1.5);
          const depth = s.regBarDepthMm ?? 3;
          const feedMargin = edge === 'top' ? FIT.marginTopMm : edge === 'bottom' ? FIT.marginBottomMm
            : edge === 'left' ? FIT.marginXMm : FIT.marginRightMm;
          /* What the file actually needs is that the bar AND its white pad clear
             the first cut — anything more is wasted paper. */
          const needs = inset + depth + 1.5;
          return (
            <>
              <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                {([['bar', 'Bar · slitter'], ['square', 'Square'], ['circle', 'Circle'],
                   ['lshape', 'L corner'], ['cross', 'Cross']] as const).map(([id, label]) => (
                  <button key={id} className="pe-btn" style={pickStyle(shape === id)}
                    onClick={() => up({ regShape: id })}>{label}</button>
                ))}
              </div>
              {shape === 'bar' ? (
                <>
                  <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    <span className="pe-label" style={{ flex: '1 0 100%' }}>Feed edge<span className="pe-label-sm"> · which edge goes in first</span></span>
                    {([['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']] as const).map(([id, label]) => (
                      <button key={id} className="pe-btn" style={pickStyle(edge === id)}
                        onClick={() => up({ regEdge: id })}>{label}</button>
                    ))}
                  </div>
                  <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 10 }}>
                    <span className="pe-label" style={{ flex: 1 }}>Length<span className="pe-label-sm"> · along the edge, mm</span></span>
                    <NumRaw value={s.regBarLenMm ?? 50} onValue={(v) => up({ regBarLenMm: v })} w={70} />
                  </div>
                  <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                    <span className="pe-label" style={{ flex: 1 }}>Depth<span className="pe-label-sm"> · into the sheet, mm</span></span>
                    <NumRaw value={depth} onValue={(v) => up({ regBarDepthMm: v })} w={70} />
                  </div>
                </>
              ) : (
                <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 10 }}>
                  <span className="pe-label" style={{ flex: 1 }}>Size<span className="pe-label-sm"> · across, mm</span></span>
                  <NumRaw value={s.regSizeMm ?? 5} onValue={(v) => up({ regSizeMm: v })} w={70} />
                </div>
              )}
              <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                <span className="pe-label" style={{ flex: 1 }}>Inset<span className="pe-label-sm"> · sheet edge to mark, mm</span></span>
                <NumRaw value={inset} onValue={(v) => up({ regInsetMm: v })} w={70} />
              </div>
              {shape === 'bar' ? (
                <div className="pe-note" style={{ marginTop: 10, lineHeight: 1.7 }}>
                  Bar <b>{round2(s.regBarLenMm ?? 50)} × {round2(depth)}</b>, centered on the <b>{edge}</b> edge,
                  <b> {round2(inset)}</b> mm in. With its white pad that occupies the first{' '}
                  <b>{round2(needs)}</b> mm, and that edge has <b>{round2(feedMargin)}</b>.
                  {' '}{needs > feedMargin + 1e-9
                    ? <b style={{ color: 'var(--pe-warn)' }}>Not enough — the pad would print over the
                        first row. Grow that margin, or shrink the bar.</b>
                    : <>Fits, with {round2(feedMargin - needs)} mm to spare.</>}
                  <br />Off by default on every stock: the 2102-F runs <b>frontal</b> and indexes off
                  the leading edge, so no mark is needed. Bar, pad and inset add up to 7.5, and a head
                  of at least that keeps the first cut off it.
                </div>
              ) : (
                <div className="pe-note" style={{ marginTop: 10, lineHeight: 1.7 }}>
                  Corner marks are for a <b>camera</b> cutter. A slitter reads a single bar on the feed edge —
                  pick <b>Bar</b> above for the 2102-F and its family.
                </div>
              )}
            </>
          );
        })()}
      </Section>

      <Section label="// MARKS" help="Cut marks are ruled off the sheet edges rather than into the gutters, so nothing can print on a neighboring card.">
        <Check icon="crop" label="Cut marks" sub="At every card edge, in the sheet margins, plus the half-sheet cut on A3"
          checked={s.addMarks !== false} onChange={(v) => up({ addMarks: v })} />
      </Section>
    </>
  );
}

/* A4 Business Card Cutter — the manufacturer's 10-up template. The geometry is
 * the template's (fit/a4-business-cards.ts); the one real decision is the stock,
 * and the gutters are there to nudge the cuts after a test sheet. */
const BC_SHEET_LABEL: Record<string, string> = {
  a4: '210 × 297 mm (A4)', a3: '297 × 420 mm (A3 portrait, two A4s)',
  letter: '215.9 × 279.4 mm (8.5 × 11")', tabloid: '279.4 × 431.8 mm (11 × 17 portrait, two Letters)',
};
const BC_DOUBLED = new Set(['a3', 'tabloid']);

function BusinessCardsPanel({ s, up, pageSizes = [], pageCount = 0, onLoadSource, sourceBytes }: PanelProps) {
  /* FRONT and BACK as two uploads. Either can be a PDF or an image; images are
     wrapped in a PDF page at their pixel size. A front upload arms the editor
     (the tool builds from its own art and does not need the working file).
     Self-heal: a job reopened with art attached but nothing armed would
     otherwise sit on "Drop a PDF to start". */
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current || sourceBytes) return;
    const first = ((s.front ?? s.back) as { bytes?: Uint8Array } | null)?.bytes;
    if (first) { armed.current = true; onLoadSource?.(new Uint8Array(first), 'business-cards'); }
  }, [sourceBytes, s, onLoadSource]);
  const pickArt = (key: 'front' | 'back') => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf,image/*';
    inp.onchange = async () => {
      const f = inp.files?.[0]; if (!f) return;
      let bytes = new Uint8Array(await f.arrayBuffer());
      if (f.type.startsWith('image/')) {
        const { imageToPdf } = await import('@/lib/imposition-toolkit/impose');
        bytes = new Uint8Array(await imageToPdf(bytes, f.type));
      }
      up({ [key]: { name: f.name, bytes } });
      if (!sourceBytes) onLoadSource?.(new Uint8Array(bytes), 'business-cards');
    };
    inp.click();
  };
  const frontArt = s.front as { name: string } | null | undefined;
  const backArt = s.back as { name: string } | null | undefined;
  const SHEET = (['a4', 'a3', 'letter', 'tabloid'].includes(s.sheet) ? s.sheet : 'a4') as BusinessCardSheet;
  const CARD_W = (BC_CARD_WIDTHS_MM as readonly number[]).includes(s.cardWMm) ? (s.cardWMm as number) : BC_CARD_W_MM;
  const FIT = fitBusinessCards(SHEET, {
    marginXMm: s.marginXMm, marginTopMm: s.marginTopMm, gutterXMm: s.gutterXMm, gutterYMm: s.gutterYMm, cardWMm: CARD_W,
  });
  const DEFS = bcSheetDefaults(SHEET, CARD_W);
  const LAYOUT_W = CARD_W + 2 * BC_BLEED_MM, LAYOUT_H = BC_CARD_H_MM + 2 * BC_BLEED_MM;
  const untyped = { marginXMm: undefined, marginTopMm: undefined, gutterXMm: undefined, gutterYMm: undefined };
  /* C is the remainder of the BLOCK's sheet (a half, on the doubled stocks):
     A + block + C = that width. Typing C slides the block; nothing resizes. */
  const blockSheetW = FIT.cutXMm.length ? FIT.cutXMm[0]! : FIT.sheetWMm;
  const setC = (v: number) => up({ marginXMm: round2(blockSheetW - FIT.blockWMm - v) });
  const setH = (v: number) => up({ marginTopMm: round2(FIT.sheetHMm - FIT.blockHMm - v) });

  const MM = 25.4 / 72;
  const src = pageSizes[Math.max(0, Math.min(pageSizes.length - 1, (s.page ?? 1) - 1))];
  const wMm = src ? src.wPt * MM : 0, hMm = src ? src.hPt * MM : 0;
  const ratio = wMm && hMm ? Math.max(wMm, hMm) / Math.min(wMm, hMm) : 0;
  const wantedTrim = CARD_W / BC_CARD_H_MM, wantedLayout = LAYOUT_W / LAYOUT_H;
  const off = ratio ? Math.min(Math.abs(ratio - wantedTrim) / wantedTrim, Math.abs(ratio - wantedLayout) / wantedLayout) : 0;

  return (
    <>
      <div className="pe-note" style={{ marginBottom: 12 }}>
        The card cutter&apos;s own namecard template. Upload <b>one card</b> and it fills the sheet:
        <b> {CARD_W} × {BC_CARD_H_MM} mm</b> cards in <b>{LAYOUT_W} × {LAYOUT_H}</b> file boxes
        ({BC_BLEED_MM} mm past every cut), two columns <b>10</b> apart, rows <b>6</b> apart, centered across and
        tiled from the <b>top edge</b>, with the <b>{BC_MARK_W_MM} × {BC_MARK_H_MM}</b> mark at the top for the eye.
        Export the card at {LAYOUT_W} × {LAYOUT_H} with bleed, or at {CARD_W} × {BC_CARD_H_MM} trim —
        either is fitted to the file box without distortion.
      </div>

      <Section label="// ARTWORK" help="One PDF with the front on page 1 and the back on page 2 does both sides — drop it into the editor or into the Front slot. Or give the front and the back as two files (PDF or image). Each card is 93 x 57 with bleed or 90 x 54 trim.">
        <div className="pe-note" style={{ marginBottom: 8 }}>
          A <b>two-page PDF</b> (front, then back) is all you need, in the editor or in the Front slot.
          The Back slot is for a back that comes as its own file.
        </div>
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <span className="pe-label" style={{ flex: '1 0 100%' }}>Card width<span className="pe-label-sm"> · as the machine is set up (85 / 89 / 90) × 54</span></span>
          {BC_CARD_WIDTHS_MM.map((w) => (
            <button key={w} className="pe-btn" style={pickStyle(CARD_W === w)} onClick={() => up({ cardWMm: w, ...untyped })}>{w} × 54</button>
          ))}
        </div>
        {([['front', 'Front', frontArt], ['back', 'Back', backArt]] as const).map(([key, label, art]) => (
          <div key={key} className="pe-gang-job">
            <div className="pe-row" style={{ marginBottom: 6 }}>
              <span className="pe-gang-thumb"><b style={{ fontSize: 12 }}>{label[0]}</b></span>
              <span className="pe-label" style={{ flex: 1 }}>{label}
                <span className="pe-label-sm"> · {key === 'front' ? 'or the working file' : 'or page 2 of the front'}</span></span>
              {art && <button className="pe-iconbtn" aria-label={`Remove ${label} art`} title="Remove" onClick={() => up({ [key]: null })}><Ic name="trash" size={14} /></button>}
            </div>
            {art
              ? <div className="pe-note" style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>✓ {art.name} <button className="pe-chipbtn" style={{ marginLeft: 8 }} onClick={() => pickArt(key)}>Replace</button></div>
              : <button className="pe-btn" onClick={() => pickArt(key)}>Upload {label.toLowerCase()}…</button>}
          </div>
        ))}
      </Section>

      <Section label="// SHEET" help="The stock in the tray. A4 is the template as drawn. A3 and 11 x 17 carry two blocks and are cut in half first; each half then runs through the cutter on its own.">
        <div className="pe-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {([['a4', 'A4', '10 cards'], ['a3', 'A3', '20 cards'],
             ['letter', 'Letter', '8 cards'], ['tabloid', '11 × 17', '16 cards']] as const).map(([id, label, sub]) => (
            <button key={id} className="pe-btn" style={pickStyle(SHEET === id)}
              onClick={() => up({ sheet: id, ...untyped })}>{label} · {sub}</button>
          ))}
        </div>
        <div className="pe-note" style={{ marginTop: 8, lineHeight: 1.7 }}>
          <div>Sheet <b>{BC_SHEET_LABEL[SHEET]}</b> — <b>{FIT.n} cards</b>,
            {' '}{BC_DOUBLED.has(SHEET) ? `two blocks of 2 × ${FIT.wholeRows}` : `2 × ${FIT.wholeRows}`}
            {FIT.wholeRows < FIT.rows && <> (the A4 layout&apos;s row {FIT.wholeRows + 1} would run off the foot, so it is not printed)</>}</div>
          {BC_DOUBLED.has(SHEET) && (
            <div>Cut <b>across</b> at <b>{round2(FIT.cutXMm[0] ?? 0)} mm</b> from the foot first; each half is
              then a {SHEET === 'a3' ? 'A4' : 'Letter'} sheet carrying the same template. The cut is marked on both edges.
              The page is stood up rather than re-laid, so no card moves in its cell.</div>
          )}
          {(SHEET === 'letter' || SHEET === 'tabloid') && (
            <div style={{ marginTop: 4 }}>
              <b>Letter in a machine programmed for A4.</b> The cards are laid out <b>exactly as on A4</b>, hung
              from the <b>top edge</b>: first cut at <b>{round2(DEFS.marginTopMm)}</b>, then every
              <b> {round2(BC_CARD_H_MM + DEFS.gutterYMm)}</b>. The machine indexes off the mark and the leading edge and
              knows nothing about the sheet&apos;s length, so nothing is centered down the sheet: four rows are
              whole, and the fifth would run off the foot so it is <b>not printed</b> — that end of the sheet
              stays blank. Across, the slitting blades sit either side of the machine&apos;s center line and the
              rails center the sheet, so A comes out {round2(DEFS.marginXMm)} instead of A4&apos;s
              {' '}{round2((210 - FIT.blockWMm) / 2)} (Letter is 5.9 wider). <b>Feed the head edge in first</b> — the
              end with the mark{SHEET === 'tabloid' ? '; on the stood-up 11 × 17 page that is the left edge of each half' : ''}.
            </div>
          )}
        </div>
      </Section>

      <Section label="// GUTTERS" help="Every gap on the sheet, in millimeters. A and B place the columns, D and the row gutter place the rows; C and H are what is left over.">
        {([
          ['A', 'Left edge to card', round2(FIT.marginXMm), (v: number) => up({ marginXMm: v })],
          ['B', 'Between the columns', round2(FIT.gutterXMm), (v: number) => up({ gutterXMm: v })],
          ['C', 'Card to right edge', round2(FIT.marginRightMm), setC],
          ['D', 'Head to row 1', round2(FIT.marginTopMm), (v: number) => up({ marginTopMm: v })],
          ['Row gutter', `Between rows, every row`, round2(FIT.gutterYMm), (v: number) => up({ gutterYMm: v })],
          ['H', `Row ${FIT.rows} to foot`, round2(FIT.marginBottomMm), setH],
        ] as const).map(([tag, what, value, set]) => (
          <div key={tag} className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>{tag}<span className="pe-label-sm"> · {what}</span></span>
            <NumRaw value={value} onValue={set} w={70} />
          </div>
        ))}
        <div className="pe-note" style={{ marginTop: 12, lineHeight: 1.7 }}>
          <b>A {round2(DEFS.marginXMm)} · B {round2(DEFS.gutterXMm)} · D {round2(DEFS.marginTopMm)} ·
          rows {round2(DEFS.gutterYMm)}</b> is the template on this stock: the file boxes tile from the top
          edge (D is the 1.5 bleed) on every stock, and the cutter steps
          <b> {round2(FIT.cellHMm + FIT.gutterYMm)}</b> mm a row, the same every row. One row gutter,
          because a slitter steps one constant pitch. If a red-line test shows the first cut landing short
          and the rows drifting, that is the machine (the trading cards measured 1.7 short and 0.2 long a
          row on this cutter) — put the measured D and gutter in here. Every number here places a <b>cut</b>; the art is
          laid at the layout size and never moves one.
          {' '}<button className="pe-chipbtn" style={{ marginLeft: 6 }} onClick={() => up({ ...untyped })}>
            Reset to the template</button>
        </div>
      </Section>

      <Section label="// CARD" help="Which page of the uploaded file is the card. Portrait art is turned a quarter turn to lie in the cell.">
        {pageCount > 1 && (
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>Page<span className="pe-label-sm"> · of {pageCount}</span></span>
            <NumRaw value={s.page ?? 1} onValue={(v) => up({ page: Math.max(1, Math.min(pageCount, Math.round(v))) })} w={70} />
          </div>
        )}
        {src ? (
          <div className="pe-note" style={{ lineHeight: 1.7 }}>
            <div>Your card measures <b>{wMm.toFixed(1)} × {hMm.toFixed(1)} mm</b></div>
            {off > 0.02 && (
              <div className="pe-gang-warn" style={{ marginTop: 6 }}>
                ⚠ That is not a {CARD_W} × {BC_CARD_H_MM} card (or {LAYOUT_W} × {LAYOUT_H} with bleed).
                It will be scaled to cover the layout box and the overflow trimmed.
              </div>
            )}
          </div>
        ) : <div className="pe-note">Add the card artwork to check its size.</div>}
      </Section>

      <Section label="// BACKS" help="The Back upload (or page 2 of the working file) becomes a sheet of backs, mirrored across to land behind the fronts. The rows stay hung from the leading edge, so the sheet must turn over about its long edge.">
        <Check icon="flip" label="Print a backs sheet" sub={backArt ? `From ${backArt.name}` : 'From page 2 of the working file, when it has one'}
          checked={s.backs !== false} onChange={(v) => up({ backs: v })} />
        <div className="pe-note" style={{ marginTop: 8, lineHeight: 1.7 }}>
          Set the press to a <b>{BC_DOUBLED.has(SHEET) ? 'SHORT-edge' : 'LONG-edge'} flip</b> for this stock.
          The rows are cut from the leading edge on both sides, so they must not move between front and back;
          only the columns mirror.{BC_DOUBLED.has(SHEET) ? ' On the stood-up page the long edge of the layout is the page\u2019s short edge.' : ''}
        </div>
        <div style={{ marginTop: 8 }}>
          <Check icon="rotate" label="Spin backs 180°" checked={!!s.spinBacks} onChange={(v) => up({ spinBacks: v })} />
        </div>
      </Section>

      <Section label="// MARKS" help="The template's mark for the machine's eye, plus cut marks ruled off the sheet edges, never into the gutters, so nothing prints on a neighboring card.">
        <Check icon="crop" label={`Mark for the eye (${BC_MARK_W_MM} × ${BC_MARK_H_MM} mm bar)`}
          sub="At the top, centered in the column gap, as the template draws it — the eye sees paper then black and indexes every cut off that step"
          checked={s.regMark !== false} onChange={(v) => up({ regMark: v })} />
        {s.regMark !== false && (
          <div className="pe-row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
            <span className="pe-label" style={{ flex: 1 }}>Mark inset<span className="pe-label-sm"> · top edge to the bar, mm</span></span>
            <NumRaw value={s.regMarkInsetMm ?? BC_MARK_INSET_MM} onValue={(v) => up({ regMarkInsetMm: v })} w={70} />
          </div>
        )}
        <div style={{ marginTop: 8 }}>
          <Check icon="crop" label="Cut marks" sub="At every card edge in the sheet margins, plus the half-sheet cut on A3 and 11 × 17"
            checked={s.addMarks !== false} onChange={(v) => up({ addMarks: v })} />
        </div>
        <div style={{ marginTop: 8 }}>
          <Check icon="crop" label="Red cut lines (test sheet)"
            sub="A 1 mm red band on every cut, just outside the card, over the art. Cut one sheet and read it: no red on a card means the blade is on the line; red down an edge means it landed outside by that much; art missing off an edge means inside."
            checked={!!s.showCuts} onChange={(v) => up({ showCuts: v })} />
        </div>
      </Section>
    </>
  );
}

export function StepPanelBody(props: PanelProps & { type: StepType }) {
  const { type } = props;
  if (type === 'pdfrepair') return <PdfRepairPanel {...props} />;
  if (type === 'mediafix') return <MediaFixPanel {...props} />;
  if (type === 'flatten') return <FlattenPanel {...props} />;
  if (type === 'divinitystickers') return <DivinityStickersPanel {...props} />;
  if (type === 'divinitypens') return <DivinityPensPanel {...props} />;
  if (type === 'divinitylighters') return <DivinityLightersPanel {...props} />;
  if (type === 'replacepages') return <ReplacePagesPanel {...props} />;
  if (type === 'divinitycalendar') return <DivinityCalendarPanel {...props} />;
  if (type === 'artprinttc') return <ArtPrintToCardPanel {...props} />;
  if (type === 'divinitycards') return <DivinityCardsPanel {...props} />;
  if (type === 'a4bizcards') return <BusinessCardsPanel {...props} />;
  if (type === 'raisedmetal') return <RaisedMetalPanel {...props} />;
  if (type === 'pbcover') return <PerfectCoverPanel {...props} />;
  if (type === 'removebg') return <RemoveBgPanel {...props} />;
  if (type === 'preflight') return <PreflightPanel {...props} />;
  if (type === 'booklet' || type === 'comic' || type === 'magazine' || type === 'catalog'
    || type === 'program' || type === 'notebook' || type === 'hymnal') return <BookletPanel {...props} />;
  if (type === 'zine') return <ZinePanel {...props} />;
  if (NUP_TOOLS.has(type)) {
    const kind = type === 'cards' ? 'cards' : type === 'cutstack' ? 'cutstack' : type === 'perfectbound' ? 'perfectbound' : 'grid';
    return <NUpPanel {...props} kind={kind} />;
  }
  if (type === 'nupbook') return <NUpBookPanel {...props} />;
  if (type === 'colorbar') return <ColorBarPanel {...props} />;
  if (type === 'cuttermarks') return <CutterMarksPanel {...props} />;
  if (type === 'regmarks') return <CutterMarksPanel {...props} lite />;
  if (type === 'replicate') return <ReplicatePanel {...props} />;
  if (type === 'divinitybox') return <DivinityBoxPanel {...props} />;
  if (type === 'gangsheet') return <GangSheetPanel {...props} />;
  if (type === 'customimpose') return <CustomImposePanel {...props} />;
  if (type === 'pdftools') return <PdfToolsPanel {...props} />;
  if (type === 'layers') return <LayersPanel {...props} />;
  return <SimplePanels {...props} type={type} />;
}

// ── Step card (collapsible, reorderable) ─────────────────────────────────────
export function StepCard({ step, index, unit, onUnit, pageCount, thumbs, pageSizes, layerEntries, onToggleLayer, sourceBytes, onApplyFix, onLoadSource, onChange, onRemove, onMove, onBack, canUp, canDown, single }: {
  step: WorkflowStep; index: number; unit: Unit; onUnit: (u: Unit) => void; pageCount?: number;
  thumbs?: string[]; pageSizes?: { wPt: number; hPt: number }[];
  layerEntries?: LayerEntry[]; onToggleLayer?: (stepId: string) => void; sourceBytes?: Uint8Array | null;
  onApplyFix?: (bytes: Uint8Array, label: string) => void | Promise<void>;
  onLoadSource?: (bytes: Uint8Array, name: string) => void | Promise<void>;
  onChange: (next: WorkflowStep) => void; onRemove: () => void; onMove: (dir: -1 | 1) => void; onBack?: () => void;
  canUp: boolean; canDown: boolean; single?: boolean;
}) {
  const op = findOp(step.type);
  if (!op) return null;
  const up = (patch: StepSettings) => onChange({ ...step, s: { ...step.s, ...patch } });
  return (
    <div className={`pe-stepcard ${step.collapsed ? 'pe-collapsed' : ''}`}>
      {/* Title bar — mirrors the reference: icon + name on the left, reset/help/back on the right */}
      <div className="pe-stephead">
        {!single && (
          <button className="pe-iconbtn" onClick={() => onChange({ ...step, collapsed: !step.collapsed })} title={step.collapsed ? 'Expand' : 'Collapse'}>
            <span style={{ display: 'inline-flex', transform: step.collapsed ? 'rotate(-90deg)' : 'none', transition: 'transform .15s' }}><Ic name="chevron" size={15} /></span>
          </button>
        )}
        <span className="pe-stephead-ic"><Ic name={op.icon} size={17} /></span>
        {!single && <span className="pe-stepno">STEP {index + 1}</span>}
        <span className="pe-steptitle">{op.label}</span>
        <span className="pe-stephead-actions">
          {!single && <>
            <button className="pe-iconbtn" disabled={!canUp} onClick={() => onMove(-1)} title="Move up"><Ic name="chevronup" size={14} /></button>
            <button className="pe-iconbtn" disabled={!canDown} onClick={() => onMove(1)} title="Move down"><Ic name="chevron" size={14} /></button>
          </>}
          <button className="pe-iconbtn" onClick={() => onChange({ ...step, s: defaultSettings(step.type) })} title="Reset step"><Ic name="undo" size={15} /></button>
          <button className="pe-iconbtn" title={op.tip}><Ic name="help" size={15} /></button>
          {single && onBack
            ? <button className="pe-back pe-stephead-back" onClick={onBack} title="Back to tools"><Ic name="back" size={14} /> Back</button>
            : <button className="pe-iconbtn" onClick={onRemove} title="Remove step"><Ic name="close" size={15} /></button>}
        </span>
      </div>
      {!step.collapsed && (
        <>
          <div className="pe-tip"><Ic name="bulb" size={16} /> {op.tip}</div>
          <StepPanelBody type={step.type} s={step.s} up={up} unit={unit} onUnit={onUnit} pageCount={pageCount}
            thumbs={thumbs} pageSizes={pageSizes} layerEntries={layerEntries} onToggleLayer={onToggleLayer} sourceBytes={sourceBytes} onApplyFix={onApplyFix} onLoadSource={onLoadSource} />
        </>
      )}
    </div>
  );
}

// ── Choose Operation toolbar bar (lives in the top toolbar's left segment) ───
export function ChooseOperationBar({ title = 'Choose Operation', view, onView, query, onQuery, searching, onSearching, onBrowseTemplates }: {
  title?: string;
  view: 'grid' | 'list';
  onView: (v: 'grid' | 'list') => void;
  query: string;
  onQuery: (q: string) => void;
  searching: boolean;
  onSearching: (v: boolean) => void;
  onBrowseTemplates?: () => void;
}) {
  return (
    <div className="pe-choose-bar">
      {searching ? (
        <input className="pe-choose-search" autoFocus placeholder="Search tools…" value={query}
          onChange={(e) => onQuery(e.target.value)} onBlur={() => { if (!query) onSearching(false); }} />
      ) : (
        <span className="pe-choose-title">{title}</span>
      )}
      <div className="pe-choose-views">
        <button className={`pe-viewbtn ${searching ? 'pe-active' : ''}`} title="Search tools" onClick={() => onSearching(!searching)}><Ic name="search" size={16} /></button>
        <button className={`pe-viewbtn ${view === 'list' ? 'pe-active' : ''}`} title="List view" onClick={() => onView('list')}><Ic name="list" size={16} /></button>
        <button className={`pe-viewbtn ${view === 'grid' ? 'pe-active' : ''}`} title="Icon view" onClick={() => onView('grid')}><Ic name="gridview" size={16} /></button>
        <button className="pe-viewbtn" title="Browse templates" onClick={() => onBrowseTemplates?.()}><Ic name="layers" size={16} /></button>
      </div>
    </div>
  );
}

// ── Choose Operation (tool catalog + customize) ──────────────────────────────
export function ChooseOperation({ onSelect, hidden, onToggleHidden, showTips, view = 'grid', query = '' }: {
  onSelect: (id: StepType) => void;
  hidden: string[];
  onToggleHidden: (id: string, hide: boolean) => void;
  showTips?: boolean;
  view?: 'grid' | 'list';
  query?: string;
}) {
  const [customize, setCustomize] = useState(false);
  const [tip, setTip] = useState(0);
  const match = (label: string) => !query || label.toLowerCase().includes(query.toLowerCase());
  const TIPS = OP_GROUPS.flatMap((g) => g.ops).filter((o) => ['cuttermarks', 'booklet', 'gangsheet', 'colorbar'].includes(o.id));
  return (
    <>
      {showTips && TIPS.length > 0 && (
        <div className="pe-tipcarousel">
          <div className="pe-tipcarousel-head">
            <Ic name="bulb" size={14} /> <b>{TIPS[tip % TIPS.length]!.label}</b>
            <span className="pe-label-sm pe-mono" style={{ marginLeft: 'auto' }}>{(tip % TIPS.length) + 1}/{TIPS.length}</span>
            <button className="pe-iconbtn" aria-label="Previous tip" title="Previous tip" onClick={() => setTip((t2) => (t2 + TIPS.length - 1) % TIPS.length)}><Ic name="back" size={12} /></button>
            <button className="pe-iconbtn" aria-label="Next tip" title="Next tip" style={{ transform: 'scaleX(-1)' }} onClick={() => setTip((t2) => (t2 + 1) % TIPS.length)}><Ic name="back" size={12} /></button>
          </div>
          <div className="pe-label-sm" style={{ lineHeight: 1.5 }}>{TIPS[tip % TIPS.length]!.tip}</div>
        </div>
      )}
      {OP_GROUPS.map((g) => {
        const ops = g.ops.filter((o) => match(o.label) && !hidden.includes(o.id));
        if (!ops.length) return null;
        return (
          <div key={g.label}>
            <div className="pe-group-label">{g.label}</div>
            {view === 'grid' ? (
              <div className="pe-op-grid">
                {ops.map((o) => (
                  <button key={o.id} className="pe-op" onClick={() => onSelect(o.id)}>
                    <span className="pe-op-ic"><Ic name={o.icon} size={22} /></span>
                    <span className="pe-op-label">{o.label}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="pe-op-list">
                {ops.map((o) => (
                  <button key={o.id} className="pe-op-row" onClick={() => onSelect(o.id)}>
                    <Ic name={o.icon} size={18} />
                    <span>
                      <span className="pe-op-row-name">{o.label}</span>
                      <span className="pe-op-row-desc">{o.tip.replace(/^Use [^ ]+ (to|for) /, '').replace(/^./, (c) => c.toUpperCase())}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <button className="pe-customize-head" onClick={() => setCustomize((c) => !c)}>
        <Ic name="settings" size={14} /> CUSTOMIZE TOOLS
        <span style={{ marginLeft: 'auto', display: 'inline-flex', transform: customize ? 'rotate(180deg)' : 'none' }}><Ic name="chevron" size={14} /></span>
      </button>
      {customize && (
        <div className="pe-customize-list">
          {OP_GROUPS.flatMap((g) => g.ops).map((o) => {
            const off = hidden.includes(o.id);
            return (
              <button key={o.id} className="pe-customize-row" onClick={() => onToggleHidden(o.id, !off)}>
                <span className={`pe-eye ${off ? 'pe-eye-off' : ''}`}><Ic name={off ? 'eyeoff' : 'eye'} size={15} /></span>
                <Ic name={o.icon} size={15} />
                <span>{o.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
