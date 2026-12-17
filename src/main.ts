import {
  CandlestickSeries, createChart, CrosshairMode, type CandlestickData, type Logical, type UTCTimestamp,
} from 'lightweight-charts';
import { api } from './api';
import { describe, fmtTime, normalize } from './drawings';
import { fromDisplay, offsetLabel, setZones, toDisplay, zoneLabel } from './tz';
import { BarIndex, DrawingManager } from './manager';
import { ALL_TFS, DEFAULT_CHART, TF_LABEL, TF_SEC, TOOL_INFO, type Bars, type ChartSettings, type Drawing, type Settings, type SessionMode, type SymbolMeta, type TF, DEFAULT_OVERLAYS, defaultSession } from './types';
import { initUi } from './ui';
import { OverlayLayer } from './overlays';
import { JOURNAL_README, dayOf, levelsCsv, stamp, tradeInputs, tradesCsv } from './journal';
import { dropdown, parseDateTime } from './widgets';
import { Replay } from './replay';

const CHUNK = 5000;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- settings -----------------------------------------------------------------------
let settings: Settings = {
  favorites: ['trendline', 'vline', 'rect', 'fib'],
  favBarPos: { x: 10, y: 36 },
  templates: [],
  defaults: {},
  chart: { ...DEFAULT_CHART },
  chartTemplates: [],
  magnet: false,
  stayInDrawMode: false,
};
let settingsTimer = 0;
let settingsDirty = false;
export function saveSettings() {
  settingsDirty = true;
  clearTimeout(settingsTimer);
  settingsTimer = window.setTimeout(flushSettings, 300);
}
function flushSettings(): Promise<void> | undefined {
  clearTimeout(settingsTimer);
  if (!settingsDirty) return;
  settingsDirty = false;
  return api.writeStore('settings', 'settings.json', JSON.stringify(settings, null, 2))
    .catch((e) => { settingsDirty = true; status(`Could not save settings: ${e}`); });
}
/** Problems found while loading, shown once loading finishes (so they aren't overwritten). */
const warnings: string[] = [];
/** Keep a copy of a file that failed to load, so the next save can't destroy it. */
function keepBroken(folder: string, name: string, raw: string) {
  const copy = `${name.replace(/\.json$/, '')}.broken-${Date.now()}.json`;
  api.writeStore(folder, copy, raw).catch(() => {});
  return copy;
}

// ---- chart ---------------------------------------------------------------------------
const chartEl = $('chart');
const chart = createChart(chartEl, {
  autoSize: true,
  layout: { background: { color: '#131722' }, textColor: '#b2b5be', fontSize: 12, attributionLogo: false },
  grid: { vertLines: { color: 'rgba(42,46,57,0.5)' }, horzLines: { color: 'rgba(42,46,57,0.5)' } },
  crosshair: {
    mode: CrosshairMode.Normal,
    vertLine: { color: '#758696', labelBackgroundColor: '#2a2e39' },
    horzLine: { color: '#758696', labelBackgroundColor: '#2a2e39' },
  },
  rightPriceScale: { borderColor: '#2a2e39' },
  timeScale: { borderColor: '#2a2e39', timeVisible: true, secondsVisible: false, rightOffset: 12, barSpacing: 8 },
  localization: { timeFormatter: (t: number) => fmtTime(t) },
});
const series = chart.addSeries(CandlestickSeries, {
  upColor: '#089981', downColor: '#f23645', borderVisible: false, wickUpColor: '#089981', wickDownColor: '#f23645',
});

/** Applies candle colors, canvas and time zone settings to the chart. */
function applyChart(cs: ChartSettings) {
  const clear = 'rgba(0,0,0,0)';
  series.applyOptions({
    upColor: cs.showBody ? cs.upBody : clear,
    downColor: cs.showBody ? cs.downBody : clear,
    borderVisible: cs.showBorders,
    borderUpColor: cs.upBorder,
    borderDownColor: cs.downBorder,
    wickVisible: cs.showWick,
    wickUpColor: cs.upWick,
    wickDownColor: cs.downWick,
  });
  // Legend and axis text: dark on a light background, light on a dark one.
  const light = isLight(cs.background);
  chartEl.parentElement?.style.setProperty('--legend', light ? '#131722' : '#d1d4dc');
  chart.applyOptions({
    layout: { background: { color: cs.background }, textColor: light ? '#434651' : '#b2b5be' },
    grid: { vertLines: { visible: cs.vertGrid, color: cs.vertGridColor }, horzLines: { visible: cs.horzGrid, color: cs.horzGridColor } },
  });
  const zonesChanged = `${cs.timezone}|${cs.dataTz}` !== appliedZones;
  appliedZones = `${cs.timezone}|${cs.dataTz}`;
  setZones(cs.timezone, cs.dataTz);
  queueMicrotask(updateTzCorner);
  if (bars.t.length && sessionKey(cs.dataTz) !== loadedSession) {
    reloadKeepingView().catch((e) => status(`Could not reload candles: ${e}`));
  } else if (zonesChanged && bars.t.length) {
    const r = chart.timeScale().getVisibleLogicalRange();
    series.setData(toData({ t: bars.t, o: bars.o, h: bars.h, l: bars.l, c: bars.c, v: [], at_start: state.atStart, at_end: state.atEnd }));
    if (r) chart.timeScale().setVisibleLogicalRange(r);
  }
  mgr?.redraw();
}
let appliedZones = '';

function isLight(hex: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6;
}

/** How 4H candles are cut for the current symbol, as the backend expects it. */
function sessionMode(): SessionMode {
  return settings.sessions?.[state.symbol] ?? defaultSession(state.symbol);
}
function sessionKey(dataTz = settings.chart.dataTz): string {
  return sessionMode() === 'ny18' ? `ny18:${dataTz}` : 'server';
}
let loadedSession = '';
async function reloadKeepingView() {
  const r = chart.timeScale().getVisibleLogicalRange();
  const following = state.atEnd && r != null && r.to >= bars.t.length - 2;
  const width = r ? Math.max(40, Math.min(400, r.to - r.from)) : 120;
  const center = r ? bars.fromLogical(Math.round((r.from + r.to) / 2)) : null;
  if (following || center == null) await loadWindow('latest', null, width);
  else await loadWindow('around', center, width);
}

const bars = new BarIndex();
const mgr = new DrawingManager(chart, series, bars, chartEl, () => settings);
series.attachPrimitive(mgr);
const overlays = new OverlayLayer(chart, series, bars, () => ({ ...DEFAULT_OVERLAYS, ...(settings.overlays ?? {}) }));
series.attachPrimitive(overlays);
/** The trading day being looked at: the day of the right-most visible candle (journal clock). */
function viewedDay(): string | undefined {
  const r = chart.timeScale().getVisibleLogicalRange();
  if (!bars.t.length) return undefined;
  const i = r ? Math.max(0, Math.min(bars.t.length - 1, Math.round(r.to))) : bars.t.length - 1;
  return dayOf(bars.t[i]);
}
mgr.newJournal = () => ({ day: viewedDay() });

// ---- state ----------------------------------------------------------------------------
const state = {
  symbol: '',
  meta: null as SymbolMeta | null,
  tf: 'H1' as TF,
  atStart: false,
  atEnd: true,
  busy: false,
};

function status(msg: string) {
  $('status').textContent = msg;
  $('status').title = msg;
}

function toData(b: Bars): CandlestickData[] {
  return b.t.map((t, i) => ({ time: toDisplay(t) as UTCTimestamp, open: b.o[i], high: b.h[i], low: b.l[i], close: b.c[i] }));
}

/** Bumped whenever the loaded bars are replaced, so a load that started earlier can tell. */
let barsGen = 0;
function setBars(b: Bars) {
  barsGen++;
  bars.t = b.t; bars.o = b.o; bars.h = b.h; bars.l = b.l; bars.c = b.c;
  bars.tfSec = TF_SEC[state.tf];
  state.atStart = b.at_start;
  state.atEnd = b.at_end;
  series.setData(toData(b));
}

async function loadWindow(mode: 'latest' | 'around', t: number | null, barsVisible = 120) {
  if (replay.active && replay.cut) {
    state.busy = true;
    try {
      loadedSession = sessionKey();
      await replay.reload(mode === 'around' ? t : null, barsVisible);
    } finally {
      state.busy = false;
    }
    return;
  }
  state.busy = true;
  try {
    loadedSession = sessionKey();
    const b = await api.bars(state.symbol, state.tf, mode, t, CHUNK, loadedSession);
    setBars(b);
    const n = b.t.length;
    let to = n + 5;
    if (mode === 'around' && t != null) to = (bars.toLogical(t) ?? n) + barsVisible / 2;
    chart.timeScale().setVisibleLogicalRange({ from: (to - barsVisible) as Logical, to: to as Logical });
  } finally {
    state.busy = false;
  }
  mgr.redraw();
  updateLegend(null);
}

async function loadMore(dir: 'older' | 'newer') {
  if (state.busy || !bars.t.length) return;
  state.busy = true;
  const gen = barsGen;
  try {
    const ts = chart.timeScale();
    if (dir === 'older') {
      const b = await api.bars(state.symbol, state.tf, 'before', bars.t[0], CHUNK, loadedSession);
      // The bars were replaced meanwhile (timeframe change, replay, Go to): this chunk no longer fits.
      if (gen !== barsGen) return;
      // Read the view now, not before the request: it may have moved while waiting.
      const range = ts.getVisibleLogicalRange();
      const added = b.t.length;
      const merged: Bars = {
        t: b.t.concat(bars.t), o: b.o.concat(bars.o), h: b.h.concat(bars.h), l: b.l.concat(bars.l), c: b.c.concat(bars.c),
        v: [], at_start: b.at_start, at_end: state.atEnd,
      };
      setBars(merged);
      if (range) ts.setVisibleLogicalRange({ from: (range.from + added) as Logical, to: (range.to + added) as Logical });
    } else {
      const b = await api.bars(state.symbol, state.tf, 'after', bars.t[bars.t.length - 1], CHUNK, loadedSession);
      if (gen !== barsGen) return;
      const range = ts.getVisibleLogicalRange();
      const merged: Bars = {
        t: bars.t.concat(b.t), o: bars.o.concat(b.o), h: bars.h.concat(b.h), l: bars.l.concat(b.l), c: bars.c.concat(b.c),
        v: [], at_start: state.atStart, at_end: b.at_end,
      };
      setBars(merged);
      if (range) ts.setVisibleLogicalRange(range);
    }
  } finally {
    state.busy = false;
  }
  mgr.redraw();
}

/** The chart applies a new visible range on its next frame and reports the old one until then,
 *  so loading more bars waits until a bar swap has settled. */
let settling = 0;
function settle() {
  settling++;
  requestAnimationFrame(() => requestAnimationFrame(() => { settling--; }));
}
chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
  if (!r || state.busy || settling) return;
  if (r.from < 300 && !state.atStart) loadMore('older');
  else if (r.to > bars.t.length - 300 && !state.atEnd) loadMore('newer');
});

// ---- legend -----------------------------------------------------------------------------
function updateLegend(d: CandlestickData | null) {
  const n = bars.t.length;
  if (!d && n) d = { time: bars.t[n - 1] as UTCTimestamp, open: bars.o[n - 1], high: bars.h[n - 1], low: bars.l[n - 1], close: bars.c[n - 1] };
  const dg = state.meta?.digits ?? 2;
  const f = (x: number) => x.toFixed(dg);
  const head = `<span class="sym">${escapeHtml(state.symbol)}</span><span class="lbl tf">· ${TF_LABEL[state.tf]}</span>`;
  if (!d) { $('legend').innerHTML = head; return; }
  const chg = d.close - d.open;
  const cls = chg >= 0 ? 'up' : 'down';
  const v = (k: string, x: number) => `<span class="lbl">${k}</span><i>${f(x)}</i>`;
  $('legend').innerHTML = `${head}<span class="${cls}">${v('O', d.open)}${v('H', d.high)}${v('L', d.low)}${v('C', d.close)}<i>${chg >= 0 ? '+' : ''}${f(chg)} (${((chg / d.open) * 100).toFixed(2)}%)</i></span>`;
}
chart.subscribeCrosshairMove((p) => updateLegend((p.seriesData.get(series) as CandlestickData) ?? null));

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---- drawings persistence --------------------------------------------------------------------
let drawTimer = 0;
/** The symbol whose drawings are in the manager right now (null while switching). */
let drawingsOwner: string | null = null;
let drawingsDirty = false;
/** File name for a symbol's drawings. Characters the store rejects (e.g. "EURUSD+", "US30 Cash")
 *  are encoded, so every symbol can be saved; plain names stay readable (XAUUSDc.json). */
function drawingsFile(symbol: string) {
  let s = symbol.replace(/[^A-Za-z0-9._-]/g, (c) => `-x${c.charCodeAt(0).toString(16)}-`);
  if (s.startsWith('.')) s = `-x2e-${s.slice(1)}`;
  return `${s}.json`;
}
function serializeDrawings(symbol: string): string {
  const digits = state.meta?.digits ?? 2;
  return JSON.stringify({
    symbol,
    updated: new Date().toISOString(),
    note: 'Times are broker server time. "summary" holds exact prices for each drawing; the other fields are what the app uses.',
    drawings: mgr.drawings.map((d) => ({ summary: describe(d, digits), visibleOn: d.visible, ...d })),
  }, null, 2);
}
// The drawings file can also change from outside (an AI agent proposing levels through the MCP
// server, a git pull). Per file: `seen` = the file as we last read or wrote it (to notice outside
// changes); `base` = our own serialization of what we loaded or saved, the base of the three-way
// merge in the backend's save (src-tauri/src/store.rs). They differ because loading fills in defaults.
const seen = new Map<string, string | null>();
const base = new Map<string, string | null>();
/** Records what is on screen now as the merge base for `owner`'s file. */
const markBase = (owner: string) => base.set(drawingsFile(owner), serializeDrawings(owner));
let saving: Promise<void> = Promise.resolve();
let savingNow = 0;

/** Starts a save of pending edits (if any) and resolves when every queued save is on disk. */
function flushDrawings(): Promise<void> {
  clearTimeout(drawTimer);
  const owner = drawingsOwner;
  if (owner && drawingsDirty) {
    drawingsDirty = false;
    // Captured now, so a symbol switch during the save cannot drop or misdirect it.
    const file = drawingsFile(owner);
    const raw = serializeDrawings(owner);
    savingNow++;
    saving = saving.then(() => saveOnce(owner, file, raw)).finally(() => { savingNow--; });
  }
  return saving;
}

async function saveOnce(owner: string, file: string, raw: string) {
  try {
    const written = await api.saveDrawings(file, raw, base.get(file) ?? null, seen.get(file) ?? null);
    seen.set(file, written);
    base.set(file, raw);
    if (written !== raw && owner === drawingsOwner) {
      // Someone else changed the file meanwhile and the backend merged it in. Show it now, unless
      // the user is editing: then treat it as not seen yet (base = what we sent), so the next save
      // merges it again, or the watcher shows it once the edit is done.
      if (drawingsDirty || mgr.busy || savingNow > 1) seen.set(file, raw);
      else { mgr.replaceFromOutside(parseDrawings(written, file, false)); markBase(owner); announceAi(raw, written); }
    }
    if (owner === drawingsOwner) await exportJournal(owner);
  } catch (e) {
    if (owner === drawingsOwner) drawingsDirty = true;
    status(`Could not save drawings for ${owner}: ${e}`);
  }
}

function announceAi(before: string | null, after: string) {
  const had = new Set(parseDrawings(before ?? '{}', '', false).map((d) => d.id));
  const n = parseDrawings(after, '', false).filter((d) => d.author === 'ai' && !had.has(d.id)).length;
  if (n) status(`${n} drawing(s) proposed by an AI agent (tagged AI). Select one to accept or delete it.`);
}

/** Shows changes made to the drawings file from outside, when nothing local is pending. */
async function watchDrawings() {
  const owner = drawingsOwner;
  if (!owner || drawingsDirty || savingNow || mgr.busy || document.hidden) return;
  const file = drawingsFile(owner);
  const raw = await api.readStore('drawings', file).catch(() => null);
  if (owner !== drawingsOwner || drawingsDirty || savingNow || mgr.busy) return;
  const prev = seen.get(file) ?? null;
  if (!raw || raw === prev) return;
  try { JSON.parse(raw); } catch { return; } // half-written or broken: keep what is on screen
  mgr.replaceFromOutside(parseDrawings(raw, file, false));
  seen.set(file, raw);
  markBase(owner);
  announceAi(prev, raw);
  exportJournal(owner);
}
setInterval(() => { watchDrawings(); }, 2000);

/** view.json (machine-local): what is on screen, so an agent can ask "what am I looking at?". */
let viewTimer = 0;
function writeView() {
  clearTimeout(viewTimer);
  viewTimer = window.setTimeout(() => {
    const r = chart.timeScale().getVisibleLogicalRange();
    const n = bars.t.length;
    if (!state.symbol || !n || !r) return;
    const t0 = bars.t[Math.max(0, Math.min(n - 1, Math.round(r.from)))];
    const t1 = bars.t[Math.max(0, Math.min(n - 1, Math.round(r.to)))];
    api.writeState('view.json', JSON.stringify({
      symbol: state.symbol, timeframe: state.tf, from_server: t0, to_server: t1,
      from_utc3: stamp(t0), to_utc3: stamp(t1), viewed_day: dayOf(t1), last_close: bars.c[n - 1],
      selected: mgr.selected ? describe(mgr.selected, state.meta?.digits ?? 2) : null,
      // In bar replay the user only sees candles up to this time: don't reveal what comes after.
      replay: replay.active && replay.cut ? { until_server: replay.cut, until_utc3: stamp(replay.cut) } : null,
      updated: new Date().toISOString(),
    }, null, 2)).catch(() => {});
  }, 1000);
}
chart.timeScale().subscribeVisibleLogicalRangeChange(writeView);

/** Bottom-right corner (below the price axis): the time zone the chart is shown in, e.g. UTC+3. */
const tzCorner = $('tzcorner');
function updateTzCorner() {
  const n = bars.t.length;
  const ts = chart.timeScale();
  tzCorner.style.width = `${chart.priceScale('right').width()}px`;
  tzCorner.style.height = `${ts.height()}px`;
  if (!n) { tzCorner.textContent = ''; return; }
  const r = ts.getVisibleLogicalRange();
  const i = r ? Math.max(0, Math.min(n - 1, Math.round(r.to))) : n - 1;
  const label = offsetLabel(bars.t[i]);
  if (tzCorner.textContent !== label) tzCorner.textContent = label;
  tzCorner.title = `Chart time zone: ${zoneLabel()} (click to change)`;
}
chart.timeScale().subscribeVisibleLogicalRangeChange(updateTzCorner);
chart.timeScale().subscribeSizeChange(updateTzCorner);
new ResizeObserver(updateTzCorner).observe($('chart'));
mgr.onChange = () => {
  if (!drawingsOwner) return;
  drawingsDirty = true;
  clearTimeout(drawTimer);
  drawTimer = window.setTimeout(flushDrawings, 400);
};
/** Rewrites <journal home>/journal/<SYMBOL>_levels.csv and _trades.csv from the drawings. */
let readmeWritten = false;
/** Where the CSV exports go (shown in help texts; set from the backend at start). */
let journalDir = 'the journal folder';
async function exportJournal(symbol: string) {
  if (symbol !== drawingsOwner) return;
  const list = mgr.drawings.map((d) => JSON.parse(JSON.stringify(d)) as Drawing);
  const digits = state.meta?.digits ?? 2;
  const base = drawingsFile(symbol).replace(/\.json$/, '');
  try {
    const outcomes = await api.tradeOutcomes(symbol, tradeInputs(list));
    await api.writeStore('journal', `${base}_levels.csv`, levelsCsv(list, digits));
    await api.writeStore('journal', `${base}_trades.csv`, tradesCsv(list, outcomes, digits, symbol));
    if (!readmeWritten) { readmeWritten = true; await api.writeStore('journal', 'README.txt', JOURNAL_README); }
  } catch (e) {
    status(`Could not write the journal export: ${e}`);
  }
}

async function readDrawings(symbol: string): Promise<Drawing[]> {
  const file = drawingsFile(symbol);
  const raw = await api.readStore('drawings', file);
  seen.set(file, raw);
  return raw ? parseDrawings(raw, file, true) : [];
}

/** Parses a drawings file. With `report`, problems are shown and a copy of the file is kept. */
function parseDrawings(raw: string, file: string, report: boolean): Drawing[] {
  let items: unknown[];
  try {
    const parsed = JSON.parse(raw);
    items = Array.isArray(parsed?.drawings) ? parsed.drawings : [];
  } catch (e) {
    if (report) {
      const copy = keepBroken('drawings', file, raw);
      warnings.push(`Could not read ${file} (${e}). A copy was kept as ${copy}.`);
    }
    return [];
  }
  const list: Drawing[] = [];
  let bad = 0;
  for (const x of items as (Drawing & { summary?: unknown; visibleOn?: unknown })[]) {
    try {
      const { summary: _s, visibleOn: _v, ...d } = x;
      if (!Array.isArray(d.points) || !d.type) throw new Error('missing fields');
      list.push(normalize(d as Drawing));
    } catch { bad++; }
  }
  if (bad && report) {
    const copy = keepBroken('drawings', file, raw);
    warnings.push(`Skipped ${bad} unreadable drawing(s) in ${file}. The original was kept as ${copy}.`);
  }
  return list;
}

// ---- symbol / timeframe -------------------------------------------------------------------------
let openSeq = 0;
async function openSymbol(name: string) {
  const seq = ++openSeq;
  do await flushDrawings(); while (drawingsDirty && drawingsOwner);
  // Nothing is saved until the new symbol's drawings are in place, so one symbol's drawings
  // can never be written to another symbol's file.
  drawingsOwner = null;
  replay.cancel();
  status(`Loading ${name}… (the first load reads the CSV and can take a few seconds)`);
  const [meta, list] = await Promise.all([api.openSymbol(name), readDrawings(name)]);
  if (seq !== openSeq) return; // a newer symbol was picked meanwhile
  mgr.setDrawings(list);
  drawingsOwner = name;
  drawingsDirty = false;
  state.symbol = name;
  state.meta = meta;
  symbolDD.setValue(name);
  mgr.digits = meta.digits;
  markBase(name);
  series.applyOptions({ priceFormat: { type: 'price', precision: meta.digits, minMove: 1 / 10 ** meta.digits } });
  if (!meta.timeframes.includes(state.tf)) state.tf = meta.timeframes.includes('H1') ? 'H1' : meta.timeframes[0];
  mgr.tf = state.tf;
  settings.symbol = name;
  saveSettings();
  renderTfs();
  replay.setTimeframes(meta.timeframes);
  await loadWindow('latest', null);
  exportJournal(name);
  const done = `${meta.count.toLocaleString()} bars · ${fmtTime(meta.first).slice(0, 10)} → ${fmtTime(meta.last).slice(0, 10)}`;
  status(warnings.length ? `⚠ ${warnings.splice(0).join(' ')}` : done);
}

async function setTf(tf: TF) {
  if (tf === state.tf) return;
  const ts = chart.timeScale();
  const r = ts.getVisibleLogicalRange();
  const following = state.atEnd && r != null && r.to >= bars.t.length - 2;
  const width = r ? Math.max(40, Math.min(400, r.to - r.from)) : 120;
  const center = r ? bars.fromLogical(Math.round((r.from + r.to) / 2)) : null;
  state.tf = tf;
  mgr.tf = tf;
  settings.tf = tf;
  saveSettings();
  renderTfs();
  if (following || center == null) await loadWindow('latest', null, width);
  else await loadWindow('around', center, width);
  ui.refresh();
}

function renderTfs() {
  const box = $('tfs');
  box.innerHTML = '';
  for (const tf of state.meta?.timeframes ?? ALL_TFS) {
    const b = document.createElement('button');
    b.className = `btn tf${tf === state.tf ? ' active' : ''}`;
    b.textContent = TF_LABEL[tf];
    b.onclick = () => setTf(tf);
    box.appendChild(b);
  }
}

const symbolDD = dropdown([], () => state.symbol, (v) => { if (v !== state.symbol) openSymbol(v); }, 'symbol');
$('symbolBox').appendChild(symbolDD);
$('latestBtn').onclick = () => loadWindow('latest', null);
const gotoInput = $<HTMLInputElement>('goto');
function gotoDate() {
  const t = parseDateTime(gotoInput.value);
  gotoInput.classList.toggle('bad', t == null);
  if (t == null) return;
  if (replay.active) replay.start(fromDisplay(t));
  else loadWindow('around', fromDisplay(t));
}
$('gotoBtn').onclick = gotoDate;
gotoInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') gotoDate(); });

// ---- copy for AI ----------------------------------------------------------------------------------
function aiText(): string {
  const digits = state.meta?.digits ?? 2;
  const r = chart.timeScale().getVisibleLogicalRange();
  const lines = [
    `Chart: ${state.symbol}, currently viewing ${TF_LABEL[state.tf]}. All times below are broker server time (data time zone: ${settings.chart.dataTz}); the chart is displayed in ${zoneLabel()}.`,
  ];
  lines.push(sessionMode() === 'ny18'
    ? '4H candles start at 18:00 New York time (the gold session open), not at server midnight as in MT5.'
    : '4H candles start at server midnight, as in MT5.');
  if (r && bars.t.length) {
    lines.push(`Visible range: ${fmtTime(bars.fromLogical(Math.max(0, Math.round(r.from))))} → ${fmtTime(bars.fromLogical(Math.min(bars.t.length - 1, Math.round(r.to))))}. Last close: ${bars.c[bars.c.length - 1]?.toFixed(digits)}.`);
  }
  lines.push(`Each drawing may carry a journal "day" (UTC+3) and a "role" (kl, t1-t3, wrong, range_hi/lo, bias_bull/bear). The same data is exported as CSV in ${journalDir}.`);
  lines.push(`Drawings (${mgr.drawings.length}):`);
  mgr.drawings.forEach((d, i) => {
    const { tool, label, ...rest } = describe(d, digits) as Record<string, unknown>;
    const vis = d.visible.length === ALL_TFS.length ? 'all timeframes' : d.visible.map((t) => TF_LABEL[t]).join(', ');
    lines.push(`${i + 1}. ${TOOL_INFO[d.type].name}${label ? ` "${label}"` : ''}: ${JSON.stringify(rest)} (visible on ${vis})`);
  });
  return lines.join('\n');
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

$('copyAi').onclick = async () => {
  await copyText(aiText());
  status(`Copied ${mgr.drawings.length} drawings for AI`);
};

// ---- bar replay ------------------------------------------------------------------------------------
const replay = new Replay({
  chart, series, bars,
  symbol: () => state.symbol,
  tf: () => state.tf,
  timeframes: () => state.meta?.timeframes ?? ALL_TFS,
  session: () => sessionKey(),
  atStart: () => state.atStart,
  setBars: (b) => { settle(); setBars(b); },
  changed: () => { mgr.redraw(); overlays.redraw(); updateLegend(null); },
  status,
  exit: (t) => (t ? loadWindow('around', t) : loadWindow('latest', null)),
  moved: () => writeView(),
}, $('chartwrap'), $('replayBtn'));

// ---- keyboard --------------------------------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  if (!$('modal').hidden) return;
  if (replay.handleKey(e) || mgr.handleKey(e)) e.preventDefault();
});

// ---- UI (toolbars, properties) ------------------------------------------------------------------------
const ui = initUi({ mgr, settings: () => settings, saveSettings, conv: () => mgr.conv(), tf: () => state.tf, symbol: () => state.symbol, applyChart, redrawOverlays: () => overlays.redraw(), journalDir: () => journalDir });
$('chartSettings').onclick = () => ui.openChartSettings();
tzCorner.onclick = () => ui.openChartSettings('tz');
{ const onSel = mgr.onSelect; mgr.onSelect = () => { onSel(); writeView(); }; }

// ---- start -----------------------------------------------------------------------------------------
(async () => {
  const raw = await api.readStore('settings', 'settings.json').catch(() => null);
  if (raw) {
    try {
      const loaded = JSON.parse(raw);
      settings = { ...settings, ...loaded, chart: { ...DEFAULT_CHART, ...(loaded.chart ?? {}) }, chartTemplates: loaded.chartTemplates ?? [] };
      settings.templates = (settings.templates ?? []).filter((t) => t && t.type && t.style);
      for (const t of settings.templates) t.style = normalize({ type: t.type, style: t.style } as Drawing).style;
    } catch (e) {
      const copy = keepBroken('settings', 'settings.json', raw);
      warnings.push(`Could not read settings.json (${e}); using defaults. A copy was kept as ${copy}.`);
    }
  }
  applyChart(settings.chart);
  ui.refresh();
  api.paths().then((p) => { journalDir = `${p.store.replace(/\/$/, '')}/journal/`; }).catch(() => {});
  const syms = await api.listSymbols();
  symbolDD.setOptions(syms.map((s) => [s.name, s.name]));
  if (!syms.length) {
    const p = await api.paths();
    status(`No MT5 bar CSV files found in ${p.data}`);
    return;
  }
  if (settings.tf) state.tf = settings.tf;
  const start = syms.find((s) => s.name === settings.symbol)?.name ?? syms.find((s) => s.name.startsWith('XAU'))?.name ?? syms[0].name;
  await openSymbol(start);
})().catch((e) => status(`Error: ${e}`));

window.addEventListener('beforeunload', () => { flushDrawings(); flushSettings(); });
// In the desktop app, finish writing before the window closes.
api.onClose(async () => { await Promise.all([flushDrawings(), flushSettings()]); });

// Exposed for automated tests in the browser build.
(window as unknown as { chartdesk: unknown }).chartdesk = { mgr, chart, series, bars, state, aiText, openSymbol, replay };
