// Chart overlays computed from the loaded candles: Asia high/low, the trading window,
// CRT markers and swing highs/lows. Toggled in the top bar (Overlays menu).

import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { BarIndex } from './manager';
import { dayOf, hm, sessionsOf } from './journal';
import { FONT } from './drawings';
import type { Overlays } from './types';

const UP = '#089981', DOWN = '#f23645', AMBER = '#f7a600', MUTED = '#787b86';

export type CrtType = 'inside' | 'engulf' | 'outside';
export interface Crt { i: number; dir: 1 | -1; type: CrtType; hammer: '' | 'hammer' | 'inverted hammer' }
export interface Swing { i: number; high: boolean; price: number; swept: number | null; broken: number | null }

/** CRT on candle i (C2) against candle i-1 (C1). Bearish: C2 takes C1's high and closes back below
 *  it (inside: above C1's low, engulf: below it). Bullish mirror. Outside: C2 takes both sides,
 *  direction = C2's colour. */
export function crtAt(b: BarIndex, i: number): Crt | null {
  if (i < 1) return null;
  const h1 = b.h[i - 1], l1 = b.l[i - 1];
  const o = b.o[i], h = b.h[i], l = b.l[i], c = b.c[i];
  const hi = h > h1, lo = l < l1;
  let dir: 1 | -1, type: CrtType;
  // engulf = swept one side and closed beyond the other (so both sides traded); outside = both
  // sides traded but closed inside C1 (direction = C2's colour); inside = one side swept, closed back in.
  if (hi && lo) {
    if (c > h1) { dir = 1; type = 'engulf'; }
    else if (c < l1) { dir = -1; type = 'engulf'; }
    else { dir = c >= o ? 1 : -1; type = 'outside'; }
  }
  else if (hi && c < h1) { dir = -1; type = 'inside'; }
  else if (lo && c > l1) { dir = 1; type = 'inside'; }
  else return null;
  const body = Math.abs(c - o), up = h - Math.max(o, c), dn = Math.min(o, c) - l;
  const hammer = h > l && dn >= 2 * body && up <= body ? 'hammer' : h > l && up >= 2 * body && dn <= body ? 'inverted hammer' : '';
  return { i, dir, type, hammer };
}

/** Swing highs/lows (2 candles each side) and what happened to them later:
 *  swept = a wick through that closed back; broken = a candle closed through (body close). */
export function swings(b: BarIndex): Swing[] {
  const n = b.t.length, out: Swing[] = [];
  for (let j = 2; j < n - 2; j++) {
    for (const high of [true, false]) {
      const v = high ? b.h : b.l;
      const x = v[j];
      const isPivot = high
        ? x > v[j - 1] && x > v[j - 2] && x >= v[j + 1] && x >= v[j + 2]
        : x < v[j - 1] && x < v[j - 2] && x <= v[j + 1] && x <= v[j + 2];
      if (!isPivot) continue;
      const s: Swing = { i: j, high, price: x, swept: null, broken: null };
      for (let k = j + 1; k < n; k++) {
        const through = high ? b.c[k] > x : b.c[k] < x;
        if (through) { s.broken = k; break; }
        const wick = high ? b.h[k] > x : b.l[k] < x;
        if (wick && s.swept == null) s.swept = k;
      }
      out.push(s);
    }
  }
  return out;
}

export class OverlayLayer implements ISeriesPrimitive<Time> {
  private requestUpdate?: () => void;
  private cacheKey = '';
  private crts: (Crt | null)[] = [];
  private sw: Swing[] = [];
  private readonly views: IPrimitivePaneView[];

  constructor(
    private chart: IChartApi,
    private series: ISeriesApi<'Candlestick'>,
    private bars: BarIndex,
    private opts: () => Overlays,
  ) {
    const self = this;
    this.views = [
      { zOrder: () => 'bottom', renderer: () => ({ draw(t) { t.useMediaCoordinateSpace(({ context, mediaSize }) => self.drawBack(context, mediaSize.height)); } }) },
      { zOrder: () => 'normal', renderer: () => ({ draw(t) { t.useMediaCoordinateSpace(({ context, mediaSize }) => self.drawFront(context, mediaSize.width)); } }) },
    ];
  }

  attached(p: SeriesAttachedParameter<Time>) { this.requestUpdate = p.requestUpdate; }
  detached() { this.requestUpdate = undefined; }
  paneViews() { return this.views; }
  redraw() { this.requestUpdate?.(); }

  private compute() {
    const b = this.bars;
    // The last candle's prices are part of the key: in bar replay it is still forming.
    const n = b.t.length;
    const key = `${n}|${b.t[0]}|${b.t[n - 1]}|${b.tfSec}|${b.h[n - 1]}|${b.l[n - 1]}|${b.c[n - 1]}`;
    if (key === this.cacheKey) return;
    this.cacheKey = key;
    this.crts = b.t.map((_, i) => crtAt(b, i));
    this.sw = swings(b);
  }

  private range(): [number, number] | null {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.bars.t.length;
    if (!r || !n) return null;
    return [Math.max(0, Math.floor(r.from) - 1), Math.min(n - 1, Math.ceil(r.to) + 1)];
  }
  private x(i: number) { return this.chart.timeScale().logicalToCoordinate(i as Logical); }
  private y(p: number) { return this.series.priceToCoordinate(p); }
  private half() { return this.chart.timeScale().options().barSpacing / 2; }

  /** First bar index with time >= t. */
  private idx(t: number) {
    const a = this.bars.t;
    let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < t) lo = m + 1; else hi = m; }
    return lo;
  }

  private days(r: [number, number]): string[] {
    const out: string[] = [];
    let d = dayOf(this.bars.t[r[0]]);
    const last = dayOf(this.bars.t[r[1]]);
    for (let k = 0; k < 400 && d <= last; k++) {
      out.push(d);
      const next = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + 1));
      d = next.toISOString().slice(0, 10);
    }
    return out;
  }

  private intraday() { return this.bars.tfSec <= 3600; }

  private drawBack(ctx: CanvasRenderingContext2D, h: number) {
    const o = this.opts();
    const r = this.range();
    if (!o.window || !r || !this.intraday()) return;
    ctx.fillStyle = 'rgba(41, 98, 255, 0.07)';
    for (const day of this.days(r)) {
      const w = sessionsOf(day).window;
      const i0 = this.idx(w[0]), i1 = this.idx(w[1]) - 1;
      if (i1 < i0) continue;
      const x0 = this.x(i0), x1 = this.x(i1);
      if (x0 == null || x1 == null) continue;
      ctx.fillRect(x0 - this.half(), 0, x1 - x0 + 2 * this.half(), h);
    }
  }

  private drawFront(ctx: CanvasRenderingContext2D, w: number) {
    const o = this.opts();
    const r = this.range();
    if (!r || !(o.asia || o.crt || o.swings)) return;
    this.compute();
    ctx.save();
    ctx.font = `10px ${FONT}`;
    ctx.textBaseline = 'middle';
    if (o.asia && this.intraday()) this.drawAsia(ctx, r);
    if (o.swings) this.drawSwings(ctx, r, w);
    if (o.crt) this.drawCrts(ctx, r);
    ctx.restore();
  }

  private drawAsia(ctx: CanvasRenderingContext2D, r: [number, number]) {
    const b = this.bars;
    for (const day of this.days(r)) {
      const s = sessionsOf(day);
      const i0 = this.idx(s.asia[0]), i1 = this.idx(s.asia[1]) - 1;
      if (i1 < i0) continue;
      let hi = i0, lo = i0;
      for (let i = i0; i <= i1; i++) { if (b.h[i] > b.h[hi]) hi = i; if (b.l[i] < b.l[lo]) lo = i; }
      const end = Math.max(i1, this.idx(s.window[1]) - 1);
      for (const [i, price, name] of [[hi, b.h[hi], 'Asia H'], [lo, b.l[lo], 'Asia L']] as const) {
        const x0 = this.x(i), x1 = this.x(end), y = this.y(price);
        if (x0 == null || x1 == null || y == null) continue;
        ctx.strokeStyle = AMBER;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = AMBER;
        ctx.textAlign = 'right';
        ctx.fillText(name, x1, y - 7);
      }
    }
  }

  private drawSwings(ctx: CanvasRenderingContext2D, r: [number, number], w: number) {
    const b = this.bars;
    const last = b.c[b.c.length - 1];
    // Untouched swings are liquidity: show the 4 nearest above price and the 4 nearest below,
    // wherever they formed. Swept and broken ones only when they happened on screen.
    const intact = this.sw.filter((s) => s.broken == null && s.swept == null);
    const near = new Set([
      ...intact.filter((s) => s.price >= last).sort((a, c) => a.price - c.price).slice(0, 4),
      ...intact.filter((s) => s.price < last).sort((a, c) => c.price - a.price).slice(0, 4),
    ]);
    const placed: [number, number, number, number][] = [];
    const free = (x0: number, y0: number, x1: number, y1: number) => !placed.some(([a, b2, c, d]) => x0 < c && x1 > a && y0 < d && y1 > b2);
    for (const s of this.sw) {
      const isIntact = s.broken == null && s.swept == null;
      const endI = s.broken ?? s.swept ?? b.t.length - 1;
      if (isIntact ? !near.has(s) : endI < r[0] || s.i > r[1]) continue;
      const x0 = this.x(s.i), y = this.y(s.price);
      if (x0 == null || y == null) continue;
      const x1 = isIntact ? w : this.x(endI);
      if (x1 == null) continue;
      const color = s.broken != null ? MUTED : s.swept != null ? AMBER : s.high ? DOWN : UP;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = s.broken != null ? 0.3 : 0.9;
      ctx.lineWidth = 1;
      ctx.setLineDash(s.swept != null && s.broken == null ? [3, 3] : []);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(x0, y, 2, 0, Math.PI * 2); ctx.fill();
      const text = s.broken != null ? `broken ${hm(b.t[s.broken])}` : s.swept != null ? `swept ${hm(b.t[s.swept])}` : '';
      const tw = ctx.measureText(text).width;
      const ty = y + (s.high ? -7 : 7);
      if (text && x1 - x0 > tw + 8 && free(x1 - 2 - tw, ty - 6, x1 - 2, ty + 6)) {
        placed.push([x1 - 2 - tw, ty - 6, x1 - 2, ty + 6]);
        ctx.globalAlpha = s.broken != null ? 0.6 : 1;
        ctx.textAlign = 'right';
        ctx.fillText(text, x1 - 2, ty);
      }
      ctx.globalAlpha = 1;
    }
  }

  private drawCrts(ctx: CanvasRenderingContext2D, r: [number, number]) {
    const b = this.bars;
    ctx.textAlign = 'center';
    for (let i = r[0]; i <= r[1]; i++) {
      const c = this.crts[i];
      if (!c) continue;
      const x = this.x(i);
      const y = this.y(c.dir < 0 ? b.h[i] : b.l[i]);
      if (x == null || y == null) continue;
      const color = c.dir > 0 ? UP : DOWN;
      const s = c.dir < 0 ? -1 : 1; // marker above (bearish) or below (bullish) the candle
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y + s * 4); ctx.lineTo(x - 4, y + s * 10); ctx.lineTo(x + 4, y + s * 10); ctx.closePath();
      ctx.fill();
      const tag = `${c.type === 'inside' ? 'in' : c.type === 'engulf' ? 'eng' : 'out'}${c.hammer === 'hammer' ? ' H' : c.hammer ? ' IH' : ''}`;
      ctx.fillText(tag, x, y + s * 17);
    }
  }
}
