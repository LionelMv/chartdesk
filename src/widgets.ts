// Dark-themed replacements for native controls (color picker, select, date input).
// Native popups follow the desktop (GTK) theme, which is light on most systems.

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

// ---- floating layer shared by the popups -------------------------------------------------
let open: { box: HTMLElement; anchor: HTMLElement; onClose?: () => void } | null = null;

function closeFloating() {
  if (!open) return;
  const o = open;
  open = null;
  o.box.remove();
  o.onClose?.();
}

document.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest?.('.confirm-layer')) return;
  if (open && !open.box.contains(e.target as Node) && !open.anchor.contains(e.target as Node)) closeFloating();
}, true);
document.addEventListener('keydown', (e) => {
  if (open && e.key === 'Escape') { e.stopPropagation(); closeFloating(); }
}, true);
window.addEventListener('resize', closeFloating);

function showFloating(anchor: HTMLElement, box: HTMLElement, onClose?: () => void) {
  closeFloating();
  document.body.appendChild(box);
  open = { box, anchor, onClose };
  const r = anchor.getBoundingClientRect();
  const bw = box.offsetWidth, bh = box.offsetHeight;
  let left = r.left, top = r.bottom + 4;
  if (left + bw > window.innerWidth - 6) left = window.innerWidth - bw - 6;
  if (top + bh > window.innerHeight - 6) top = Math.max(6, r.top - bh - 4);
  box.style.left = `${Math.max(6, left)}px`;
  box.style.top = `${top}px`;
}

// ---- color picker --------------------------------------------------------------------------
const BASE = ['#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7', '#9c27b0', '#e91e63'];
const GRAYS = ['#ffffff', '#d1d4dc', '#b2b5be', '#9598a1', '#787b86', '#5d606b', '#434651', '#2a2e39', '#131722', '#000000'];

function mix(hex: string, with_: number, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (with_ - c) * amt));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

const PALETTE: string[][] = [
  GRAYS,
  BASE,
  BASE.map((c) => mix(c, 255, 0.75)),
  BASE.map((c) => mix(c, 255, 0.5)),
  BASE.map((c) => mix(c, 255, 0.25)),
  BASE.map((c) => mix(c, 0, 0.25)),
  BASE.map((c) => mix(c, 0, 0.5)),
];

const HEX = /^#?([0-9a-f]{6})$/i;

/** A swatch button that opens a dark palette popup. */
export function colorButton(get: () => string, set: (v: string) => void, title = ''): HTMLButtonElement {
  const b = el('button', 'swatch');
  b.type = 'button';
  b.title = title;
  const paint = () => { b.style.setProperty('--c', get()); };
  paint();
  b.onclick = () => {
    if (open?.anchor === b) { closeFloating(); return; }
    const box = el('div', 'float colorpop');
    for (const row of PALETTE) {
      const r = el('div', 'cp-row');
      for (const c of row) {
        const s = el('button', `cp-cell${c.toLowerCase() === get().toLowerCase() ? ' on' : ''}`);
        s.type = 'button';
        s.style.background = c;
        s.title = c;
        s.onclick = () => { set(c); paint(); closeFloating(); };
        r.appendChild(s);
      }
      box.appendChild(r);
    }
    const custom = el('div', 'cp-custom');
    const prev = el('span', 'cp-prev');
    prev.style.background = get();
    const inp = el('input', 'inp cp-hex') as HTMLInputElement;
    inp.value = get();
    inp.spellcheck = false;
    const apply = () => {
      const m = HEX.exec(inp.value.trim());
      inp.classList.toggle('bad', !m);
      if (m) { set(`#${m[1].toLowerCase()}`); paint(); prev.style.background = get(); }
    };
    inp.oninput = () => { const m = HEX.exec(inp.value.trim()); inp.classList.toggle('bad', !m); if (m) prev.style.background = `#${m[1]}`; };
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { apply(); closeFloating(); } if (e.key === 'Escape') closeFloating(); };
    const ok = el('button', 'btn small accent', 'Apply');
    ok.type = 'button';
    ok.onclick = () => { apply(); closeFloating(); };
    custom.append(prev, inp, ok);
    box.appendChild(custom);
    showFloating(b, box);
  };
  return b;
}

// ---- dropdown -------------------------------------------------------------------------------
export interface Dropdown extends HTMLButtonElement {
  setValue(v: string): void;
  setOptions(opts: [string, string][]): void;
}

/** A dark dropdown replacing <select>. opts are [value, label]. */
export function dropdown(opts: [string, string][], get: () => string, set: (v: string) => void, cls = ''): Dropdown {
  const b = el('button', `dd ${cls}`) as Dropdown;
  b.type = 'button';
  let options = opts;
  const label = el('span', 'dd-label');
  b.append(label, el('span', 'dd-caret', '<svg viewBox="0 0 10 6" width="10" height="6"><path d="M1 1 L5 5 L9 1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>'));
  const paint = () => { label.textContent = options.find(([v]) => v === get())?.[1] ?? get(); };
  paint();
  b.setValue = () => paint();
  b.setOptions = (o) => { options = o; paint(); };
  b.onclick = () => {
    if (open?.anchor === b) { closeFloating(); return; }
    const box = el('div', 'float ddmenu');
    box.style.minWidth = `${b.offsetWidth}px`;
    let current: HTMLElement | null = null;
    for (const [v, t] of options) {
      const it = el('button', `ddi${v === get() ? ' on' : ''}`);
      it.type = 'button';
      it.textContent = t;
      it.onclick = () => { set(v); paint(); closeFloating(); };
      if (v === get()) current = it;
      box.appendChild(it);
    }
    showFloating(b, box);
    current?.scrollIntoView({ block: 'nearest' });
  };
  return b;
}

// ---- date + time ------------------------------------------------------------------------------
/** Text field for "YYYY-MM-DD HH:MM" (no native, light-themed date picker). Values are unix seconds. */
export function dateTimeInput(get: () => number | null, set: (t: number) => void, fmt: (t: number) => string, placeholder = 'YYYY-MM-DD HH:MM'): HTMLInputElement {
  const i = el('input', 'inp dt') as HTMLInputElement;
  i.placeholder = placeholder;
  i.spellcheck = false;
  const v = get();
  if (v != null) i.value = fmt(v);
  const commit = () => {
    const t = parseDateTime(i.value);
    i.classList.toggle('bad', i.value.trim() !== '' && t == null);
    if (t != null) set(t);
  };
  i.onchange = commit;
  i.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); };
  return i;
}

/** Parses "YYYY-MM-DD", "YYYY-MM-DD HH:MM" or "YYYY.MM.DD HH:MM" as a wall-clock time (returned as if UTC). */
export function parseDateTime(s: string): number | null {
  const m = /^\s*(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?\s*$/.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi) / 1000;
}

export { closeFloating };

// ---- confirmation popup -------------------------------------------------------------------------
/** Dark yes/no popup above everything (also above open dialogs). Enter = OK, Esc = Cancel. */
export function confirmBox(message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const layer = el('div', 'confirm-layer');
    const dlg = el('div', 'dialog small confirm');
    const body = el('div', 'dlg-body');
    const p = el('p');
    p.textContent = message;
    body.appendChild(p);
    const foot = el('div', 'dlg-foot');
    const cancel = el('button', 'btn', 'Cancel');
    const ok = el('button', `btn ${danger ? 'danger' : 'accent'}`);
    ok.textContent = okLabel;
    foot.append(cancel, ok);
    dlg.append(body, foot);
    layer.appendChild(dlg);
    const done = (v: boolean) => {
      layer.remove();
      window.removeEventListener('keydown', key, true);
      resolve(v);
    };
    const key = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
    };
    cancel.onclick = () => done(false);
    ok.onclick = () => done(true);
    layer.onmousedown = (e) => { e.stopPropagation(); if (e.target === layer) done(false); };
    window.addEventListener('keydown', key, true);
    document.body.appendChild(layer);
    ok.focus();
  });
}
