'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { PressEditor } from '@/components/app/press/PressEditor';

// Maps a marketing tool slug's plugin id (?tool=<id>) to a PDF Press editor
// operation. Unmapped tools open the Choose Operation picker.
const PLUGIN_TO_PRESS_OP: Record<string, string> = {
  booklet: 'booklet', comic: 'booklet', magazine: 'booklet', notebook: 'booklet',
  catalog: 'booklet', program: 'booklet', zine: 'booklet', greeting: 'booklet', menu: 'booklet',
  perfectbound: 'nupbook', nupbook: 'nupbook',
  standardsizes: 'grid', expertgrid: 'grid', optimalfit: 'grid', gangsheet: 'grid',
  contact: 'grid', photo: 'grid', flyer: 'grid', customgrid: 'grid', calendar: 'grid',
  postcard: 'grid', labels: 'grid', flipbook: 'grid',
  business: 'cards', trading: 'cards', stickers: 'cards', steprepeat: 'cards',
  bookmark: 'cards', hangtag: 'cards', coasters: 'cards', complimentslip: 'cards',
  a4bizcards: 'a4bizcards',
  cutstack: 'cutstack', shuffle: 'shuffle', rotate: 'rotate', flip: 'flip',
  merge: 'merge', split: 'split',
  repair: 'pdfrepair',
  flatten: 'flatten',
  divinitypens: 'divinitypens',
  divinitystickers: 'divinitystickers',
  divinitylighters: 'divinitylighters',
  replacepages: 'replacepages',
  divinitycalendar: 'divinitycalendar',
  artprinttc: 'artprinttc',
};

interface Entitlement {
  authenticated: boolean;
  plan: 'free' | 'pro';
  limit: number;
  cooldownHours: number;
  count: number;
  lastAt: number | null;
}

const LS_KEY = 'pp_downloads';

function readLocalTimes(): number[] {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
}
function writeLocalTimes(t: number[]) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(t)); } catch {}
}

export function AppWorkspace() {
  const searchParams = useSearchParams();
  const initialTool = searchParams.get('tool');
  const [ent, setEnt] = useState<Entitlement | null>(null);
  const [remaining, setRemaining] = useState<number>(0);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const [modal, setModal] = useState<null | 'limit' | 'cooldown'>(null);
  const lastConsume = useRef(0);
  const entRef = useRef<Entitlement | null>(null);
  const remainingRef = useRef(0);
  const cooldownRef = useRef(0);

  const recompute = useCallback((e: Entitlement) => {
    const cooldownMs = e.cooldownHours * 3600 * 1000;
    if (e.plan === 'pro') { setRemaining(Infinity); setCooldownUntil(0); remainingRef.current = Infinity; cooldownRef.current = 0; return; }
    let count = e.count;
    let lastAt = e.lastAt || 0;
    if (!e.authenticated) {
      const times = readLocalTimes();
      count = times.length;
      lastAt = times.length ? Math.max(...times) : 0;
    }
    const rem = Math.max(0, e.limit - count);
    const cd = lastAt ? lastAt + cooldownMs : 0;
    setRemaining(rem); setCooldownUntil(cd);
    remainingRef.current = rem; cooldownRef.current = cd;
  }, []);

  useEffect(() => {
    fetch('/api/usage')
      .then((r) => r.json())
      .then((e: Entitlement) => { setEnt(e); entRef.current = e; recompute(e); })
      .catch(() => {
        const fallback: Entitlement = { authenticated: false, plan: 'free', limit: 5, cooldownHours: 8, count: 0, lastAt: null };
        setEnt(fallback); entRef.current = fallback; recompute(fallback);
      });
  }, [recompute]);

  const markConsume = useCallback((pro: boolean) => {
    lastConsume.current = Date.now();
    if (pro) return;
    const e0 = entRef.current!;
    if (e0.authenticated) {
      fetch('/api/usage/consume', { method: 'POST' })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d.remaining === 'number') { setRemaining(d.remaining); remainingRef.current = d.remaining; }
          if (typeof d.cooldownUntil === 'number') { setCooldownUntil(d.cooldownUntil); cooldownRef.current = d.cooldownUntil; }
        })
        .catch(() => {});
    } else {
      const times = readLocalTimes();
      times.push(Date.now());
      writeLocalTimes(times);
      recompute(entRef.current!);
    }
  }, [recompute]);

  // One free export per job: Download AND Print both pass through this gate.
  // Returns true when the export may proceed (and records the consumption).
  const gateExport = useCallback((): boolean => {
    const e0 = entRef.current;
    if (!e0 || e0.plan === 'pro') { markConsume(true); return true; }
    const now = Date.now();
    if (now - lastConsume.current < 2000) return true;   // burst = same job
    if (remainingRef.current <= 0) { setModal('limit'); return false; }
    if (now < cooldownRef.current) { setModal('cooldown'); return false; }
    markConsume(false);
    return true;
  }, [markConsume]);

  // Intercept download anchors as a safety net (e.g. legacy gallery paths).
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.('a[download]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const e0 = entRef.current;
      if (!e0 || e0.plan === 'pro') { lastConsume.current = Date.now(); return; }
      const now = Date.now();
      if (now - lastConsume.current < 2000) return;   // already gated by gateExport
      const canByLimit = remainingRef.current > 0;
      const canByCooldown = now >= cooldownRef.current;
      if (!canByLimit) { e.preventDefault(); e.stopImmediatePropagation(); setModal('limit'); return; }
      if (!canByCooldown) { e.preventDefault(); e.stopImmediatePropagation(); setModal('cooldown'); return; }
      markConsume(false);
    }
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [markConsume]);

  // Live countdown for the cooldown paywall.
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (modal !== 'cooldown' && modal !== 'limit') return;
    const t = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [modal]);

  const isPro = ent?.plan === 'pro';
  const cdLeft = cooldownUntil > Date.now() ? cooldownUntil - Date.now() : 0;
  const cdText = cdLeft
    ? `${Math.floor(cdLeft / 3600000)}h ${String(Math.floor((cdLeft % 3600000) / 60000)).padStart(2, '0')}m ${String(Math.floor((cdLeft % 60000) / 1000)).padStart(2, '0')}s`
    : '';

  const initialOp = initialTool ? (PLUGIN_TO_PRESS_OP[initialTool] ?? null) : null;

  return (
    <>
      <PressEditor
        key={initialTool ?? '__gallery__'}
        initialOp={initialOp}
        gateExport={gateExport}
        usage={ent ? { authenticated: ent.authenticated, isPro, remaining, limit: ent.limit, cooldownUntil } : undefined}
        onUpgrade={!isPro ? (
          <Link href="/pricing" className="pe-btn pe-btn-dl" style={{ padding: '6px 12px' }}>Upgrade to Pro</Link>
        ) : undefined}
        onSignIn={ent && !ent.authenticated ? (
          <Link href="/login" className="pe-signin">Sign in</Link>
        ) : undefined}
      />

      {modal && (
        <div className="pe pe-float">
        <div className="app-modal-backdrop" onClick={() => setModal(null)}>
          <div className="app-modal card" onClick={(e) => e.stopPropagation()}>
            <h2>{modal === 'limit' ? 'Download Limit Reached' : 'Cooldown in progress'}</h2>
            <p className="muted">
              Printing and downloading both use a free export.
              {modal === 'limit'
                ? ` Free accounts include ${ent?.limit} exports — upgrade to Pro for unlimited, cooldown-free output.`
                : ` Your next one unlocks when the timer ends — or go Pro to skip the ${ent?.cooldownHours}h cooldown.`}
            </p>
            {cdText && (
              <p style={{ marginTop: 12, fontFamily: 'var(--font-mono)', fontSize: 14 }}>
                ⏱ Next free download: <b>{cdText}</b>
              </p>
            )}
            <div className="row wrap" style={{ marginTop: 18 }}>
              <Link href="/pricing" className="btn btn-primary btn-plain">Upgrade to Pro</Link>
              <button className="btn btn-ghost btn-plain" onClick={() => setModal(null)}>Keep working</button>
            </div>
            {ent && !ent.authenticated && (
              <p className="muted" style={{ marginTop: 14, fontSize: 13 }}>
                Already Pro? <Link href="/login">Sign in</Link> to unlock.
              </p>
            )}
          </div>
        </div>
        </div>
      )}
    </>
  );
}
