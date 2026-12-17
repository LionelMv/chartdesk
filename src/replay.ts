// Bar replay: hides everything after a chosen candle and reveals the chart one step at a time.
// The backend cuts the data at the replay time and rebuilds the last candle of the shown
// timeframe from M1, so a 4H candle can be watched forming while stepping 15m.
import type { CandlestickData, IChartApi, ISeriesApi, Logical, UTCTimestamp } from 'lightweight-charts';
import { api, type ReplayOut } from './api';
import { fmtTime } from './drawings';
import type { BarIndex } from './manager';
import { toDisplay } from './tz';
import { TF_LABEL, TF_SEC, type Bars, type TF } from './types';
import { dropdown } from './widgets';

export interface ReplayCtx {
  chart: IChartApi;
  series: ISeriesApi<'Candlestick'>;
  bars: BarIndex;
  symbol(): string;
  tf(): TF;
  timeframes(): TF[];
  session(): string;
  /** True when no older bars exist before the loaded ones. */
  atStart(): boolean;
  setBars(b: Bars): void;
  /** Redraw drawings, overlays and the legend after the bars changed. */
  changed(): void;
  status(msg: string): void;
  /** Leave replay and show the normal chart around time `t`. */
  exit(t: number): Promise<void>;
  /** Called when replay starts, stops or moves (e.g. to save the view for agents). */
  moved(): void;
}

const CHUNK = 5000;
const SPEEDS: [string, string][] = [['100', '0.1s'], ['300', '0.3s'], ['500', '0.5s'], ['1000', '1s'], ['2000', '2s'], ['3000', '3s']];
const ICON = {
  pick: '<svg viewBox="0 0 24 24"><path d="M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M6 5v14M19 5l-9 7 9 7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 4h4v16H7zM14 4h4v16h-4z" fill="currentColor"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M18 5v14M5 5l9 7-9 7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

export class Replay {
  /** Replay is on (a cut is set or a start candle is being picked). */
  active = false;
  /** Picking the start candle with the mouse. */
  picking = false;
  /** Replay time (server time): candles up to here are shown. 0 until a candle is picked. */
  cut = 0;
  playing = false;
  speed = 1000;
  /** Timeframe of one step; '' steps one candle of the chart's timeframe. */
  stepTf: TF | '' = '';
  private end = false;
  private queue: Promise<unknown> = Promise.resolve();
  private bar: HTMLElement;
  private line: HTMLElement;
  private shade: HTMLElement;
  private timeEl: HTMLElement;
  private playBtn: HTMLButtonElement;
  private stepDD: ReturnType<typeof dropdown>;
  private speedDD: ReturnType<typeof dropdown>;

  constructor(private ctx: ReplayCtx, private wrap: HTMLElement, private topBtn: HTMLElement) {
    const btn = (icon: string, title: string, fn: () => void, cls = '') => {
      const b = document.createElement('button');
      b.className = `rbtn ${cls}`;
      b.title = title;
      b.innerHTML = icon;
      b.onclick = fn;
      return b;
    };
    this.bar = document.createElement('div');
    this.bar.id = 'replaybar';
    this.bar.hidden = true;
    this.timeEl = document.createElement('span');
    this.timeEl.className = 'rtime';
    this.playBtn = btn(ICON.play, 'Play / pause', () => this.togglePlay(), 'play');
    const speedDD = this.speedDD = dropdown(SPEEDS, () => String(this.speed), (v) => { this.speed = Number(v); }, 'rdd');
    speedDD.title = 'Time between steps while playing';
    this.stepDD = dropdown([], () => this.stepTf, (v) => { this.stepTf = v as TF | ''; }, 'rdd');
    this.stepDD.title = 'How far one step moves';
    this.bar.append(
      btn(ICON.pick, 'Select the start candle', () => this.pick()),
      btn(ICON.back, 'Step back (Shift+←)', () => this.step('prev')),
      this.playBtn,
      btn(ICON.fwd, 'Step forward (Shift+→)', () => this.step('next')),
      speedDD, this.stepDD, this.timeEl,
      btn(ICON.close, 'Exit replay (back to the latest data)', () => this.stop(), 'close'),
    );
    this.line = document.createElement('div');
    this.line.id = 'replayline';
    this.line.hidden = true;
    this.shade = document.createElement('div');
    this.shade.id = 'replayshade';
    this.shade.hidden = true;
    wrap.append(this.shade, this.line, this.bar);

    topBtn.onclick = () => (this.active ? this.stop() : this.pick());
    const chartEl = ctx.chart.chartElement();
    chartEl.addEventListener('mousemove', (e) => this.onMove(e));
    chartEl.addEventListener('mouseleave', () => { this.line.hidden = this.shade.hidden = true; });
    // Capture phase on the outer element, ahead of the drawing manager, so picking a candle
    // never starts a drawing or selects one.
    wrap.addEventListener('mousedown', (e) => this.onDown(e), true);
  }

  /** Enters candle-picking mode. */
  pick() {
    this.pause();
    this.active = true;
    this.picking = true;
    this.render();
    this.ctx.status('Bar replay: click the candle to start from (Esc to cancel). Or type a date in "Go to".');
  }

  /** Starts (or restarts) the replay at the candle that holds time `t`. */
  start(t: number) {
    this.pause();
    this.active = true;
    this.picking = false;
    this.line.hidden = this.shade.hidden = true;
    return this.run(async () => {
      const r = this.ctx.chart.timeScale().getVisibleLogicalRange();
      const width = r ? Math.max(40, Math.min(400, r.to - r.from)) : 120;
      const res = await this.fetch(t, 'start', CHUNK);
      this.cut = res.cut;
      this.end = res.end;
      this.ctx.setBars(res.bars);
      this.showEnd(width);
      this.ctx.status('Bar replay: Shift+→ steps forward, Shift+← back.');
    });
  }

  /** Reloads the bars at the current cut (after a timeframe or session change). */
  reload(center: number | null, width: number) {
    if (!this.cut) return Promise.resolve();
    return this.run(async () => {
      const res = await this.fetch(this.cut, 'none', CHUNK);
      this.ctx.setBars(res.bars);
      const n = this.ctx.bars.t.length;
      const i = center != null && center < this.cut ? this.ctx.bars.toLogical(center) : null;
      if (i == null) this.showEnd(width);
      else this.ctx.chart.timeScale().setVisibleLogicalRange({ from: (i - width / 2) as Logical, to: (Math.min(i + width / 2, n + width * 0.25)) as Logical });
    });
  }

  step(dir: 'next' | 'prev') {
    if (!this.active || this.picking || !this.cut) return Promise.resolve();
    if (dir === 'prev') this.pause();
    return this.run(() => this.stepNow(dir));
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }

  play() {
    if (!this.active || this.picking || !this.cut || this.end) return;
    this.playing = true;
    this.render();
    const tick = async () => {
      if (!this.playing) return;
      const t0 = performance.now();
      await this.run(() => this.stepNow('next'));
      if (this.end) { this.pause(); this.ctx.status('Bar replay: reached the end of the data.'); return; }
      if (this.playing) setTimeout(tick, Math.max(0, this.speed - (performance.now() - t0)));
    };
    tick();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.render();
  }

  /** Leaves replay and shows the latest data around the replay time. */
  async stop() {
    const t = this.cut;
    this.pause();
    this.active = this.picking = false;
    this.cut = 0;
    this.end = false;
    this.line.hidden = this.shade.hidden = true;
    this.render();
    await this.queue;
    await this.ctx.exit(t);
  }

  /** Drops replay without reloading (e.g. when another symbol opens). */
  cancel() {
    this.pause();
    this.active = this.picking = false;
    this.cut = 0;
    this.end = false;
    this.line.hidden = this.shade.hidden = true;
    this.render();
  }

  /** Shift+arrows step, Esc cancels picking. Returns true when the key was used. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    if (e.key === 'Escape' && this.picking) {
      if (this.cut) { this.picking = false; this.line.hidden = this.shade.hidden = true; this.render(); }
      else this.stop();
      return true;
    }
    if (e.shiftKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      this.step(e.key === 'ArrowRight' ? 'next' : 'prev');
      return true;
    }
    return false;
  }

  /** Updates the step choices for the symbol's timeframes. */
  setTimeframes(tfs: TF[]) {
    if (this.stepTf && !tfs.includes(this.stepTf)) this.stepTf = '';
    this.stepDD.setOptions([['', 'Step: chart'], ...tfs.filter((t) => TF_SEC[t] <= TF_SEC.D1).map((t) => [t, `Step ${TF_LABEL[t]}`] as [string, string])]);
  }

  // ---- internals ----------------------------------------------------------------------------

  /** Runs replay work one call at a time, so steps never overlap. */
  private run(fn: () => Promise<void>): Promise<void> {
    const p = this.queue.then(fn).catch((e) => { this.pause(); this.ctx.status(`Replay error: ${e}`); });
    this.queue = p;
    return p.then(() => { this.render(); this.ctx.moved(); });
  }

  private fetch(cut: number, action: 'start' | 'next' | 'prev' | 'none', count: number): Promise<ReplayOut> {
    const tf = this.ctx.tf();
    return api.replay(this.ctx.symbol(), tf, this.ctx.session(), cut, action, this.stepTf || tf, count);
  }

  private async stepNow(dir: 'next' | 'prev') {
    if (!this.active || !this.cut) return;
    const tf = this.ctx.tf(), b = this.ctx.bars;
    const stepSec = TF_SEC[this.stepTf || tf];
    // Enough bars to cover the step, plus a few: the rest of the chart doesn't change.
    const tail = Math.min(CHUNK, Math.ceil(stepSec / TF_SEC[tf]) * 2 + 10);
    const res = await this.fetch(this.cut, dir, tail);
    if (!this.active) return; // replay was stopped meanwhile
    const moved = res.cut !== this.cut;
    this.cut = res.cut;
    this.end = res.end;
    if (!moved) return;
    const nb = res.bars, n = b.t.length;
    const lastT = n ? b.t[n - 1] : -Infinity;
    if (dir === 'next' && nb.t.length && nb.t[0] <= lastT) {
      // Only the forming candle and new candles change: update them in place.
      const at = nb.t.indexOf(lastT);
      if (at >= 0) {
        for (let i = at; i < nb.t.length; i++) {
          const j = i === at ? n - 1 : b.t.length;
          b.t[j] = nb.t[i]; b.o[j] = nb.o[i]; b.h[j] = nb.h[i]; b.l[j] = nb.l[i]; b.c[j] = nb.c[i];
          this.ctx.series.update({ time: toDisplay(nb.t[i]) as UTCTimestamp, open: nb.o[i], high: nb.h[i], low: nb.l[i], close: nb.c[i] } as CandlestickData);
        }
        this.ctx.changed();
        return;
      }
    }
    // Stepping back (or a jump bigger than the tail): keep the older bars, replace the rest.
    const keep = nb.t.length ? lowerBound(b.t, nb.t[0]) : n;
    const r = this.ctx.chart.timeScale().getVisibleLogicalRange();
    const merged: Bars = {
      t: b.t.slice(0, keep).concat(nb.t), o: b.o.slice(0, keep).concat(nb.o), h: b.h.slice(0, keep).concat(nb.h),
      l: b.l.slice(0, keep).concat(nb.l), c: b.c.slice(0, keep).concat(nb.c), v: [], at_start: keep === 0 ? nb.at_start : this.ctx.atStart(), at_end: true,
    };
    this.ctx.setBars(merged);
    if (r) this.ctx.chart.timeScale().setVisibleLogicalRange(r);
    this.ctx.changed();
  }

  /** Puts the replay candle about three quarters across the chart. */
  private showEnd(width: number) {
    const n = this.ctx.bars.t.length;
    this.ctx.chart.timeScale().setVisibleLogicalRange({ from: (n - width * 0.75) as Logical, to: (n + width * 0.25) as Logical });
    this.ctx.changed();
  }

  private candleAt(x: number): { t: number; x: number } | null {
    const b = this.ctx.bars, ts = this.ctx.chart.timeScale();
    if (!b.t.length) return null;
    const l = ts.coordinateToLogical(x);
    if (l == null) return null;
    const i = Math.max(0, Math.min(b.t.length - 1, Math.round(l)));
    const cx = ts.logicalToCoordinate(i as Logical);
    return cx == null ? null : { t: b.t[i], x: cx };
  }

  private onMove(e: MouseEvent) {
    if (!this.picking) return;
    const rect = this.ctx.chart.chartElement().getBoundingClientRect();
    const paneW = this.ctx.chart.paneSize().width, paneH = this.ctx.chart.paneSize().height;
    const x = e.clientX - rect.left;
    const c = x <= paneW ? this.candleAt(x) : null;
    if (!c) { this.line.hidden = this.shade.hidden = true; return; }
    const half = this.ctx.chart.timeScale().options().barSpacing / 2;
    const lx = Math.min(paneW, c.x + half);
    this.line.hidden = this.shade.hidden = false;
    this.line.style.left = `${lx}px`;
    this.line.style.height = `${paneH}px`;
    this.shade.style.left = `${lx}px`;
    this.shade.style.width = `${Math.max(0, paneW - lx)}px`;
    this.shade.style.height = `${paneH}px`;
  }

  private onDown(e: MouseEvent) {
    if (!this.picking || e.button !== 0 || !this.ctx.chart.chartElement().contains(e.target as Node)) return;
    const rect = this.ctx.chart.chartElement().getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x > this.ctx.chart.paneSize().width || e.clientY - rect.top > this.ctx.chart.paneSize().height) return;
    e.stopPropagation();
    e.preventDefault();
    const c = this.candleAt(x);
    if (c) this.start(c.t);
  }

  private render() {
    this.bar.hidden = !this.active;
    this.topBtn.classList.toggle('active', this.active);
    this.bar.classList.toggle('picking', this.picking);
    this.wrap.classList.toggle('picking', this.picking);
    this.speedDD.setValue(String(this.speed));
    this.stepDD.setValue(this.stepTf);
    this.playBtn.innerHTML = this.playing ? ICON.pause : ICON.play;
    this.playBtn.classList.toggle('on', this.playing);
    this.timeEl.textContent = this.picking ? 'Click a candle' : this.cut ? fmtTime(toDisplay(this.cut)) : '';
    this.timeEl.title = this.cut ? 'Replay time: candles up to here are shown (chart time zone)' : '';
  }
}

function lowerBound(t: number[], x: number) {
  let lo = 0, hi = t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; }
  return lo;
}
