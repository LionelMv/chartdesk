// Time zone handling. Bars and drawings keep broker server times internally;
// only what is shown on the chart (axis, crosshair, labels) is shifted.

let displayTz = 'broker';
let dataTz = 'UTC';

export function setZones(display: string, data: string) {
  displayTz = display;
  dataTz = data;
  cache.clear();
}

const fmts = new Map<string, Intl.DateTimeFormat>();
const cache = new Map<number, number>();

/** Offset (seconds) of an IANA zone from UTC at a UTC instant. */
export function zoneOffset(utc: number, tz: string): number {
  if (tz === 'UTC') return 0;
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    fmts.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(utc * 1000))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - utc;
}

/** Broker server time -> UTC (unix seconds). */
export function brokerToUtc(brokerT: number): number {
  return brokerT - dataOffset(brokerT);
}
/** UTC -> broker server time (exact except inside a clock change). */
export function utcToBroker(utc: number): number {
  return utc + dataOffset(utc + dataOffset(utc));
}
/** True when New York is on summer time at this UTC instant. */
export function usDst(utc: number): boolean {
  return zoneOffset(utc, 'America/New_York') === -4 * 3600;
}

/** Offset of the broker's server clock from UTC. */
function dataOffset(brokerT: number): number {
  if (dataTz === 'UTC') return 0;
  if (dataTz === 'nyclose') return zoneOffset(brokerT - 7200, 'America/New_York') + 7 * 3600;
  if (dataTz === 'EET') return zoneOffset(brokerT - 7200, 'Europe/Athens');
  const m = /^UTC([+-]\d+(?:\.\d+)?)$/.exec(dataTz);
  return m ? Math.round(Number(m[1]) * 3600) : 0;
}

/** Seconds to add to a broker time to get the time shown on the chart. */
export function shiftAt(brokerT: number): number {
  if (displayTz === 'broker') return 0;
  const hour = Math.floor(brokerT / 3600);
  let s = cache.get(hour);
  if (s == null) {
    const d = dataOffset(brokerT);
    s = zoneOffset(brokerT - d, displayTz) - d;
    if (cache.size > 200_000) cache.clear();
    cache.set(hour, s);
  }
  return s;
}

export const toDisplay = (brokerT: number) => brokerT + shiftAt(brokerT);
/** Inverse of toDisplay (exact except inside a DST jump). */
export const fromDisplay = (shownT: number) => shownT - shiftAt(shownT - shiftAt(shownT));

/** "UTC+3", "UTC+5:30", "UTC" for what the chart shows at this broker time. */
export function offsetLabel(brokerT: number): string {
  const utc = brokerToUtc(brokerT);
  const off = displayTz === 'broker' ? brokerT - utc : zoneOffset(utc, displayTz);
  if (!off) return 'UTC';
  const a = Math.abs(off), m = Math.round(a / 60) % 60;
  return `UTC${off < 0 ? '−' : '+'}${Math.floor(a / 3600)}${m ? ':' + String(m).padStart(2, '0') : ''}`;
}

export function zoneLabel(): string {
  return displayTz === 'broker' ? 'broker server time' : displayTz;
}

export const DISPLAY_ZONES: [string, string][] = [
  ['broker', 'Broker server time (no conversion)'],
  ['UTC', 'UTC'],
  ['Africa/Nairobi', '(UTC+3) Nairobi'],
  ['Africa/Johannesburg', '(UTC+2) Johannesburg'],
  ['Africa/Lagos', '(UTC+1) Lagos'],
  ['Europe/London', 'London'],
  ['Europe/Berlin', 'Berlin / Frankfurt'],
  ['Europe/Athens', 'Athens'],
  ['Europe/Moscow', '(UTC+3) Moscow'],
  ['Asia/Dubai', '(UTC+4) Dubai'],
  ['Asia/Kolkata', '(UTC+5:30) Kolkata'],
  ['Asia/Singapore', '(UTC+8) Singapore'],
  ['Asia/Hong_Kong', '(UTC+8) Hong Kong'],
  ['Asia/Tokyo', '(UTC+9) Tokyo'],
  ['Australia/Sydney', 'Sydney'],
  ['America/New_York', 'New York'],
  ['America/Chicago', 'Chicago'],
  ['America/Los_Angeles', 'Los Angeles'],
];

export const DATA_ZONES: [string, string][] = [
  ['EET', 'UTC+2 / +3, EU dates (most MT5 brokers)'],
  ['nyclose', 'UTC+2 / +3, US dates (New York + 7h)'],
  ['UTC', 'UTC+0'],
  ['UTC+1', 'Fixed UTC+1'],
  ['UTC+2', 'Fixed UTC+2'],
  ['UTC+3', 'Fixed UTC+3'],
];
