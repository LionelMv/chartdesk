import { mergeFiles } from './merge';
// Backend access. Inside the desktop app this calls the Rust commands; in a plain
// browser (for development and automated tests) it falls back to sample JSON files
// in public/dev and localStorage.
import type { Bars, SymbolMeta, TF } from './types';
import type { Outcome } from './journal';

const inTauri = '__TAURI_INTERNALS__' in window;

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

// ---- browser fallback -------------------------------------------------------
const devCache = new Map<string, Promise<{ digits: number; base_sec: number; bars: Bars }>>();
function devFrame(symbol: string, tf: string, session = 'server') {
  const key = `${symbol}_${tf}${tf === 'H4' && session.startsWith('ny18') ? '_ny18' : ''}`;
  if (!devCache.has(key)) devCache.set(key, fetch(`/dev/${key}.json`).then((r) => r.json()));
  return devCache.get(key)!;
}
function sliceBars(b: Bars, lo: number, hi: number): Bars {
  return {
    t: b.t.slice(lo, hi), o: b.o.slice(lo, hi), h: b.h.slice(lo, hi), l: b.l.slice(lo, hi),
    c: b.c.slice(lo, hi), v: b.v.slice(lo, hi), at_start: lo === 0, at_end: hi === b.t.length,
  };
}
export interface ReplayOut { cut: number; end: boolean; bars: Bars }
const lowerBound = (t: number[], x: number) => { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; } return lo; };
/** Same rules as data.rs (replay_move / replay_window), for the browser build. */
function devReplay(base: Bars, bs: number, frame: Bars, step: Bars, cut: number, action: string, count: number): ReplayOut {
  const end = (f: Bars, i: number) => {
    const next = i + 1 < f.t.length ? f.t[i + 1] : Infinity;
    const j = lowerBound(base.t, next) - 1;
    return j >= 0 ? base.t[j] + bs : f.t[i] + bs;
  };
  const last = base.t[base.t.length - 1] + bs;
  if (action === 'start') {
    const i = lowerBound(frame.t, cut + 1) - 1;
    cut = end(frame, Math.max(0, i));
  } else if (action === 'next' || action === 'prev') {
    const k = lowerBound(step.t, cut) - 1;
    if (action === 'next') {
      if (k < 0) cut = end(step, 0);
      else { const e = end(step, k); cut = cut < e ? e : k + 1 < step.t.length ? end(step, k + 1) : cut; }
    } else if (k >= 1) cut = end(step, k - 1);
  }
  cut = Math.min(cut, last);
  const k = lowerBound(frame.t, cut), lo = Math.max(0, k - count);
  const b = sliceBars(frame, lo, k);
  if (k > 0 && end(frame, k - 1) > cut) {
    const a = lowerBound(base.t, frame.t[k - 1]), z = lowerBound(base.t, cut - bs + 1);
    for (const key of ['t', 'o', 'h', 'l', 'c', 'v'] as const) b[key].pop();
    if (a < z) {
      b.t.push(frame.t[k - 1]); b.o.push(base.o[a]); b.c.push(base.c[z - 1]);
      b.h.push(Math.max(...base.h.slice(a, z))); b.l.push(Math.min(...base.l.slice(a, z))); b.v.push(0);
    }
  }
  b.at_end = true;
  return { cut, end: cut >= last, bars: b };
}
const DEV_TFS: TF[] = ['M15', 'H1', 'H4', 'D1'];

// ---- API ---------------------------------------------------------------------
export const api = {
  inTauri,
  /** Run `save` before the desktop window closes (gives up after 3 s so closing never hangs). */
  async onClose(save: () => Promise<unknown>) {
    if (!inTauri) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.onCloseRequested(async (e) => {
      e.preventDefault();
      await Promise.race([save().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
      await win.destroy();
    });
  },

  async paths(): Promise<{ data: string; store: string }> {
    if (!inTauri) return { data: '(browser)', store: '(localStorage)' };
    return invoke('get_paths');
  },

  async listSymbols(): Promise<{ name: string; files: string[] }[]> {
    if (!inTauri) return [{ name: 'XAUUSDc', files: [] }];
    return invoke('list_symbols');
  },

  async openSymbol(symbol: string): Promise<SymbolMeta> {
    if (!inTauri) {
      const f = await devFrame(symbol, 'H1');
      return { name: symbol, digits: f.digits, base_sec: f.base_sec, count: f.bars.t.length, first: f.bars.t[0], last: f.bars.t[f.bars.t.length - 1], timeframes: DEV_TFS };
    }
    return invoke('open_symbol', { symbol });
  },

  async bars(symbol: string, tf: TF, mode: 'latest' | 'before' | 'after' | 'around', t: number | null, count: number, session = 'server'): Promise<Bars> {
    if (!inTauri) {
      const b = (await devFrame(symbol, tf, session)).bars;
      const n = b.t.length;
      const lower = (x: number) => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (b.t[m] < x) lo = m + 1; else hi = m; } return lo; };
      if (mode === 'before' && t != null) { const hi = lower(t); return sliceBars(b, Math.max(0, hi - count), hi); }
      if (mode === 'after' && t != null) { const lo = lower(t + 1); return sliceBars(b, lo, Math.min(n, lo + count)); }
      if (mode === 'around' && t != null) { const mid = lower(t); const hi = Math.min(n, Math.max(0, mid - (count >> 1)) + count); return sliceBars(b, Math.max(0, hi - count), hi); }
      return sliceBars(b, Math.max(0, n - count), n);
    }
    return invoke('get_bars', { symbol, tf, mode, t, count, session });
  },

  /** Bar replay: moves the cut (start | next | prev | none) and returns the bars that exist then. */
  async replay(symbol: string, tf: TF, session: string, cut: number, action: 'start' | 'next' | 'prev' | 'none', stepTf: TF, count: number): Promise<ReplayOut> {
    if (!inTauri) {
      // Browser build: the finest sample frame (M15) stands in for M1.
      const base = (await devFrame(symbol, 'M15')).bars, bs = 900;
      const frame = (await devFrame(symbol, tf, session)).bars;
      const step = (await devFrame(symbol, stepTf, session)).bars;
      return devReplay(base, bs, frame, step, cut, action, count);
    }
    return invoke('replay_bars', { symbol, tf, session, cut, action, stepTf, count });
  },

  /** Replays long/short positions on the symbol's M1 data (desktop app only). */
  async tradeOutcomes(symbol: string, trades: { id: string; long: boolean; t0: number; t1: number; entry: number; stop: number; target: number }[]): Promise<Outcome[]> {
    if (!inTauri || !trades.length) return [];
    return invoke('trade_outcomes', { symbol, trades });
  },

  /** Machine-local state for other tools (not part of the journal). */
  async writeState(name: string, content: string): Promise<void> {
    if (!inTauri) { localStorage.setItem(`chartdesk-state/${name}`, content); return; }
    return invoke('write_state', { name, content });
  },

  /** Saves a drawings file, merged with changes made on disk since `seen`; returns what was written. */
  async saveDrawings(name: string, content: string, base: string | null, seen: string | null): Promise<string> {
    if (!inTauri) {
      const key = `chartdesk/drawings/${name}`;
      const merged = mergeFiles(base, seen, content, localStorage.getItem(key));
      localStorage.setItem(key, merged);
      return merged;
    }
    return invoke('save_drawings', { name, content, base, seen });
  },

  async readStore(folder: string, name: string): Promise<string | null> {
    if (!inTauri) return localStorage.getItem(`chartdesk/${folder}/${name}`);
    return invoke('read_store', { folder, name });
  },

  async writeStore(folder: string, name: string, content: string): Promise<void> {
    if (!inTauri) { localStorage.setItem(`chartdesk/${folder}/${name}`, content); return; }
    return invoke('write_store', { folder, name, content });
  },
};
