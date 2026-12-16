export type TF = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN';
export const ALL_TFS: TF[] = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'];
export const TF_SEC: Record<TF, number> = {
  M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400, W1: 604800, MN: 2592000,
};
export const TF_LABEL: Record<TF, string> = {
  M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '1H', H4: '4H', D1: 'D', W1: 'W', MN: 'M',
};

export type ToolType = 'trendline' | 'hline' | 'hray' | 'vline' | 'rect' | 'fib' | 'long' | 'short' | 'text';
export type Tool = ToolType | 'cursor';

export interface Pt { time: number; price: number }

export interface FibLevel { value: number; color: string; visible: boolean }

export interface Style {
  color: string;
  width: number;
  /** 0 solid, 1 dashed, 2 dotted */
  dash: 0 | 1 | 2;
  fill: string;
  fillOpacity: number;
  extendLeft: boolean;
  extendRight: boolean;
  showPrice: boolean;
  fontSize: number;
  textColor: string;
  bold: boolean;
  /** Text position across the line / box: above, on, or below (top/middle/bottom inside a box). */
  textV: 'top' | 'middle' | 'bottom';
  /** Text position along the line / box. */
  textH: 'left' | 'center' | 'right';
  fibLevels: FibLevel[];
  profitColor: string;
  lossColor: string;
  /** Long/short: position size in lots. */
  lots: number;
  /** Long/short: account money per 1 point (smallest price step) for 1 lot. Gold and xxxUSD pairs: 1. */
  pointValue: number;
}

export interface Drawing {
  id: string;
  type: ToolType;
  points: Pt[];
  style: Style;
  /** Timeframes this drawing is shown on. */
  visible: TF[];
  text: string;
  locked: boolean;
  created: number;
  /** Journal data: which day this marking belongs to and what it means. */
  journal?: Journal;
  /** 'ai' = proposed by an AI agent (via the MCP server) and not yet accepted. */
  author?: 'ai';
}

/** What a drawing means in the bias journal. */
export type Role = '' | 'kl' | 't1' | 't2' | 't3' | 'wrong' | 'range_hi' | 'range_lo' | 'bias_bull' | 'bias_bear';
/** [role, menu label, short tag drawn on the chart] */
export const ROLES: [Role, string, string][] = [
  ['', 'No role', ''],
  ['kl', 'Key level (KL)', 'KL'],
  ['t1', 'Target 1', 'T1'],
  ['t2', 'Target 2', 'T2'],
  ['t3', 'Target 3', 'T3'],
  ['wrong', 'Wrong if', 'WRONG IF'],
  ['range_hi', 'Range high', 'RANGE H'],
  ['range_lo', 'Range low', 'RANGE L'],
  ['bias_bull', 'Bias: bullish', 'BIAS ▲'],
  ['bias_bear', 'Bias: bearish', 'BIAS ▼'],
];

export interface Journal {
  /** Trading day (YYYY-MM-DD, journal clock UTC+3). Positions default to their entry day. */
  day?: string;
  role?: Role;
  /** Positions only. */
  idea?: string;
  model?: string;
  note?: string;
}

export interface Overlays { asia: boolean; window: boolean; crt: boolean; swings: boolean }
export const DEFAULT_OVERLAYS: Overlays = { asia: false, window: false, crt: false, swings: false };

export interface Template {
  id: string;
  name: string;
  type: ToolType;
  style: Style;
  visible: TF[];
  text?: string;
}

export interface ChartSettings {
  upBody: string; downBody: string;
  upBorder: string; downBorder: string;
  upWick: string; downWick: string;
  showBody: boolean; showBorders: boolean; showWick: boolean;
  background: string;
  vertGrid: boolean; vertGridColor: string;
  horzGrid: boolean; horzGridColor: string;
  /** Time zone the chart is shown in: 'broker' (no conversion), 'UTC' or an IANA zone. */
  timezone: string;
  /** Time zone of the CSV data (broker server time): 'UTC', 'nyclose' (UTC+2/+3) or a fixed offset like 'UTC+2'. */
  dataTz: string;
}

export const DEFAULT_CHART: ChartSettings = {
  upBody: '#089981', downBody: '#f23645',
  upBorder: '#089981', downBorder: '#f23645',
  upWick: '#089981', downWick: '#f23645',
  showBody: true, showBorders: true, showWick: true,
  background: '#131722',
  vertGrid: true, vertGridColor: '#1f2330',
  horzGrid: true, horzGridColor: '#1f2330',
  timezone: 'broker',
  dataTz: 'EET',
};

export interface ChartTemplate { id: string; name: string; chart: ChartSettings }

export interface Settings {
  favorites: ToolType[];
  favBarPos: { x: number; y: number };
  templates: Template[];
  /** Style used for new drawings of each tool ("Save as default"). */
  defaults: Partial<Record<ToolType, { style: Style; visible: TF[] }>>;
  chart: ChartSettings;
  chartTemplates: ChartTemplate[];
  magnet: boolean;
  stayInDrawMode: boolean;
  symbol?: string;
  tf?: TF;
  /** How 4H candles are cut, per symbol (default: 'ny18' for gold, 'server' otherwise). */
  sessions?: Record<string, SessionMode>;
  overlays?: Overlays;
}

/** 'server': candles follow the broker's server clock (as MT5).
 *  'ny18': 4H candles start at 18:00 New York (the gold session open), whatever the season. */
export type SessionMode = 'server' | 'ny18';
export const defaultSession = (symbol: string): SessionMode => (/^XAU/i.test(symbol) ? 'ny18' : 'server');

export interface Bars { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[]; at_start: boolean; at_end: boolean }

export interface SymbolMeta {
  name: string; digits: number; base_sec: number; count: number; first: number; last: number; timeframes: TF[];
}

export const TOOL_INFO: Record<ToolType, { name: string; key?: string; icon: string }> = {
  trendline: { name: 'Trend line', key: 'Alt+T', icon: '<path d="M4 20 L20 4" /><circle cx="4" cy="20" r="2"/><circle cx="20" cy="4" r="2"/>' },
  hline: { name: 'Horizontal line', key: 'Alt+H', icon: '<path d="M2 12 H22" /><circle cx="12" cy="12" r="2"/>' },
  hray: { name: 'Horizontal ray', key: 'Alt+J', icon: '<path d="M7 12 H22" /><circle cx="6" cy="12" r="2"/>' },
  vline: { name: 'Vertical line', key: 'Alt+V', icon: '<path d="M12 2 V22" /><circle cx="12" cy="12" r="2"/>' },
  rect: { name: 'Rectangle', key: 'Alt+Shift+R', icon: '<rect x="4" y="6" width="16" height="12" rx="1"/>' },
  fib: { name: 'Fib retracement', key: 'Alt+F', icon: '<path d="M3 5 H21 M3 10 H21 M3 14 H21 M3 19 H21" /><path d="M5 19 L19 5" stroke-dasharray="2 2"/>' },
  long: { name: 'Long position', icon: '<rect x="4" y="4" width="16" height="9" fill="currentColor" fill-opacity=".25"/><rect x="4" y="13" width="16" height="7"/><path d="M8 10 L12 6 L16 10"/>' },
  short: { name: 'Short position', icon: '<rect x="4" y="4" width="16" height="7"/><rect x="4" y="11" width="16" height="9" fill="currentColor" fill-opacity=".25"/><path d="M8 14 L12 18 L16 14"/>' },
  text: { name: 'Text', icon: '<path d="M6 6 H18 M12 6 V19" />' },
};
