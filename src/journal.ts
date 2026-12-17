// Journal data: trading days, sessions and CSV exports of the user's markings.
// The journal clock is UTC+3 (the user's clock and the one the bias journal uses);
// saved drawings keep broker server times, these helpers convert.

import { pointSize, positionPrices } from './drawings';
import { brokerToUtc, usDst, utcToBroker } from './tz';
import { ROLES, type Drawing } from './types';

const J = 3 * 3600; // journal clock = UTC+3
const pad = (n: number) => String(n).padStart(2, '0');

/** Broker time -> seconds on the journal clock (as if it were UTC). */
export const toJournal = (brokerT: number) => brokerToUtc(brokerT) + J;
/** Journal-clock seconds -> broker time. */
export const fromJournal = (j: number) => utcToBroker(j - J);

export function dayOf(brokerT: number): string {
  const d = new Date(toJournal(brokerT) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export function hm(brokerT: number): string {
  const d = new Date(toJournal(brokerT) * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
export function stamp(brokerT: number): string {
  return `${dayOf(brokerT)} ${hm(brokerT)}`;
}
function serverStamp(brokerT: number): string {
  return new Date(brokerT * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

/** Session times of a journal day, as broker times (UTC+3 below). Asia runs from the session open
 *  (18:00 New York) through the 08:45 15m candle: 01:00-09:00 while New York is on summer time,
 *  02:00-10:00 otherwise (end exclusive, so 15m, 30m and 1H give the same high and low).
 *  The trading window is 07:00-14:00, or 08:00-15:00. */
export function sessionsOf(day: string) {
  const midnight = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 1000; // journal clock
  const dst = usDst(midnight - J + 12 * 3600);
  const at = (h: number) => fromJournal(midnight + h * 3600);
  const late = dst ? 0 : 1; // an hour later when New York is on winter time
  return { dst, asia: [at(1 + late), at(9 + late)] as const, window: [at(7 + late), at(14 + late)] as const };
}

export const roleOf = (d: Drawing) => d.journal?.role ?? '';
export const roleTag = (d: Drawing) => ROLES.find((r) => r[0] === roleOf(d))?.[2] ?? '';
export const roleLabel = (d: Drawing) => ROLES.find((r) => r[0] === roleOf(d))?.[1] ?? '';
const isPosition = (d: Drawing) => d.type === 'long' || d.type === 'short';
/** The day a drawing belongs to: set explicitly, else a position's entry day, else its first point's day. */
export const drawingDay = (d: Drawing) => d.journal?.day || dayOf(d.points[0].time);

// ---- CSV ------------------------------------------------------------------------------
function csv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

/** Every non-position drawing with its day, role and exact prices. */
export function levelsCsv(drawings: Drawing[], digits: number): string {
  const P = (x: number) => x.toFixed(digits);
  const rows: (string | number)[][] = [['date', 'role', 'tool', 'price', 'top', 'bottom', 'from_utc3', 'to_utc3', 'from_server', 'to_server', 'label', 'drawing_id']];
  const list = drawings.filter((d) => !isPosition(d)).sort((a, b) => drawingDay(a).localeCompare(drawingDay(b)) || a.points[0].time - b.points[0].time);
  for (const d of list) {
    const p = d.points;
    const t0 = Math.min(...p.map((x) => x.time)), t1 = Math.max(...p.map((x) => x.time));
    const prices = p.map((x) => x.price);
    const flat = d.type === 'hline' || d.type === 'hray' || d.type === 'text' || (d.type === 'trendline' && prices[0] === prices[1]);
    const zone = d.type === 'rect' || d.type === 'fib';
    rows.push([
      drawingDay(d), roleOf(d), d.type,
      flat ? P(prices[0]) : d.type === 'trendline' ? `${P(prices[0])}->${P(prices[1])}` : '',
      zone ? P(Math.max(...prices)) : '', zone ? P(Math.min(...prices)) : '',
      d.type === 'hline' ? '' : stamp(t0), d.type === 'hline' || t1 === t0 ? '' : stamp(t1),
      d.type === 'hline' ? '' : serverStamp(t0), d.type === 'hline' || t1 === t0 ? '' : serverStamp(t1),
      d.text ?? '', d.id,
    ]);
  }
  return csv(rows);
}

export interface Outcome { id: string; result: 'unfilled' | 'tp' | 'sl' | 'open'; fill_t: number | null; exit_t: number | null; r: number | null; max_r: number | null }

export function tradeInputs(drawings: Drawing[]) {
  return drawings.filter(isPosition).map((d) => {
    const q = positionPrices(d);
    return { id: d.id, long: d.type === 'long', t0: q.t0, t1: q.t1, entry: q.entry, stop: q.stop, target: q.target };
  });
}

/** Long/short drawings as rows in the shape of the bias study's trades.csv, plus exact prices. */
export function tradesCsv(drawings: Drawing[], outcomes: Outcome[], digits: number, symbol: string): string {
  const P = (x: number) => x.toFixed(digits);
  const ps = pointSize(digits);
  const rows: (string | number)[][] = [[
    'date', 'idea', 'direction', 'day_bias', 'vs_bias', 'model', 'trigger_journal', 'time_journal', 'sl_points', 'result_R',
    'filled', 'in_window', 'sl_le_1000', 'data_check', 'open_question',
    'entry', 'stop', 'target', 'rr', 'max_R', 'fill_utc3', 'exit_utc3', 'entry_server', 'symbol', 'drawing_id',
  ]];
  const bias = new Map<string, string>();
  for (const d of drawings) if (roleOf(d) === 'bias_bull' || roleOf(d) === 'bias_bear') bias.set(drawingDay(d), roleOf(d) === 'bias_bull' ? 'bullish' : 'bearish');
  const positions = drawings.filter(isPosition).sort((a, b) => a.points[0].time - b.points[0].time);
  const perDay = new Map<string, number>();
  for (const d of positions) {
    const q = positionPrices(d);
    const day = drawingDay(d);
    const n = (perDay.get(day) ?? 0) + 1;
    perDay.set(day, n);
    const o = outcomes.find((x) => x.id === d.id);
    const dir = d.type === 'long' ? 'buy' : 'sell';
    const b = bias.get(day) ?? '';
    const risk = Math.abs(q.entry - q.stop);
    const slPts = Math.round(risk / ps);
    const rr = risk ? Math.abs(q.target - q.entry) / risk : 0;
    const w = sessionsOf(day).window;
    const r2 = (x: number | null | undefined) => (x == null ? '' : Number(x.toFixed(2)));
    let check = 'not checked (no M1 data)';
    if (o) {
      check = o.result === 'tp' ? `ChartDesk M1: target hit ${hm(o.exit_t!)}`
        : o.result === 'sl' ? `ChartDesk M1: stop hit ${hm(o.exit_t!)}`
        : o.result === 'open' ? `ChartDesk M1: neither hit by ${hm(q.t1)} (marked at close)`
        : 'ChartDesk M1: entry price not reached';
    }
    rows.push([
      day, d.journal?.idea || d.text || `Idea ${n}`, dir, b, b ? ((b === 'bullish') === (dir === 'buy') ? 'with' : 'against') : '',
      d.journal?.model ?? '', d.journal?.note ?? '', hm(q.t0), slPts, o && o.result !== 'unfilled' ? r2(o.r) : '',
      o ? (o.result === 'unfilled' ? 'no' : 'yes') : '', q.t0 >= w[0] && q.t0 < w[1] ? 'yes' : 'no', slPts <= 1000 ? 'yes' : 'no', check, '',
      P(q.entry), P(q.stop), P(q.target), r2(rr), r2(o?.max_r), o?.fill_t ? stamp(o.fill_t) : '', o?.exit_t ? stamp(o.exit_t) : '',
      serverStamp(q.t0), symbol, d.id,
    ]);
  }
  return csv(rows);
}

export const JOURNAL_README = `ChartDesk journal exports (rewritten every time drawings change; do not edit by hand)

Times: *_utc3 / date / time_journal = journal clock UTC+3. *_server = broker server time.
Prices are the broker's own (the same data the CSV export and an EA use).

<SYMBOL>_levels.csv  one row per drawing (not positions)
  date        trading day the marking belongs to (set in the drawing's Journal tab)
  role        kl | t1 | t2 | t3 | wrong | range_hi | range_lo | bias_bull | bias_bear | (empty)
  tool        trendline | hline | hray | vline | rect | fib | text
  price       level (horizontal) or "a->b" for a sloped trend line
  top/bottom  zone edges (rectangles, fibs)

<SYMBOL>_trades.csv  one row per long/short drawing, columns as the bias study's trades.csv, then:
  entry, stop, target, rr, max_R (best excursion before exit), fill_utc3, exit_utc3, entry_server, symbol, drawing_id
  result_R / data_check come from replaying the position on M1 data: fill when price trades at the
  entry, then the first of stop or target (a bar touching both counts as the stop).
  day_bias / vs_bias come from a drawing with role bias_bull / bias_bear on the same day.
`;
