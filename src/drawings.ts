import type { Drawing, FibLevel, Pt, Style, ToolType } from './types';
import { ALL_TFS, ROLES } from './types';

// ---- defaults -----------------------------------------------------------------

export const DEFAULT_FIB: FibLevel[] = [
  { value: 0, color: '#787b86', visible: true },
  { value: 0.236, color: '#f23645', visible: true },
  { value: 0.382, color: '#ff9800', visible: true },
  { value: 0.5, color: '#4caf50', visible: true },
  { value: 0.618, color: '#089981', visible: true },
  { value: 0.705, color: '#00bcd4', visible: false },
  { value: 0.786, color: '#00bcd4', visible: true },
  { value: 1, color: '#787b86', visible: true },
  { value: 1.272, color: '#2962ff', visible: false },
  { value: 1.618, color: '#2962ff', visible: false },
  { value: 2.618, color: '#f23645', visible: false },
  { value: -0.27, color: '#9c27b0', visible: false },
];

const BASE: Style = {
  color: '#2962ff', width: 2, dash: 0, fill: '#2962ff', fillOpacity: 0.15,
  extendLeft: false, extendRight: false, showPrice: true, fontSize: 14, textColor: '#2962ff',
  bold: false, textV: 'top', textH: 'center',
  fibLevels: DEFAULT_FIB, profitColor: '#089981', lossColor: '#f23645',
  lots: 0.01, pointValue: 1,
};

const PER_TYPE: Partial<Record<ToolType, Partial<Style>>> = {
  vline: { width: 1 },
  hline: { width: 1, textH: 'right' },
  hray: { width: 1, textH: 'right' },
  rect: { color: '#9c27b0', fill: '#9c27b0', width: 1, fillOpacity: 0.2, textColor: '#d1d4dc', textV: 'middle' },
  fib: { color: '#787b86', width: 1, fillOpacity: 0.08 },
  long: { width: 1 },
  short: { width: 1 },
  text: { textColor: '#d1d4dc' },
};

export function factoryStyle(type: ToolType): Style {
  return clone({ ...BASE, ...(PER_TYPE[type] ?? {}) });
}

/** Fills in style fields added in newer versions, so old drawings and templates keep working. */
export function normalize(d: Drawing): Drawing {
  d.style = { ...factoryStyle(d.type), ...d.style };
  return d;
}

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function makeDrawing(type: ToolType, points: Pt[], style: Style, visible = [...ALL_TFS]): Drawing {
  return { id: newId(), type, points, style: clone(style), visible: [...visible], text: type === 'text' ? 'Text' : '', locked: false, created: Date.now() };
}

/** Number of clicks a tool needs (1 = single click, 2 = two points). */
export function clicksFor(type: ToolType): 1 | 2 {
  return type === 'trendline' || type === 'rect' || type === 'fib' ? 2 : 1;
}

// ---- coordinates ----------------------------------------------------------------

export interface Conv {
  x(t: number): number | null;
  y(p: number): number | null;
  w: number;
  h: number;
  digits: number;
  bg: string;
}

interface XY { x: number; y: number }

function xy(c: Conv, p: Pt): XY | null {
  const x = c.x(p.time);
  const y = c.y(p.price);
  return x == null || y == null ? null : { x, y };
}

export function fibPrice(d: Drawing, level: number): number {
  const [a, b] = d.points; // a = level 1, b = level 0 (fib drawn from the 100% point to the 0% point)
  return b.price + (a.price - b.price) * level;
}

/** Size of one point (the smallest price step) for a symbol with `digits` decimals. */
export function pointSize(digits: number): number {
  return 1 / 10 ** digits;
}

/** Distance in points and money for a long/short level. */
export function levelStats(d: Drawing, level: number, digits: number) {
  const points = Math.round(Math.abs(level - d.points[0].price) / pointSize(digits));
  return { points, money: points * d.style.pointValue * d.style.lots };
}

export function money(x: number): string {
  return `$${x.toFixed(2)}`;
}

export function positionPrices(d: Drawing) {
  return { entry: d.points[0].price, target: d.points[1].price, stop: d.points[2].price, t0: d.points[0].time, t1: d.points[1].time };
}

/** Extends segment a→b to the pane border on b's side. */
function extendTo(a: XY, b: XY, w: number, h: number): XY {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) < 1e-9) return { x: b.x, y: dy >= 0 ? h : 0 };
  const tx = dx > 0 ? (w - b.x) / dx : (0 - b.x) / dx;
  return { x: b.x + dx * tx, y: b.y + dy * tx };
}

function trendSegment(d: Drawing, c: Conv): [XY, XY] | null {
  const a = xy(c, d.points[0]), b = xy(c, d.points[1]);
  if (!a || !b) return null;
  const s = d.style;
  return [s.extendLeft ? extendTo(b, a, c.w, c.h) : a, s.extendRight ? extendTo(a, b, c.w, c.h) : b];
}

// ---- handles --------------------------------------------------------------------

export function handles(d: Drawing, c: Conv): (XY | null)[] {
  const p = d.points;
  switch (d.type) {
    case 'trendline':
    case 'fib':
      return [xy(c, p[0]), xy(c, p[1])];
    case 'hline': {
      const y = c.y(p[0].price), x = c.x(p[0].time);
      return y == null ? [] : [{ x: Math.min(Math.max(x ?? c.w / 2, 30), c.w - 30), y }];
    }
    case 'hray':
      return [xy(c, p[0])];
    case 'vline': {
      const x = c.x(p[0].time);
      return x == null ? [] : [{ x, y: c.h / 2 }];
    }
    case 'rect': {
      const x0 = c.x(p[0].time), x1 = c.x(p[1].time), y0 = c.y(p[0].price), y1 = c.y(p[1].price);
      if (x0 == null || x1 == null || y0 == null || y1 == null) return [];
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      return [{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x1, y: y0 }, { x: x0, y: my }, { x: x1, y: my }, { x: mx, y: y0 }, { x: mx, y: y1 }];
    }
    case 'long':
    case 'short': {
      const q = positionPrices(d);
      const x0 = c.x(q.t0), x1 = c.x(q.t1);
      const ye = c.y(q.entry), yt = c.y(q.target), ys = c.y(q.stop);
      if (x0 == null || x1 == null || ye == null || yt == null || ys == null) return [];
      return [{ x: x0, y: ye }, { x: x0, y: yt }, { x: x0, y: ys }, { x: x1, y: ye }];
    }
    default:
      return [];
  }
}

/** Updates drawing points when handle `h` is dragged to `pt`. */
export function applyHandle(d: Drawing, h: number, pt: Pt) {
  const p = d.points;
  switch (d.type) {
    case 'trendline':
    case 'fib':
      p[h] = { ...pt };
      break;
    case 'hline':
    case 'hray':
    case 'vline':
      p[0] = { ...pt };
      break;
    case 'rect':
      if (h === 0) p[0] = { ...pt };
      else if (h === 1) p[1] = { ...pt };
      else if (h === 2) { p[0].time = pt.time; p[1].price = pt.price; }
      else if (h === 3) { p[1].time = pt.time; p[0].price = pt.price; }
      else if (h === 4) p[0].time = pt.time;
      else if (h === 5) p[1].time = pt.time;
      else if (h === 6) p[0].price = pt.price;
      else if (h === 7) p[1].price = pt.price;
      break;
    case 'long':
    case 'short':
      if (h === 0) p[0] = { ...pt };
      else if (h === 1) p[1].price = pt.price;
      else if (h === 2) p[2].price = pt.price;
      else if (h === 3) { p[1].time = pt.time; p[2].time = pt.time; }
      break;
  }
}

/** Mouse cursor for hovering a handle: resize arrows where the handle moves in one direction. */
export function handleCursor(d: Drawing, h: number, c: Conv): string {
  if (d.type === 'rect') {
    if (h === 4 || h === 5) return 'ew-resize';
    if (h === 6 || h === 7) return 'ns-resize';
    const hs = handles(d, c);
    const me = hs[h], other = hs[h === 0 ? 1 : h === 1 ? 0 : h === 2 ? 3 : 2];
    if (!me || !other) return 'move';
    return (me.x - other.x) * (me.y - other.y) > 0 ? 'nwse-resize' : 'nesw-resize';
  }
  if (d.type === 'long' || d.type === 'short') return h === 1 || h === 2 ? 'ns-resize' : h === 3 ? 'ew-resize' : 'move';
  if (d.type === 'vline') return 'ew-resize';
  return 'move';
}

/** Point used as the Shift-constraint reference when dragging handle `h`. */
export function anchorFor(d: Drawing, h: number): Pt | null {
  if (d.type === 'trendline' || d.type === 'fib') return d.points[1 - h] ?? null;
  return null;
}

// ---- hit testing ------------------------------------------------------------------

const TOL = 6;

function distSeg(px: number, py: number, a: XY, b: XY): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  let t = len ? ((px - a.x) * dx + (py - a.y) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

const measureCtx = document.createElement('canvas').getContext('2d')!;
function textBox(d: Drawing, c: Conv) {
  const a = xy(c, d.points[0]);
  if (!a) return null;
  measureCtx.font = fontOf(d.style);
  const lines = (d.text || ' ').split('\n');
  const w = Math.max(...lines.map((l) => measureCtx.measureText(l).width));
  const lh = d.style.fontSize * 1.3;
  return { x: a.x, y: a.y, w: w + 8, h: lines.length * lh + 6, lines, lh };
}

export type Hit = { handle: number } | { body: true };

export function hitTest(d: Drawing, c: Conv, x: number, y: number, withHandles: boolean): Hit | null {
  if (withHandles && !d.locked) {
    const hs = handles(d, c);
    for (let i = 0; i < hs.length; i++) {
      const h = hs[i];
      if (h && Math.hypot(h.x - x, h.y - y) <= TOL + 2) return { handle: i };
    }
  }
  const p = d.points;
  switch (d.type) {
    case 'trendline': {
      const s = trendSegment(d, c);
      return s && distSeg(x, y, s[0], s[1]) <= TOL ? { body: true } : null;
    }
    case 'hline': {
      const py = c.y(p[0].price);
      return py != null && Math.abs(py - y) <= TOL ? { body: true } : null;
    }
    case 'hray': {
      const a = xy(c, p[0]);
      return a && x >= a.x - TOL && Math.abs(a.y - y) <= TOL ? { body: true } : null;
    }
    case 'vline': {
      const px = c.x(p[0].time);
      return px != null && Math.abs(px - x) <= TOL ? { body: true } : null;
    }
    case 'rect': {
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (!a || !b) return null;
      const l = Math.min(a.x, b.x) - TOL, r = Math.max(a.x, b.x) + TOL, t = Math.min(a.y, b.y) - TOL, bt = Math.max(a.y, b.y) + TOL;
      return x >= l && x <= r && y >= t && y <= bt ? { body: true } : null;
    }
    case 'fib': {
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (!a || !b) return null;
      const l = Math.min(a.x, b.x), r = d.style.extendRight ? c.w : Math.max(a.x, b.x);
      const ys = d.style.fibLevels.filter((f) => f.visible).map((f) => c.y(fibPrice(d, f.value))).filter((v): v is number => v != null);
      if (!ys.length || x < l - TOL || x > r + TOL) return null;
      return y >= Math.min(...ys) - TOL && y <= Math.max(...ys) + TOL ? { body: true } : null;
    }
    case 'long':
    case 'short': {
      const q = positionPrices(d);
      const x0 = c.x(q.t0), x1 = c.x(q.t1), yt = c.y(q.target), ys = c.y(q.stop);
      if (x0 == null || x1 == null || yt == null || ys == null) return null;
      return x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && y >= Math.min(yt, ys) && y <= Math.max(yt, ys) ? { body: true } : null;
    }
    case 'text': {
      const b = textBox(d, c);
      return b && x >= b.x - 4 && x <= b.x + b.w && y >= b.y - 4 && y <= b.y + b.h ? { body: true } : null;
    }
  }
  return null;
}

// ---- rendering ----------------------------------------------------------------------

export const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';

export function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function setLine(ctx: CanvasRenderingContext2D, s: { color: string; width: number; dash: number }) {
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.setLineDash(s.dash === 1 ? [6 * s.width, 4 * s.width] : s.dash === 2 ? [s.width, 3 * s.width] : []);
}

function line(ctx: CanvasRenderingContext2D, a: XY, b: XY) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, bg: string, fg = '#fff', align: CanvasTextAlign = 'center') {
  ctx.font = `12px ${FONT}`;
  const w = ctx.measureText(text).width + 12;
  const lx = align === 'center' ? x - w / 2 : align === 'left' ? x : x - w;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(lx, y - 10, w, 20, 3);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, lx + 6, y + 0.5);
}

/** Small pill with the drawing's journal role (KL, T1, WRONG IF ...) at its right end. */
function drawRoleTag(ctx: CanvasRenderingContext2D, d: Drawing, c: Conv) {
  const role = d.journal?.role;
  if (d.type === 'long' || d.type === 'short') return;
  const roleTag = role ? ROLES.find((r) => r[0] === role)?.[2] ?? '' : '';
  const tag = d.author === 'ai' ? (roleTag ? `AI · ${roleTag}` : 'AI') : roleTag;
  if (!tag) return;
  const p = d.points;
  let at: XY | null = null;
  let align: CanvasTextAlign = 'right';
  switch (d.type) {
    case 'rect': case 'fib': {
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (a && b) at = { x: Math.max(a.x, b.x) - 2, y: Math.min(a.y, b.y) + 12 };
      if (d.type === 'rect' && d.style.extendRight && at) at.x = c.w - 4;
      break;
    }
    case 'hline': { const y = c.y(p[0].price); if (y != null) at = { x: c.w - 4, y: y - 12 }; break; }
    case 'hray': { const a = xy(c, p[0]); if (a) at = { x: c.w - 4, y: a.y - 12 }; break; }
    case 'vline': { const x = c.x(p[0].time); if (x != null) { at = { x: x + 4, y: 14 }; align = 'left'; } break; }
    case 'trendline': {
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (a && b) { const r = a.x > b.x ? a : b; at = { x: r.x + 6, y: r.y }; align = 'left'; }
      break;
    }
    case 'text': { const a = xy(c, p[0]); if (a) { at = { x: a.x, y: a.y - 12 }; align = 'left'; } break; }
  }
  if (!at) return;
  ctx.save();
  ctx.globalAlpha = 0.92;
  label(ctx, tag, at.x, at.y, d.type === 'text' ? d.style.textColor : d.style.color, '#fff', align);
  ctx.restore();
}

export function fmt(p: number, digits: number): string {
  return p.toFixed(digits);
}

export function render(ctx: CanvasRenderingContext2D, d: Drawing, c: Conv, selected: boolean, hovered: boolean) {
  const s = d.style;
  const p = d.points;
  ctx.save();
  switch (d.type) {
    case 'trendline': {
      const seg = trendSegment(d, c);
      if (seg) { setLine(ctx, s); line(ctx, seg[0], seg[1]); }
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (a && b && d.text) lineText(ctx, d, a, b, c.bg);
      break;
    }
    case 'hline': {
      const y = c.y(p[0].price);
      if (y != null) { setLine(ctx, s); line(ctx, { x: 0, y }, { x: c.w, y }); }
      if (y != null && d.text) lineText(ctx, d, { x: 0, y }, { x: c.w, y }, c.bg);
      break;
    }
    case 'hray': {
      const a = xy(c, p[0]);
      if (a) { setLine(ctx, s); line(ctx, a, { x: c.w, y: a.y }); if (d.text) lineText(ctx, d, a, { x: c.w, y: a.y }, c.bg); }
      break;
    }
    case 'vline': {
      const x = c.x(p[0].time);
      if (x != null) { setLine(ctx, s); line(ctx, { x, y: 0 }, { x, y: c.h }); }
      break;
    }
    case 'rect': {
      const a = xy(c, p[0]), b = xy(c, p[1]);
      if (!a || !b) break;
      const l = Math.min(a.x, b.x), t = Math.min(a.y, b.y);
      let r = Math.max(a.x, b.x);
      if (s.extendRight) r = c.w;
      ctx.fillStyle = rgba(s.fill, s.fillOpacity);
      ctx.fillRect(l, t, r - l, Math.abs(a.y - b.y));
      setLine(ctx, s);
      ctx.strokeRect(l, t, r - l, Math.abs(a.y - b.y));
      boxText(ctx, d, l, t, r, t + Math.abs(a.y - b.y));
      break;
    }
    case 'fib':
      renderFib(ctx, d, c);
      break;
    case 'long':
    case 'short':
      renderPosition(ctx, d, c, selected);
      break;
    case 'text': {
      const b = textBox(d, c);
      if (!b) break;
      ctx.font = fontOf(s);
      ctx.fillStyle = s.textColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      b.lines.forEach((ln, i) => ctx.fillText(ln, b.x + 4, b.y + 3 + i * b.lh));
      if (selected || hovered) {
        ctx.strokeStyle = rgba('#2962ff', selected ? 1 : 0.5);
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x, b.y, b.w, b.h);
      }
      break;
    }
  }
  ctx.restore();
  drawRoleTag(ctx, d, c);

  if (selected || hovered) {
    ctx.save();
    for (const h of handles(d, c)) {
      if (!h) continue;
      ctx.beginPath();
      ctx.arc(h.x, h.y, selected ? 3.5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = c.bg;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = d.locked ? '#787b86' : '#2962ff';
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function fontOf(s: Style): string {
  return `${s.bold ? 'bold ' : ''}${s.fontSize}px ${FONT}`;
}

/** Text along a line segment: left/center/right along it, top/middle/bottom across it. */
function lineText(ctx: CanvasRenderingContext2D, d: Drawing, a: XY, b: XY, bg: string) {
  const s = d.style;
  const text = d.text.replace(/\s*\n\s*/g, ' ').trim();
  if (!text) return;
  let p = a, q = b;
  if (q.x < p.x) [p, q] = [q, p];
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  if (len < 1) return;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(Math.atan2(q.y - p.y, q.x - p.x));
  ctx.font = fontOf(s);
  const tw = ctx.measureText(text).width;
  const pad = 6;
  const x = s.textH === 'left' ? pad : s.textH === 'right' ? len - pad - tw : (len - tw) / 2;
  const gap = 4 + s.width / 2;
  ctx.textAlign = 'left';
  ctx.textBaseline = s.textV === 'top' ? 'bottom' : s.textV === 'bottom' ? 'top' : 'middle';
  const y = s.textV === 'top' ? -gap : s.textV === 'bottom' ? gap : 0;
  if (s.textV === 'middle') {
    ctx.fillStyle = bg;
    ctx.fillRect(x - 4, -s.fontSize * 0.65, tw + 8, s.fontSize * 1.3);
  }
  ctx.fillStyle = s.textColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** Text inside a box with left/center/right and top/middle/bottom placement. */
function boxText(ctx: CanvasRenderingContext2D, d: Drawing, l: number, t: number, r: number, b: number) {
  const s = d.style;
  if (!d.text) return;
  const lines = d.text.split('\n');
  const lh = s.fontSize * 1.25;
  const pad = 6;
  ctx.save();
  ctx.beginPath();
  ctx.rect(l, t, r - l, b - t);
  ctx.clip();
  ctx.font = fontOf(s);
  ctx.fillStyle = s.textColor;
  ctx.textAlign = s.textH;
  ctx.textBaseline = 'top';
  const x = s.textH === 'left' ? l + pad : s.textH === 'right' ? r - pad : (l + r) / 2;
  const blockH = lines.length * lh;
  const y0 = s.textV === 'top' ? t + pad : s.textV === 'bottom' ? b - pad - blockH : (t + b) / 2 - blockH / 2;
  lines.forEach((ln, i) => ctx.fillText(ln, x, y0 + i * lh + (lh - s.fontSize) / 2));
  ctx.restore();
}

function renderFib(ctx: CanvasRenderingContext2D, d: Drawing, c: Conv) {
  const s = d.style;
  const a = xy(c, d.points[0]), b = xy(c, d.points[1]);
  if (!a || !b) return;
  const l = s.extendLeft ? 0 : Math.min(a.x, b.x);
  const r = s.extendRight ? c.w : Math.max(a.x, b.x);
  const levels = s.fibLevels.filter((f) => f.visible).sort((m, n) => m.value - n.value);
  const ys = levels.map((f) => c.y(fibPrice(d, f.value)));
  // background bands between consecutive levels
  for (let i = 0; i + 1 < levels.length; i++) {
    const y0 = ys[i], y1 = ys[i + 1];
    if (y0 == null || y1 == null) continue;
    ctx.fillStyle = rgba(levels[i + 1].color, s.fillOpacity);
    ctx.fillRect(l, Math.min(y0, y1), r - l, Math.abs(y1 - y0));
  }
  ctx.font = `11px ${FONT}`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'right';
  levels.forEach((f, i) => {
    const y = ys[i];
    if (y == null) return;
    setLine(ctx, { color: f.color, width: s.width, dash: 0 });
    line(ctx, { x: l, y }, { x: r, y });
    ctx.fillStyle = f.color;
    const txt = s.showPrice ? `${f.value} (${fmt(fibPrice(d, f.value), c.digits)})` : `${f.value}`;
    ctx.fillText(txt, l - 4, y + 6);
  });
  setLine(ctx, { color: s.color, width: 1, dash: 1 });
  line(ctx, a, b);
}

function renderPosition(ctx: CanvasRenderingContext2D, d: Drawing, c: Conv, showLabels: boolean) {
  const s = d.style;
  const q = positionPrices(d);
  const x0 = c.x(q.t0), x1 = c.x(q.t1);
  const ye = c.y(q.entry), yt = c.y(q.target), ys = c.y(q.stop);
  if (x0 == null || x1 == null || ye == null || yt == null || ys == null) return;
  const l = Math.min(x0, x1), w = Math.abs(x1 - x0);
  ctx.fillStyle = rgba(s.profitColor, 0.22);
  ctx.fillRect(l, Math.min(ye, yt), w, Math.abs(yt - ye));
  ctx.fillStyle = rgba(s.lossColor, 0.22);
  ctx.fillRect(l, Math.min(ye, ys), w, Math.abs(ys - ye));
  setLine(ctx, { color: '#787b86', width: 1, dash: 0 });
  line(ctx, { x: l, y: ye }, { x: l + w, y: ye });
  const dig = c.digits;
  const tDist = Math.abs(q.target - q.entry), sDist = Math.abs(q.entry - q.stop);
  const rr = sDist > 0 ? (tDist / sDist).toFixed(2) : '∞';
  const ts = levelStats(d, q.target, dig), ss = levelStats(d, q.stop, dig);
  const mid = l + w / 2;
  const off = (y: number, other: number) => (y < other ? y - 14 : y + 14);
  // Labels only while the position is selected, so the chart stays clean.
  if (!showLabels) return;
  label(ctx, `Target: ${fmt(q.target, dig)} · ${ts.points} pts`, mid, off(yt, ye), s.profitColor);
  label(ctx, `Stop: ${fmt(q.stop, dig)} · ${ss.points} pts`, mid, off(ys, ye), s.lossColor);
  label(ctx, `${d.type === 'long' ? 'Long' : 'Short'} ${fmt(q.entry, dig)} · R:R ${rr}`, mid, ye, '#2a2e39', '#d1d4dc');
}

// ---- AI-readable description ----------------------------------------------------------

/** Formats a time as "YYYY-MM-DD HH:MM" without any time zone conversion. */
export function fmtTime(t: number): string {
  return new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

/** Plain summary with exact prices, written next to each drawing in the saved JSON. */
export function describe(d: Drawing, digits: number): Record<string, unknown> {
  const P = (x: number) => Number(x.toFixed(digits));
  const pt = (p: Pt) => ({ time: fmtTime(p.time), price: P(p.price) });
  const p = d.points;
  const base: Record<string, unknown> = { tool: d.type };
  if (d.text) base.label = d.text;
  if (d.journal?.day) base.day = d.journal.day;
  if (d.journal?.role) base.role = d.journal.role;
  if (d.journal?.idea) base.idea = d.journal.idea;
  if (d.journal?.model) base.model = d.journal.model;
  if (d.journal?.note) base.note = d.journal.note;
  if (d.author === 'ai') base.proposedByAi = true;
  switch (d.type) {
    case 'trendline':
      return { ...base, from: pt(p[0]), to: pt(p[1]), extendLeft: d.style.extendLeft, extendRight: d.style.extendRight };
    case 'hline':
      return { ...base, price: P(p[0].price) };
    case 'hray':
      return { ...base, price: P(p[0].price), from: fmtTime(p[0].time) };
    case 'vline':
      return { ...base, time: fmtTime(p[0].time) };
    case 'rect': {
      const [t0, t1] = [Math.min(p[0].time, p[1].time), Math.max(p[0].time, p[1].time)];
      return { ...base, top: P(Math.max(p[0].price, p[1].price)), bottom: P(Math.min(p[0].price, p[1].price)), from: fmtTime(t0), to: fmtTime(t1), extendRight: d.style.extendRight, color: d.style.color };
    }
    case 'fib':
      return {
        ...base, level1: pt(p[0]), level0: pt(p[1]),
        levels: d.style.fibLevels.filter((f) => f.visible).sort((a, b) => a.value - b.value).map((f) => ({ level: f.value, price: P(fibPrice(d, f.value)) })),
      };
    case 'long':
    case 'short': {
      const q = positionPrices(d);
      const sd = Math.abs(q.entry - q.stop);
      const ts = levelStats(d, q.target, digits), ss = levelStats(d, q.stop, digits);
      return {
        ...base, entry: P(q.entry), stop: P(q.stop), target: P(q.target),
        stopPoints: ss.points, targetPoints: ts.points,
        riskReward: sd ? Number((Math.abs(q.target - q.entry) / sd).toFixed(2)) : null, from: fmtTime(q.t0), to: fmtTime(q.t1),
      };
    }
    case 'text':
      return { ...base, at: pt(p[0]) };
  }
}
