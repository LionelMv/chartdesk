import type {
  IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, IPrimitivePaneView, Logical,
  PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import type { Drawing, Journal, Pt, Settings, TF, Tool, ToolType } from './types';
import { merge3 } from './merge';
import { ALL_TFS } from './types';
import {
  anchorFor, applyHandle, clicksFor, clone, type Conv, factoryStyle, fmt, fmtTime, handleCursor, hitTest, type Hit, makeDrawing, newId, render,
} from './drawings';
import { toDisplay } from './tz';

type Mods = { ctrlKey: boolean; shiftKey: boolean };

/** The bars currently loaded in the chart, with time <-> bar-index conversion. */
export class BarIndex {
  t: number[] = [];
  o: number[] = [];
  h: number[] = [];
  l: number[] = [];
  c: number[] = [];
  tfSec = 3600;

  /** Fractional bar index for any time, also outside the loaded range. */
  toLogical(time: number): number | null {
    const t = this.t, n = t.length;
    if (!n) return null;
    if (time < t[0]) return (time - t[0]) / this.tfSec;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= time) lo = m; else hi = m - 1; }
    const frac = (time - t[lo]) / this.tfSec;
    return lo === n - 1 ? lo + frac : lo + Math.min(frac, 0.999);
  }

  fromLogical(l: number): number {
    const t = this.t, n = t.length;
    if (!n) return 0;
    const i = Math.floor(l), f = l - i;
    if (i < 0) return Math.round(t[0] + l * this.tfSec);
    if (i >= n - 1) return Math.round(t[n - 1] + (l - (n - 1)) * this.tfSec);
    return Math.round(t[i] + f * this.tfSec);
  }
}

interface Creating { d: Drawing; downX: number; downY: number; phase: 'down' | 'wait' }
interface Dragging { d: Drawing; handle: number; orig: Drawing; startL: number; startP: number; startX: number; startY: number; moved: boolean; before: string }

export class DrawingManager implements ISeriesPrimitive<Time> {
  drawings: Drawing[] = [];
  selectedId: string | null = null;
  hoverId: string | null = null;
  tool: Tool = 'cursor';
  hideAll = false;
  tf: TF = 'H1';
  digits = 2;

  /** Called after any change that should be saved. */
  onChange: () => void = () => {};
  onSelect: () => void = () => {};
  onToolChange: () => void = () => {};
  onTextEdit: (d: Drawing, isNew: boolean) => void = () => {};
  /** Journal data for a new drawing (set by the app: the day being viewed). */
  newJournal: () => Journal = () => ({});

  private requestUpdate: () => void = () => {};
  private creating: Creating | null = null;
  private drag: Dragging | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private clipboard: Drawing | null = null;
  private priceViews: ISeriesPrimitiveAxisView[] = [];
  private timeViews: ISeriesPrimitiveAxisView[] = [];
  private readonly views: IPrimitivePaneView[];
  /** Where the magnet would snap right now (shown as a dot while a tool is active). */
  private snapMark: Pt | null = null;
  private lastMouse: { x: number; y: number; inPane: boolean } | null = null;

  constructor(
    private chart: IChartApi,
    private series: ISeriesApi<'Candlestick'>,
    private bars: BarIndex,
    private container: HTMLElement,
    private settings: () => Settings,
  ) {
    const self = this;
    this.views = [{
      zOrder: () => 'top',
      renderer: () => ({
        draw(target) {
          target.useMediaCoordinateSpace(({ context, mediaSize }) => {
            const c = self.conv(mediaSize.width, mediaSize.height);
            for (const d of self.visibleDrawings()) render(context, d, c, d.id === self.selectedId, d.id === self.hoverId);
            self.drawSnapMark(context, c);
          });
        },
      }),
    }];
    container.addEventListener('mousedown', this.onDown, true);
    container.addEventListener('dblclick', this.onDbl, true);
    window.addEventListener('mousemove', this.onMove, true);
    window.addEventListener('mouseup', this.onUp, true);
    // Pressing or releasing Ctrl/Shift updates the snap immediately, without moving the mouse.
    window.addEventListener('keydown', this.onModKey, true);
    window.addEventListener('keyup', this.onModKey, true);
  }

  private drawSnapMark(ctx: CanvasRenderingContext2D, c: Conv) {
    const m = this.snapMark;
    if (!m) return;
    const x = c.x(m.time), y = c.y(m.price);
    if (x == null || y == null) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#2962ff';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  private onModKey = (e: KeyboardEvent) => {
    if (e.key !== 'Control' && e.key !== 'Shift') return;
    const m = this.lastMouse;
    if (!m) return;
    const mods = { ctrlKey: e.type === 'keydown' ? e.ctrlKey || e.key === 'Control' : e.ctrlKey && e.key !== 'Control', shiftKey: e.type === 'keydown' ? e.shiftKey || e.key === 'Shift' : e.shiftKey && e.key !== 'Shift' };
    this.pointerMoved(m.x, m.y, m.inPane, mods);
  };

  // ---- primitive interface -----------------------------------------------------
  attached(p: SeriesAttachedParameter<Time>) { this.requestUpdate = p.requestUpdate; }
  detached() { this.requestUpdate = () => {}; }
  paneViews() { return this.views; }
  priceAxisViews() { return this.priceViews; }
  timeAxisViews() { return this.timeViews; }
  updateAllViews() { this.buildAxisViews(); }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (this.tool !== 'cursor') return null;
    const h = this.findHit(x, y);
    if (!h) return this.overCandle(x, y) ? { cursorStyle: 'pointer', externalId: 'candle', zOrder: 'normal' } : null;
    const cursorStyle = h.d.locked ? 'default' : 'handle' in h.hit ? handleCursor(h.d, h.hit.handle, this.conv()) : 'move';
    return { cursorStyle, externalId: h.d.id, zOrder: 'top' };
  }

  /** True when (x, y) is on a candle (between its high and low, within its bar width). */
  private overCandle(x: number, y: number): boolean {
    const ts = this.chart.timeScale();
    const lg = ts.coordinateToLogical(x);
    if (lg == null) return false;
    const li = Math.round(lg);
    if (li < 0 || li >= this.bars.t.length) return false;
    const cx = ts.logicalToCoordinate(li as Logical);
    const half = Math.max(2, ts.options().barSpacing * 0.4);
    if (cx == null || Math.abs(x - cx) > half) return false;
    const yh = this.series.priceToCoordinate(this.bars.h[li]), yl = this.series.priceToCoordinate(this.bars.l[li]);
    return yh != null && yl != null && y >= yh - 2 && y <= yl + 2;
  }

  redraw() { this.requestUpdate(); }

  // ---- geometry ---------------------------------------------------------------------
  conv(w?: number, h?: number): Conv {
    const ts = this.chart.timeScale();
    const size = this.chart.paneSize();
    return {
      x: (t) => {
        // A time inside a bar sits on that bar, so a line drawn at 15:00 on 15m
        // starts at the 12:00 candle on 4H. Outside the loaded bars, interpolate.
        const l = this.bars.toLogical(t);
        if (l == null) return null;
        const n = this.bars.t.length;
        const i = Math.floor(l), f = l - i;
        if (i >= 0 && i < n) return ts.logicalToCoordinate(i as Logical);
        const a = ts.logicalToCoordinate(i as Logical);
        if (a == null || f === 0) return a;
        const b = ts.logicalToCoordinate((i + 1) as Logical);
        return b == null ? a : a + (b - a) * f;
      },
      y: (p) => this.series.priceToCoordinate(p),
      w: w ?? size.width,
      h: h ?? size.height,
      digits: this.digits,
      bg: this.settings().chart?.background ?? '#131722',
    };
  }

  visibleDrawings(): Drawing[] {
    if (this.hideAll) return [];
    return this.drawings.filter((d) => d.visible.includes(this.tf));
  }

  get selected(): Drawing | null {
    return this.drawings.find((d) => d.id === this.selectedId) ?? null;
  }

  private findHit(x: number, y: number): { d: Drawing; hit: Hit } | null {
    const c = this.conv();
    const list = this.visibleDrawings();
    const sel = list.find((d) => d.id === this.selectedId);
    if (sel) { const hit = hitTest(sel, c, x, y, true); if (hit) return { d: sel, hit }; }
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      const hit = hitTest(d, c, x, y, d.id === this.hoverId);
      if (hit) return { d, hit };
    }
    return null;
  }

  private local(e: MouseEvent) {
    const r = this.container.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const s = this.chart.paneSize();
    return { x, y, inPane: x >= 0 && y >= 0 && x < s.width && y < s.height };
  }

  /**
   * Chart point under the cursor. With the magnet (Ctrl flips it) the price snaps to the candle
   * under the cursor: its high when the cursor is above it, its low when below, otherwise the
   * nearest of open/high/low/close. Shift keeps the anchor's price (level line).
   */
  private pointAt(x: number, y: number, e: Mods, anchor: Pt | null = null): Pt | null {
    const lg = this.chart.timeScale().coordinateToLogical(x);
    const raw = this.series.coordinateToPrice(y);
    if (lg == null || raw == null) return null;
    const li = Math.round(lg);
    let price = raw as number;
    const magnet = this.settings().magnet !== e.ctrlKey;
    let snapped = false;
    if (magnet && li >= 0 && li < this.bars.t.length) {
      const H = this.bars.h[li], L = this.bars.l[li];
      if (price >= H) price = H;
      else if (price <= L) price = L;
      else {
        let best = Infinity, v0 = price;
        for (const v of [this.bars.o[li], H, L, this.bars.c[li]]) if (Math.abs(v - v0) < best) { best = Math.abs(v - v0); price = v; }
      }
      snapped = true;
    }
    if (e.shiftKey && anchor) { price = anchor.price; snapped = false; }
    price = Number(price.toFixed(this.digits)); // prices land on the symbol's tick size
    const pt = { time: this.bars.fromLogical(li), price };
    this.snapMark = snapped ? pt : null;
    return pt;
  }

  private lockChart(on: boolean) {
    this.chart.applyOptions({ handleScroll: !on, handleScale: !on });
  }

  private stop(e: Event) {
    e.stopPropagation();
    e.preventDefault();
  }

  // ---- mouse ----------------------------------------------------------------------------
  private onDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const { x, y, inPane } = this.local(e);
    if (!inPane) return;
    if (this.tool !== 'cursor') {
      this.stop(e);
      if (this.creating && this.creating.phase === 'wait') {
        this.updateCreating(x, y, e);
        this.finishCreate();
        return;
      }
      const pt = this.pointAt(x, y, e);
      if (pt) this.startCreate(this.tool, pt, x, y);
      return;
    }
    const h = this.findHit(x, y);
    if (!h) {
      if (this.selectedId) this.select(null);
      return;
    }
    this.stop(e);
    this.select(h.d.id);
    if (h.d.locked) return;
    this.drag = {
      d: h.d, handle: 'handle' in h.hit ? h.hit.handle : -1, orig: clone(h.d),
      startL: this.chart.timeScale().coordinateToLogical(x) ?? 0, startP: (this.series.coordinateToPrice(y) as number) ?? 0,
      startX: x, startY: y, moved: false, before: JSON.stringify(this.drawings),
    };
    this.lockChart(true);
  };

  private onMove = (e: MouseEvent) => {
    const { x, y } = this.local(e);
    const over = (e.target instanceof Node) && this.container.contains(e.target);
    const inPane = this.local(e).inPane && over;
    this.lastMouse = { x, y, inPane };
    this.pointerMoved(x, y, inPane, e);
  };

  private pointerMoved(x: number, y: number, inPane: boolean, e: Mods) {
    if (this.creating) { this.updateCreating(x, y, e); return; }
    if (this.drag) { this.updateDrag(x, y, e); return; }
    if (this.tool !== 'cursor') {
      // Preview where the first point would land.
      const had = this.snapMark;
      if (inPane) this.pointAt(x, y, e); else this.snapMark = null;
      if (had || this.snapMark) this.requestUpdate();
      return;
    }
    if (this.snapMark) { this.snapMark = null; this.requestUpdate(); }
    const id = inPane ? this.findHit(x, y)?.d.id ?? null : null;
    if (id !== this.hoverId) { this.hoverId = id; this.requestUpdate(); }
  }

  private onUp = (e: MouseEvent) => {
    const { x, y } = this.local(e);
    if (this.creating && this.creating.phase === 'down') {
      if (Math.hypot(x - this.creating.downX, y - this.creating.downY) > 5) this.finishCreate();
      else this.creating.phase = 'wait';
      return;
    }
    if (this.drag) {
      const dr = this.drag;
      this.drag = null;
      this.snapMark = null;
      this.lockChart(false);
      if (dr.moved) { this.pushUndo(dr.before); this.changed(); }
    }
  };

  private onDbl = (e: MouseEvent) => {
    const { x, y, inPane } = this.local(e);
    if (!inPane || this.tool !== 'cursor') return;
    const h = this.findHit(x, y);
    if (h && (h.d.type === 'text' || h.d.type === 'rect' || h.d.type === 'hline' || h.d.type === 'hray')) {
      this.stop(e);
      this.onTextEdit(h.d, false);
    }
  };

  private startCreate(type: ToolType, pt: Pt, x: number, y: number) {
    // Start from the last style used for this tool. Its timeframe visibility carries over only
    // when it includes the current timeframe; otherwise a quick drawing shows on this timeframe only
    // (apply a template to make it show on more).
    const def = this.settings().defaults[type];
    const style = def?.style ?? factoryStyle(type);
    // Long/short positions show on the timeframe they were drawn on and every lower one,
    // so higher timeframes stay clean.
    const visible =
      type === 'long' || type === 'short'
        ? ALL_TFS.slice(0, ALL_TFS.indexOf(this.tf) + 1)
        : def && def.visible.includes(this.tf) ? [...def.visible] : [this.tf];
    if (clicksFor(type) === 2) {
      const d = makeDrawing(type, [pt, { ...pt }], style, visible);
      if (type !== 'long' && type !== 'short') d.journal = this.newJournal();
      this.pushUndo(JSON.stringify(this.drawings));
      this.drawings.push(d);
      this.selectedId = d.id;
      this.creating = { d, downX: x, downY: y, phase: 'down' };
      this.lockChart(true);
      this.requestUpdate();
      return;
    }
    let points: Pt[] = [pt];
    if (type === 'long' || type === 'short') {
      const s = this.chart.paneSize();
      const top = this.series.coordinateToPrice(0) as number, bot = this.series.coordinateToPrice(s.height) as number;
      const range = Math.abs(top - bot) || pt.price * 0.01;
      const sign = type === 'long' ? 1 : -1;
      const t1 = this.bars.fromLogical((this.bars.toLogical(pt.time) ?? 0) + 25);
      points = [pt, { time: t1, price: pt.price + sign * range * 0.08 }, { time: t1, price: pt.price - sign * range * 0.04 }];
    }
    const d = makeDrawing(type, points, style, visible);
    if (type !== 'long' && type !== 'short') d.journal = this.newJournal();
    if (def && type === 'text') d.text = '';
    this.pushUndo(JSON.stringify(this.drawings));
    this.drawings.push(d);
    this.selectedId = d.id;
    this.afterCreate();
    if (type === 'text') this.onTextEdit(d, true);
  }

  private updateCreating(x: number, y: number, e: Mods) {
    const cr = this.creating!;
    const anchor = cr.d.type === 'trendline' || cr.d.type === 'fib' ? cr.d.points[0] : null;
    const pt = this.pointAt(x, y, e, anchor);
    if (pt) { cr.d.points[1] = pt; this.requestUpdate(); }
  }

  private finishCreate() {
    this.creating = null;
    this.snapMark = null;
    this.lockChart(false);
    this.afterCreate();
  }

  private afterCreate() {
    if (!this.settings().stayInDrawMode) this.setTool('cursor');
    this.changed();
    this.onSelect();
  }

  private updateDrag(x: number, y: number, e: Mods) {
    const dr = this.drag!;
    if (!dr.moved && Math.hypot(x - dr.startX, y - dr.startY) < 3) return;
    dr.moved = true;
    const d = dr.d;
    d.points = clone(dr.orig.points);
    if (dr.handle >= 0) {
      const pt = this.pointAt(x, y, e, anchorFor(dr.orig, dr.handle));
      if (pt) applyHandle(d, dr.handle, pt);
    } else {
      this.snapMark = null;
      const l = this.chart.timeScale().coordinateToLogical(x);
      const p = this.series.coordinateToPrice(y);
      if (l == null || p == null) return;
      let dL = Math.round(l - dr.startL);
      let dP = (p as number) - dr.startP;
      if (e.shiftKey) { if (Math.abs(x - dr.startX) > Math.abs(y - dr.startY)) dP = 0; else dL = 0; }
      d.points = dr.orig.points.map((q) => ({
        time: this.bars.fromLogical((this.bars.toLogical(q.time) ?? 0) + dL),
        price: Number((q.price + dP).toFixed(this.digits)),
      }));
    }
    this.requestUpdate();
  }

  // ---- commands -------------------------------------------------------------------------
  setTool(t: Tool) {
    if (this.creating) this.cancelCreate();
    this.tool = t;
    this.snapMark = null;
    this.hoverId = null;
    this.onToolChange();
    this.requestUpdate();
  }

  select(id: string | null) {
    this.selectedId = id;
    this.onSelect();
    this.requestUpdate();
  }

  cancelCreate() {
    if (!this.creating) return;
    const id = this.creating.d.id;
    this.creating = null;
    this.lockChart(false);
    this.drawings = this.drawings.filter((d) => d.id !== id);
    this.undoStack.pop();
    this.selectedId = null;
    this.requestUpdate();
  }

  /** Records the state before a change made from outside (property panel etc.). */
  beginEdit() {
    this.pushUndo(JSON.stringify(this.drawings));
  }

  changed() {
    this.requestUpdate();
    this.onChange();
  }

  remove(id: string) {
    this.beginEdit();
    this.drawings = this.drawings.filter((d) => d.id !== id);
    if (this.selectedId === id) this.selectedId = null;
    this.changed();
    this.onSelect();
  }

  removeAll() {
    if (!this.drawings.length) return;
    this.beginEdit();
    this.drawings = [];
    this.selectedId = null;
    this.changed();
    this.onSelect();
  }

  setDrawings(list: Drawing[]) {
    this.drawings = list;
    this.selectedId = null;
    this.creating = null;
    this.drag = null;
    this.undoStack = [];
    this.redoStack = [];
    this.requestUpdate();
    this.onSelect();
  }

  /** True while a drawing is being created or dragged (outside changes wait). */
  get busy(): boolean {
    return this.creating != null || this.drag != null || this.editingText;
  }
  /** Set by the UI while a label editor is open. */
  editingText = false;

  /** Puts drawings changed from outside on screen, keeping the selection. The change is carried
   *  into every undo/redo step, so undoing your own edit neither removes an agent's proposal nor
   *  brings back a drawing removed outside. */
  replaceFromOutside(list: Drawing[]) {
    const prev = JSON.stringify({ drawings: this.drawings });
    const rebase = (snap: string) => {
      try { return JSON.stringify(merge3(prev, JSON.parse(snap) as Drawing[], list)); } catch { return snap; }
    };
    this.undoStack = this.undoStack.map(rebase);
    this.redoStack = this.redoStack.map(rebase);
    this.drawings = list;
    if (this.selectedId && !list.some((d) => d.id === this.selectedId)) this.selectedId = null;
    this.requestUpdate();
    this.onSelect();
  }

  private pushUndo(state: string) {
    this.undoStack.push(state);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    const s = this.undoStack.pop();
    if (s == null) return;
    this.redoStack.push(JSON.stringify(this.drawings));
    this.drawings = JSON.parse(s);
    if (!this.selected) this.selectedId = null;
    this.changed();
    this.onSelect();
  }

  redo() {
    const s = this.redoStack.pop();
    if (s == null) return;
    this.undoStack.push(JSON.stringify(this.drawings));
    this.drawings = JSON.parse(s);
    if (!this.selected) this.selectedId = null;
    this.changed();
    this.onSelect();
  }

  copy() {
    if (this.selected) this.clipboard = clone(this.selected);
  }

  paste() {
    if (!this.clipboard) return;
    const d = clone(this.clipboard);
    d.id = newId();
    d.created = Date.now();
    if (d.journal?.day) d.journal = { ...d.journal, day: this.newJournal().day ?? d.journal.day };
    this.beginEdit();
    this.drawings.push(d);
    this.selectedId = d.id;
    this.changed();
    this.onSelect();
  }

  /** Keyboard shortcuts; returns true when handled. */
  handleKey(e: KeyboardEvent): boolean {
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey) {
      if (k === 'z' && !e.shiftKey) { this.undo(); return true; }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { this.redo(); return true; }
      if (k === 'c' && this.selected) { this.copy(); return true; }
      if (k === 'v') { this.paste(); return true; }
      return false;
    }
    if (e.altKey && !e.ctrlKey) {
      const map: Record<string, ToolType> = { t: 'trendline', h: 'hline', j: 'hray', v: 'vline', f: 'fib', r: 'rect' };
      const t = map[k];
      if (t) { this.setTool(t); return true; }
      return false;
    }
    if (k === 'delete' || k === 'backspace') {
      if (this.selected && !this.selected.locked) { this.remove(this.selected.id); return true; }
      return false;
    }
    if (k === 'escape') {
      if (this.creating) this.cancelCreate();
      else if (this.tool !== 'cursor') this.setTool('cursor');
      else if (this.selectedId) this.select(null);
      return true;
    }
    return false;
  }

  // ---- axis labels ------------------------------------------------------------------------
  private buildAxisViews() {
    const c = this.conv();
    const pv: ISeriesPrimitiveAxisView[] = [];
    const timeViews: ISeriesPrimitiveAxisView[] = [];
    const price = (p: number, color: string) => {
      const y = c.y(p);
      if (y != null) pv.push({ coordinate: () => y, text: () => fmt(p, this.digits), textColor: () => '#ffffff', backColor: () => color });
    };
    const time = (t: number) => {
      const x = c.x(t);
      if (x != null) timeViews.push({ coordinate: () => x, text: () => fmtTime(toDisplay(t)), textColor: () => '#ffffff', backColor: () => '#2962ff' });
    };
    for (const d of this.visibleDrawings()) {
      if ((d.type === 'hline' || d.type === 'hray') && d.style.showPrice) price(d.points[0].price, d.style.color);
    }
    const s = this.selected;
    if (s && s.visible.includes(this.tf) && !this.hideAll) {
      switch (s.type) {
        case 'trendline': case 'rect': case 'fib':
          s.points.forEach((p) => { price(p.price, '#2962ff'); time(p.time); });
          break;
        case 'hray': case 'text':
          time(s.points[0].time);
          if (s.type === 'text') price(s.points[0].price, '#2962ff');
          break;
        case 'vline':
          time(s.points[0].time);
          break;
        case 'long': case 'short':
          price(s.points[0].price, '#787b86');
          price(s.points[1].price, s.style.profitColor);
          price(s.points[2].price, s.style.lossColor);
          time(s.points[0].time);
          time(s.points[1].time);
          break;
      }
    }
    this.priceViews = pv;
    this.timeViews = timeViews;
  }
}
