import { clone, DEFAULT_FIB, factoryStyle, fmtTime, newId, normalize, pointSize, type Conv } from './drawings';
import { dayOf } from './journal';
import { DATA_ZONES, DISPLAY_ZONES, fromDisplay, toDisplay } from './tz';
import { colorButton, confirmBox, dateTimeInput, dropdown } from './widgets';

const FONT_SIZES: [string, string][] = [8, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40].map((n) => [String(n), `${n}px`]);
const step = (digits: number) => String(1 / 10 ** digits);
const fmtNum = (x: number, digits: number) => x.toFixed(digits);
import type { DrawingManager } from './manager';
import { ALL_TFS, DEFAULT_CHART, TF_LABEL, TOOL_INFO, defaultSession, DEFAULT_OVERLAYS, ROLES, type Overlays, type Role, type ChartSettings, type Drawing, type SessionMode, type Settings, type Style, type TF, type Tool, type ToolType } from './types';

interface Ctx {
  mgr: DrawingManager;
  settings: () => Settings;
  saveSettings: () => void;
  conv: () => Conv;
  tf: () => TF;
  symbol: () => string;
  applyChart: (c: ChartSettings) => void;
  redrawOverlays: () => void;
  journalDir: () => string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const TOOL_ORDER: ToolType[] = ['trendline', 'hline', 'hray', 'vline', 'rect', 'fib', 'long', 'short', 'text'];
const LINE_TYPES: ToolType[] = ['trendline', 'hline', 'hray', 'vline', 'rect'];
const TEXT_TYPES: ToolType[] = ['text', 'rect', 'hline', 'hray'];

const ICONS = {
  cursor: '<path d="M6 3 L18 13 L12.5 14 L15.5 20.5 L13.5 21.3 L10.6 15 L6 19 Z"/>',
  magnet: '<path d="M6 4 V12 a6 6 0 0 0 12 0 V4 H14.5 V12 a2.5 2.5 0 0 1 -5 0 V4 Z"/><path d="M6 7.5 H9.5 M14.5 7.5 H18"/>',
  stay: '<path d="M4 20 L8 19 L19 8 L16 5 L5 16 Z"/><path d="M14 7 L17 10"/><circle cx="19" cy="19" r="2.2"/>',
  eye: '<path d="M2 12 C5 6 19 6 22 12 C19 18 5 18 2 12 Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M2 12 C5 6 19 6 22 12 C19 18 5 18 2 12 Z"/><path d="M4 4 L20 20"/>',
  trash: '<path d="M5 7 H19 M9.5 7 V4.5 H14.5 V7 M7 7 L8 20 H16 L17 7"/><path d="M10.5 10.5 V16.5 M13.5 10.5 V16.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11 V8 a4 4 0 0 1 8 0 V11"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11 V8 a4 4 0 0 1 7.6 -1.7"/>',
  clone: '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8 V5 a1 1 0 0 0 -1 -1 H5 a1 1 0 0 0 -1 1 V15 a1 1 0 0 0 1 1 H8"/>',
  save: '<path d="M5 4 H16 L20 8 V19 a1 1 0 0 1 -1 1 H5 a1 1 0 0 1 -1 -1 V5 a1 1 0 0 1 1 -1 Z"/><path d="M8 4 V9 H15 V4"/><rect x="8" y="13" width="8" height="7"/>',
  text: '<path d="M6 6 H18 M12 6 V19"/>',
  grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  star: '<path d="M12 3 L14.7 8.8 L21 9.5 L16.3 13.8 L17.6 20 L12 16.9 L6.4 20 L7.7 13.8 L3 9.5 L9.3 8.8 Z"/>',
};

const svg = (body: string, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (html) e.innerHTML = html;
  return e;
}

export function initUi(ctx: Ctx) {
  const { mgr } = ctx;
  const wrap = $('chartwrap');
  const toolsEl = $('tools');
  const favEl = $('favbar');
  const propEl = $('propbar');
  const pop = $('popover');
  const modal = $('modal');
  const editor = $<HTMLTextAreaElement>('texteditor');

  // ---- edits with undo coalescing ------------------------------------------------
  let lastEdit = { id: '', at: 0 };
  function edit(fn: (d: Drawing) => void) {
    const d = mgr.selected;
    if (!d) return;
    const now = Date.now();
    if (lastEdit.id !== d.id || now - lastEdit.at > 1200) mgr.beginEdit();
    lastEdit = { id: d.id, at: now };
    fn(d);
    remember(d);
    mgr.changed();
  }

  /** New drawings of a tool start from the last style/visibility you applied to that tool. */
  function remember(d: Drawing) {
    ctx.settings().defaults[d.type] = { style: clone(d.style), visible: [...d.visible] };
    ctx.saveSettings();
  }

  /** The live drawing with this id (popups may hold an older copy after undo/redo). */
  function live(d: Drawing): Drawing | null {
    return mgr.drawings.find((x) => x.id === d.id) ?? null;
  }

  /** Name field with suggestions of existing templates; asks before overwriting one. */
  function templateSaver(names: () => string[], save: (name: string) => void, done: () => void): HTMLElement {
    const wrap = el('div', { class: 'tpl-saver' });
    const row = el('div', { class: 'tpl-save' });
    const inp = el('input', { type: 'text', placeholder: 'Save as… (template name)', class: 'inp', spellcheck: 'false' }) as HTMLInputElement;
    const sb = el('button', { class: 'btn small accent' }, 'Save');
    const sug = el('div', { class: 'tpl-sug' });
    sug.hidden = true;
    const showSug = () => {
      const q = inp.value.trim().toLowerCase();
      const list = q ? names().filter((n) => n.toLowerCase().includes(q)) : [];
      sug.innerHTML = '';
      sug.hidden = !list.length;
      for (const n of list) {
        const exact = n.toLowerCase() === q;
        const it = el('button', { class: `tpl-sug-item${exact ? ' exact' : ''}`, type: 'button' });
        it.textContent = n;
        if (exact) it.appendChild(el('span', { class: 'muted' }, ' — exists, saving overwrites'));
        it.onmousedown = (e) => { e.preventDefault(); inp.value = n; showSug(); inp.focus(); };
        sug.appendChild(it);
      }
    };
    const doSave = async () => {
      const n = inp.value.trim();
      if (!n) { inp.focus(); return; }
      const existing = names().find((x) => x.toLowerCase() === n.toLowerCase());
      if (existing && !(await confirmBox(`A template named "${existing}" already exists. Overwrite it?`, 'Overwrite'))) { inp.focus(); return; }
      save(existing ?? n);
      done();
    };
    inp.oninput = showSug;
    inp.onblur = () => { setTimeout(() => { sug.hidden = true; }, 100); };
    inp.onfocus = showSug;
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') doSave(); if (e.key === 'Escape') { sug.hidden = true; } };
    sb.onclick = doSave;
    row.append(inp, sb);
    wrap.append(row, sug);
    return wrap;
  }

  // ---- left toolbar ----------------------------------------------------------------------
  function toolButton(t: Tool, withStar: boolean): HTMLButtonElement {
    const info = t === 'cursor' ? { name: 'Cursor', key: 'Esc', icon: ICONS.cursor } : TOOL_INFO[t];
    const b = el('button', { class: `tool${mgr.tool === t ? ' active' : ''}`, title: `${info.name}${info.key ? ` (${info.key})` : ''}`, 'data-tool': t }, svg(info.icon));
    b.onclick = () => mgr.setTool(mgr.tool === t && t !== 'cursor' ? 'cursor' : t);
    if (withStar && t !== 'cursor') {
      const fav = ctx.settings().favorites.includes(t);
      const s = el('span', { class: `star${fav ? ' on' : ''}`, title: fav ? 'Remove from favorites' : 'Add to favorites' }, svg(ICONS.star));
      s.onclick = (e) => { e.stopPropagation(); toggleFav(t); };
      b.appendChild(s);
      b.oncontextmenu = (e) => { e.preventDefault(); toggleFav(t); };
    }
    return b;
  }

  function toggle(icon: string, title: string, on: boolean, fn: () => void, extra = '') {
    const b = el('button', { class: `tool${on ? ' active' : ''} ${extra}`, title }, svg(icon));
    b.onclick = fn;
    return b;
  }

  function renderTools() {
    const s = ctx.settings();
    toolsEl.innerHTML = '';
    toolsEl.appendChild(toolButton('cursor', false));
    toolsEl.appendChild(el('div', { class: 'tsep' }));
    for (const t of TOOL_ORDER) toolsEl.appendChild(toolButton(t, true));
    toolsEl.appendChild(el('div', { class: 'tsep' }));
    toolsEl.appendChild(toggle(ICONS.magnet, 'Magnet: snap to candle open/high/low/close. Hold Ctrl to flip it for one action.', s.magnet, () => { s.magnet = !s.magnet; ctx.saveSettings(); renderTools(); }));
    toolsEl.appendChild(toggle(ICONS.stay, 'Stay in drawing mode', s.stayInDrawMode, () => { s.stayInDrawMode = !s.stayInDrawMode; ctx.saveSettings(); renderTools(); }));
    toolsEl.appendChild(toggle(mgr.hideAll ? ICONS.eyeOff : ICONS.eye, mgr.hideAll ? 'Show all drawings' : 'Hide all drawings', mgr.hideAll, () => { mgr.hideAll = !mgr.hideAll; mgr.select(null); renderTools(); mgr.redraw(); }));
    toolsEl.appendChild(toggle(ICONS.trash, 'Remove all drawings', false, () => confirmDeleteAll(), 'danger'));
  }

  function toggleFav(t: ToolType) {
    const s = ctx.settings();
    s.favorites = s.favorites.includes(t) ? s.favorites.filter((x) => x !== t) : [...s.favorites, t];
    ctx.saveSettings();
    renderTools();
    renderFav();
  }

  // ---- favorites bar (floating, draggable) -----------------------------------------------------
  function renderFav() {
    const s = ctx.settings();
    favEl.innerHTML = '';
    favEl.hidden = s.favorites.length === 0;
    if (favEl.hidden) return;
    const grip = el('div', { class: 'grip', title: 'Drag to move' }, svg(ICONS.grip));
    favEl.appendChild(grip);
    for (const t of TOOL_ORDER.filter((x) => s.favorites.includes(x))) favEl.appendChild(toolButton(t, false));
    placeFav();
    grip.onmousedown = (e) => {
      e.preventDefault();
      const mouse0 = { x: e.clientX, y: e.clientY };
      const pos0 = { x: favEl.offsetLeft, y: favEl.offsetTop };
      const move = (m: MouseEvent) => {
        s.favBarPos = { x: Math.round(pos0.x + m.clientX - mouse0.x), y: Math.round(pos0.y + m.clientY - mouse0.y) };
        placeFav();
      };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); ctx.saveSettings(); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    };
  }

  function placeFav() {
    const p = ctx.settings().favBarPos;
    const maxX = Math.max(0, wrap.clientWidth - favEl.offsetWidth - 4);
    const maxY = Math.max(0, wrap.clientHeight - favEl.offsetHeight - 4);
    favEl.style.left = `${Math.min(Math.max(0, p.x), maxX)}px`;
    favEl.style.top = `${Math.min(Math.max(0, p.y), maxY)}px`;
  }

  // ---- popover ------------------------------------------------------------------------------------
  function openPop(anchor: HTMLElement, build: (box: HTMLElement) => void) {
    pop.innerHTML = '';
    build(pop);
    pop.hidden = false;
    const wr = wrap.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
    pop.style.left = `${Math.min(ar.left - wr.left, wr.width - pop.offsetWidth - 8)}px`;
    pop.style.top = `${Math.max(4, ar.bottom - wr.top + 6)}px`;
  }
  function closePop() { pop.hidden = true; }

  // ---- overlays menu (top bar) ----------------------------------------------------------------------
  const ovBtn = $('overlaysBtn');
  ovBtn.onclick = () => (pop.hidden ? openPop(ovBtn, overlaysMenu) : closePop());
  function overlaysMenu(box: HTMLElement) {
    const s = ctx.settings();
    const o: Overlays = { ...DEFAULT_OVERLAYS, ...(s.overlays ?? {}) };
    box.appendChild(el('div', { class: 'pop-title' }, 'Overlays'));
    const items: [keyof Overlays, string, string][] = [
      ['asia', 'Asia high / low', 'session open through the 08:45 15m candle: 01:00-09:00 UTC+3 (02:00-10:00 when US summer time is off), up to 1H'],
      ['window', 'Trading window', '07:00-14:00 UTC+3 (08:00-15:00 when US summer time is off), up to 1H'],
      ['crt', 'CRT markers', 'on candle 2: in / eng / out, H = hammer, IH = inverted hammer'],
      ['swings', 'Swing highs / lows', 'intact, swept (wick, closed back) or broken (body close)'],
    ];
    for (const [k, label, hint] of items) {
      const row = el('label', { class: 'chk ov-row', title: hint }, `<input type="checkbox" ${o[k] ? 'checked' : ''}/> <span>${label}<small>${hint}</small></span>`);
      (row.firstChild as HTMLInputElement).dataset.ov = k;
      (row.firstChild as HTMLInputElement).onchange = (e) => {
        s.overlays = { ...o, [k]: (e.target as HTMLInputElement).checked };
        o[k] = s.overlays[k];
        ctx.saveSettings();
        ctx.redrawOverlays();
      };
      box.appendChild(row);
    }
  }
  document.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest?.('.confirm-layer')) return;
    if (!pop.hidden && !pop.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('[data-pop]')) closePop();
  }, true);

  // ---- properties bar for the selected drawing -------------------------------------------------------
  function renderProp() {
    const d = mgr.selected;
    propEl.innerHTML = '';
    propEl.hidden = !d;
    if (!d) return;
    const s = d.style;
    const add = (n: HTMLElement) => propEl.appendChild(n);
    const btn = (icon: string, title: string, fn: (b: HTMLButtonElement) => void, extra: Record<string, string> = {}) => {
      const b = el('button', { class: 'pbtn', title, ...extra }, svg(icon));
      b.onclick = () => fn(b);
      return b;
    };
    add(el('span', { class: 'pname' }, TOOL_INFO[d.type].name));
    add(btn(ICONS.save, 'Templates (save / apply)', (b) => openPop(b, (box) => templateMenu(box, d)), { 'data-pop': '1', 'data-role': 'templates' }));

    const color = (title: string, get: () => string, set: (v: string) => void) => colorButton(get, (v) => edit(() => set(v)), title);
    if (d.type === 'text') add(color('Text color', () => s.textColor, (v) => { s.textColor = v; }));
    else if (d.type !== 'long' && d.type !== 'short') add(color('Line color', () => s.color, (v) => { s.color = v; }));
    if (d.type === 'rect') add(color('Background', () => s.fill, (v) => { s.fill = v; }));
    if (d.type !== 'text' && d.type !== 'long' && d.type !== 'short') {
      const w = dropdown([['1', '1px'], ['2', '2px'], ['3', '3px'], ['4', '4px']], () => String(s.width), (v) => edit(() => { s.width = Number(v); }), 'small');
      w.title = 'Line width';
      add(w);
    }
    if (LINE_TYPES.includes(d.type)) {
      const st = dropdown([['0', '━━━'], ['1', '╍╍╍'], ['2', '┅┅┅']], () => String(s.dash), (v) => edit(() => { s.dash = Number(v) as 0 | 1 | 2; }), 'small');
      st.title = 'Line style';
      add(st);
    }
    if (TEXT_TYPES.includes(d.type) || d.type === 'trendline') add(btn(ICONS.text, 'Edit text', () => openEditor(d, false)));
    if (d.type !== 'long' && d.type !== 'short') {
      const role = dropdown(ROLES.map(([v, , tag]) => [v, tag || 'Role']), () => d.journal?.role ?? '',
        (v) => edit((x) => { x.journal = { ...(x.journal ?? {}), role: v as Role }; }), 'small');
      role.title = 'Journal role (key level, target, wrong-if, range, bias)';
      role.dataset.role = 'journal-role';
      add(role);
    }
    const vis = el('button', { class: 'pbtn wide', title: 'Visibility on timeframes', 'data-pop': '1' }, `${svg(ICONS.eye)}<span>${visSummary(d)}</span>`);
    vis.onclick = () => openPop(vis, (box) => visibilityMenu(box, d));
    add(vis);
    if (d.author === 'ai') {
      const acc = el('button', { class: 'pbtn wide accept', title: 'Proposed by an AI agent: keep it as your own drawing' }, 'Accept');
      acc.onclick = () => { edit((x) => { delete x.author; }); renderProp(); };
      add(acc);
    }
    add(btn(ICONS.gear, 'Settings', () => openSettings(d)));
    add(btn(d.locked ? ICONS.lock : ICONS.unlock, d.locked ? 'Unlock' : 'Lock', () => { edit((x) => { x.locked = !x.locked; }); renderProp(); }));
    add(btn(ICONS.clone, 'Clone (Ctrl+C, Ctrl+V)', () => { mgr.copy(); mgr.paste(); }));
    add(btn(ICONS.trash, 'Remove (Delete)', () => mgr.remove(d.id)));
  }

  function visSummary(d: Drawing): string {
    return d.visible.length === ALL_TFS.length ? 'All' : visLabel(d.visible);
  }

  function visibilityMenu(box: HTMLElement, d: Drawing) {
    box.appendChild(el('div', { class: 'pop-title' }, 'Visible on timeframes'));
    const grid = el('div', { class: 'tfgrid' });
    for (const tf of ALL_TFS) {
      const lab = el('label', {}, `<input type="checkbox" ${d.visible.includes(tf) ? 'checked' : ''}/> ${TF_LABEL[tf]}`);
      (lab.firstChild as HTMLInputElement).onchange = (e) => {
        const on = (e.target as HTMLInputElement).checked;
        edit((x) => { x.visible = ALL_TFS.filter((t) => (t === tf ? on : x.visible.includes(t))); });
        reopenVisibility();
      };
      grid.appendChild(lab);
    }
    box.appendChild(grid);
    const cur = ctx.tf();
    const ci = ALL_TFS.indexOf(cur);
    const quick: [string, TF[]][] = [
      ['All', [...ALL_TFS]],
      [`Only ${TF_LABEL[cur]}`, [cur]],
      [`${TF_LABEL[cur]} and above`, ALL_TFS.slice(ci)],
      [`${TF_LABEL[cur]} and below`, ALL_TFS.slice(0, ci + 1)],
    ];
    const row = el('div', { class: 'pop-actions' });
    for (const [name, tfs] of quick) {
      const b = el('button', { class: 'btn small' }, name);
      b.onclick = () => { edit((x) => { x.visible = [...tfs]; }); reopenVisibility(); };
      row.appendChild(b);
    }
    box.appendChild(row);
  }

  /** Re-renders the properties bar and keeps the visibility popover open with fresh state. */
  function reopenVisibility() {
    renderProp();
    const d = mgr.selected;
    const anchor = propEl.querySelector('.wide') as HTMLElement | null;
    if (d && anchor) openPop(anchor, (box) => visibilityMenu(box, d));
  }

  function templateMenu(box: HTMLElement, d: Drawing) {
    const s = ctx.settings();
    const rebuild = () => { box.innerHTML = ''; templateMenu(box, d); };
    box.appendChild(el('div', { class: 'pop-title' }, `${TOOL_INFO[d.type].name} templates`));
    box.appendChild(templateSaver(
      () => s.templates.filter((t) => t.type === d.type).map((t) => t.name),
      (name) => {
        const cur = live(d) ?? d;
        const existing = s.templates.find((t) => t.type === d.type && t.name === name);
        const tpl = { id: existing?.id ?? newId(), name, type: d.type, style: clone(cur.style), visible: [...cur.visible], text: cur.text ?? '' };
        s.templates = existing ? s.templates.map((t) => (t.id === tpl.id ? tpl : t)) : [...s.templates, tpl];
        ctx.saveSettings();
      },
      rebuild));
    box.appendChild(el('div', { class: 'pop-sep' }));
    const list = s.templates.filter((t) => t.type === d.type);
    if (!list.length) box.appendChild(el('div', { class: 'muted', style: 'padding:2px 6px' }, 'No templates saved yet'));
    for (const t of list) {
      const row = el('div', { class: 'tpl-row' });
      const name = el('button', { class: 'tpl-name', title: `Apply (${visLabel(t.visible)})` });
      name.textContent = t.name;
      name.appendChild(el('span', { class: 'tpl-vis' }, visLabel(t.visible)));
      name.onclick = () => {
        mgr.select(d.id);
        edit((x) => { x.style = normalize({ type: x.type, style: clone(t.style) } as Drawing).style; x.visible = [...t.visible]; if (t.text) x.text = t.text; });
        closePop();
        renderProp();
      };
      const del = el('button', { class: 'tpl-del', title: 'Delete template' }, '×');
      del.onclick = async () => {
        if (!(await confirmBox(`Delete the template "${t.name}"? This cannot be undone.`, 'Delete', true))) return;
        s.templates = s.templates.filter((x) => x.id !== t.id);
        ctx.saveSettings();
        rebuild();
      };
      row.append(name, del);
      box.appendChild(row);
    }
    box.appendChild(el('div', { class: 'pop-sep' }));
    const reset = el('button', { class: 'menu-item' }, 'Reset to factory style');
    reset.onclick = () => { edit((x) => { x.style = factoryStyle(d.type); }); closePop(); renderProp(); };
    box.appendChild(reset);
  }

  function visLabel(v: TF[]): string {
    if (v.length === ALL_TFS.length) return 'all TFs';
    if (!v.length) return 'hidden';
    const idx = v.map((t) => ALL_TFS.indexOf(t)).sort((a, b) => a - b);
    const contiguous = idx.every((x, i) => i === 0 || x === idx[i - 1] + 1);
    if (contiguous && v.length > 2) return `${TF_LABEL[ALL_TFS[idx[0]]]}–${TF_LABEL[ALL_TFS[idx[idx.length - 1]]]}`;
    return idx.map((i) => TF_LABEL[ALL_TFS[i]]).join(', ');
  }

  // ---- dialogs -------------------------------------------------------------------------------------
  type Form = ReturnType<typeof formOn>;
  function formOn(body: HTMLElement) {
    return {
      section(title: string) { body.appendChild(el('div', { class: 'dlg-sec' }, title)); },
      row(label: string, ...inputs: HTMLElement[]) {
        const r = el('div', { class: 'dlg-row' });
        r.appendChild(el('label', {}, label));
        const box = el('div', { class: 'dlg-inputs' });
        box.append(...inputs);
        r.appendChild(box);
        body.appendChild(r);
      },
      color(get: () => string, set: (v: string) => void, title = '') {
        return colorButton(get, set, title);
      },
      num(get: () => number, set: (v: number) => void, step = 'any', width = '90px') {
        const i = el('input', { type: 'number', step, class: 'inp', style: `width:${width}` }) as HTMLInputElement;
        i.value = String(get());
        i.oninput = () => { if (i.value !== '' && !Number.isNaN(Number(i.value))) set(Number(i.value)); };
        return i;
      },
      check(label: string, get: () => boolean, set: (v: boolean) => void) {
        const l = el('label', { class: 'chk' }, `<input type="checkbox" ${get() ? 'checked' : ''}/> ${label}`);
        (l.firstChild as HTMLInputElement).onchange = (e) => set((e.target as HTMLInputElement).checked);
        return l;
      },
      select(opts: [string, string][], get: () => string, set: (v: string) => void) {
        return dropdown(opts, get, set);
      },
      muted(text: string) { return el('span', { class: 'muted' }, text); },
    };
  }

  function dialogShell(title: string, onClose: () => void) {
    modal.innerHTML = '';
    const dlg = el('div', { class: 'dialog' });
    dlg.appendChild(el('div', { class: 'dlg-title' }, title));
    const tabs = el('div', { class: 'dlg-tabs' });
    tabs.hidden = true;
    dlg.appendChild(tabs);
    const body = el('div', { class: 'dlg-body' });
    dlg.appendChild(body);
    const foot = el('div', { class: 'dlg-foot' });
    dlg.appendChild(foot);
    modal.appendChild(dlg);
    modal.hidden = false;
    const close = () => { modal.hidden = true; onClose(); };
    modal.onmousedown = (e) => { if (e.target === modal) close(); };
    modal.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); };
    return { dlg, tabs, body, foot, close };
  }

  interface TplItem { name: string; apply: () => void; remove: () => void }
  /** "Template ▾" dropdown in a dialog footer. */
  function templateDropdown(dlg: HTMLElement, items: () => TplItem[], saveAs: (name: string) => void, applyDefault: () => void, defaultLabel = 'Apply default') {
    const btn = el('button', { class: 'btn dd-btn' }, 'Template ▾');
    const menu = el('div', { class: 'dd-menu' });
    menu.hidden = true;
    dlg.appendChild(menu);
    const build = () => {
      menu.innerHTML = '';
      menu.appendChild(templateSaver(() => items().map((i) => i.name), saveAs, build));
      const def = el('button', { class: 'menu-item' }, defaultLabel);
      def.onclick = () => { applyDefault(); menu.hidden = true; };
      menu.appendChild(def);
      const list = items();
      menu.appendChild(el('div', { class: 'pop-sep' }));
      if (!list.length) menu.appendChild(el('div', { class: 'muted', style: 'padding:4px 6px' }, 'No saved templates yet'));
      for (const it of list) {
        const row = el('div', { class: 'tpl-row' });
        const name = el('button', { class: 'tpl-name', title: 'Apply' });
        name.textContent = it.name;
        name.onclick = () => { it.apply(); menu.hidden = true; };
        const del = el('button', { class: 'tpl-del', title: 'Delete template' }, '×');
        del.onclick = async () => {
          if (!(await confirmBox(`Delete the template "${it.name}"? This cannot be undone.`, 'Delete', true))) return;
          it.remove();
          build();
        };
        row.append(name, del);
        menu.appendChild(row);
      }
    };
    btn.onclick = () => {
      build();
      menu.hidden = !menu.hidden;
      menu.style.left = `${btn.offsetLeft}px`;
      menu.style.bottom = `${dlg.offsetHeight - btn.offsetTop + 6}px`;
    };
    dlg.addEventListener('mousedown', (e) => { if (!menu.contains(e.target as Node) && !btn.contains(e.target as Node)) menu.hidden = true; });
    return btn;
  }

  const LINE_TEXT: ToolType[] = ['trendline', 'hline', 'hray'];

  type DrawTab = 'inputs' | 'style' | 'text' | 'levels' | 'coords' | 'visibility' | 'journal';

  function drawingTabs(t: ToolType): [DrawTab, string][] {
    if (t === 'long' || t === 'short') return [['inputs', 'Inputs'], ['journal', 'Journal'], ['style', 'Style'], ['visibility', 'Visibility']];
    const tabs: [DrawTab, string][] = [['style', 'Style']];
    if (t === 'fib') tabs.push(['levels', 'Levels']);
    if (TEXT_TYPES.includes(t) || t === 'trendline') tabs.push(['text', 'Text']);
    tabs.push(['coords', 'Coordinates'], ['journal', 'Journal'], ['visibility', 'Visibility']);
    return tabs;
  }

  function openSettings(d: Drawing) {
    const w = clone(d);
    const tabs = drawingTabs(d.type);
    let tab: DrawTab = tabs[0][0];
    const sh = dialogShell(`${TOOL_INFO[d.type].name} settings`, () => {});
    sh.dlg.classList.add('tabbed');
    const render = () => {
      sh.tabs.hidden = false;
      sh.tabs.innerHTML = '';
      for (const [id, name] of tabs) {
        const b = el('button', { class: `dlg-tab${tab === id ? ' active' : ''}` }, name);
        b.onclick = () => { tab = id; render(); };
        sh.tabs.appendChild(b);
      }
      sh.body.innerHTML = '';
      buildDrawingTab(formOn(sh.body), sh.body, w, tab);
    };
    render();
    const s = ctx.settings();
    const tpl = templateDropdown(sh.dlg,
      () => s.templates.filter((t) => t.type === d.type).map((t) => ({
        name: t.name,
        apply: () => { w.style = normalize({ type: d.type, style: clone(t.style) } as Drawing).style; w.visible = [...t.visible]; if (t.text) w.text = t.text; render(); },
        remove: () => { s.templates = s.templates.filter((x) => x.id !== t.id); ctx.saveSettings(); },
      })),
      (name) => {
        const existing = s.templates.find((t) => t.type === d.type && t.name === name);
        const t = { id: existing?.id ?? newId(), name, type: d.type, style: clone(w.style), visible: [...w.visible], text: w.text ?? '' };
        s.templates = existing ? s.templates.map((x) => (x.id === t.id ? t : x)) : [...s.templates, t];
        ctx.saveSettings();
      },
      () => { w.style = factoryStyle(d.type); render(); },
      'Reset to factory style');
    const cancel = el('button', { class: 'btn' }, 'Cancel');
    const ok = el('button', { class: 'btn accent' }, 'OK');
    cancel.onclick = sh.close;
    ok.onclick = () => {
      const target = live(d);
      sh.close();
      if (!target) return;
      mgr.beginEdit();
      Object.assign(target, w);
      remember(target);
      mgr.changed();
      renderProp();
    };
    sh.foot.append(tpl, el('div', { class: 'spacer' }), cancel, ok);
  }

  function buildDrawingTab(f: Form, body: HTMLElement, w: Drawing, tab: DrawTab) {
    const s = w.style;
    const t = w.type;
    const p = w.points;
    const step = String(pointSize(mgr.digits));
    const timeIn = (get: () => number, set: (v: number) => void) =>
      dateTimeInput(() => toDisplay(get()), (v) => set(fromDisplay(v)), fmtTime);
    const price = (i: number) => f.num(() => p[i].price, (v) => { p[i].price = v; }, step, '120px');

    if (tab === 'style') {
      if (t !== 'text' && t !== 'long' && t !== 'short') {
        f.row('Line', f.color(() => s.color, (v) => { s.color = v; }),
          f.select([['1', '1px'], ['2', '2px'], ['3', '3px'], ['4', '4px']], () => String(s.width), (v) => { s.width = Number(v); }),
          ...(LINE_TYPES.includes(t) ? [f.select([['0', 'Solid'], ['1', 'Dashed'], ['2', 'Dotted']], () => String(s.dash), (v) => { s.dash = Number(v) as 0 | 1 | 2; })] : []));
      }
      if (t === 'text') f.row('Text', f.color(() => s.textColor, (v) => { s.textColor = v; }), f.select(FONT_SIZES, () => String(s.fontSize), (v) => { s.fontSize = Number(v); }), f.check('Bold', () => s.bold, (v) => { s.bold = v; }));
      if (t === 'rect') f.row('Background', f.color(() => s.fill, (v) => { s.fill = v; }), f.num(() => Math.round(s.fillOpacity * 100), (v) => { s.fillOpacity = Math.max(0, Math.min(100, v)) / 100; }, '5', '70px'), f.muted('% opacity'));
      if (t === 'fib') f.row('Bands', f.num(() => Math.round(s.fillOpacity * 100), (v) => { s.fillOpacity = Math.max(0, Math.min(100, v)) / 100; }, '5', '70px'), f.muted('% opacity'));
      if (t === 'trendline' || t === 'fib') f.row('Extend', f.check('Left', () => s.extendLeft, (v) => { s.extendLeft = v; }), f.check('Right', () => s.extendRight, (v) => { s.extendRight = v; }));
      if (t === 'rect') f.row('Extend', f.check('Right', () => s.extendRight, (v) => { s.extendRight = v; }));
      if (t === 'hline' || t === 'hray' || t === 'fib') f.row('Prices', f.check('Show price labels', () => s.showPrice, (v) => { s.showPrice = v; }));
      if (t === 'long' || t === 'short') {
        f.row('Target zone', f.color(() => s.profitColor, (v) => { s.profitColor = v; }));
        f.row('Stop zone', f.color(() => s.lossColor, (v) => { s.lossColor = v; }));
      }
      if (t === 'text') {
        const ta = el('textarea', { class: 'inp', rows: '3', placeholder: 'Text' }) as HTMLTextAreaElement;
        ta.value = w.text;
        ta.oninput = () => { w.text = ta.value; };
        ta.onkeydown = (e) => e.stopPropagation();
        f.row('', ta);
      }
    }

    if (tab === 'text') {
      const ta = el('textarea', { class: 'inp', rows: '3', placeholder: 'Text shown on the drawing' }) as HTMLTextAreaElement;
      ta.value = w.text;
      ta.oninput = () => { w.text = ta.value; };
      ta.onkeydown = (e) => e.stopPropagation();
      f.row('Text', ta);
      f.row('Font', f.color(() => s.textColor, (v) => { s.textColor = v; }, 'Text color'),
        f.select(FONT_SIZES, () => String(s.fontSize), (v) => { s.fontSize = Number(v); }),
        f.check('Bold', () => s.bold, (v) => { s.bold = v; }));
      const lineish = LINE_TEXT.includes(t);
      f.row('Vertical', f.select(lineish ? [['top', 'Top (above line)'], ['middle', 'Middle (on line)'], ['bottom', 'Bottom (below line)']] : [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], () => s.textV, (v) => { s.textV = v as Style['textV']; }));
      f.row('Horizontal', f.select([['left', 'Left'], ['center', 'Center'], ['right', 'Right']], () => s.textH, (v) => { s.textH = v as Style['textH']; }));
    }

    if (tab === 'levels') {
      const lv = el('div', { class: 'levels' });
      const draw = () => {
        lv.innerHTML = '';
        s.fibLevels.forEach((fl, i) => {
          const r = el('div', { class: 'lvl' });
          const cb = el('input', { type: 'checkbox' }) as HTMLInputElement;
          cb.checked = fl.visible;
          cb.onchange = () => { fl.visible = cb.checked; };
          const del = el('button', { class: 'tpl-del', title: 'Remove level' }, '×');
          del.onclick = () => { s.fibLevels.splice(i, 1); draw(); };
          r.append(cb, f.num(() => fl.value, (v) => { fl.value = v; }, 'any', '80px'), f.color(() => fl.color, (v) => { fl.color = v; }), del);
          lv.appendChild(r);
        });
        const addB = el('button', { class: 'btn small' }, '+ Add level');
        addB.onclick = () => { s.fibLevels.push({ value: 0.5, color: '#787b86', visible: true }); draw(); };
        const reset = el('button', { class: 'btn small' }, 'Reset levels');
        reset.onclick = () => { s.fibLevels = clone(DEFAULT_FIB); draw(); };
        const acts = el('div', { class: 'pop-actions' });
        acts.append(addB, reset);
        lv.appendChild(acts);
      };
      draw();
      body.appendChild(lv);
    }

    if (tab === 'coords') {
      const pt = (label: string, i: number, withTime = true, withPrice = true) =>
        f.row(label, ...(withPrice ? [price(i)] : []), ...(withTime ? [timeIn(() => p[i].time, (v) => { p[i].time = v; })] : []));
      switch (t) {
        case 'trendline': pt('Point 1', 0); pt('Point 2', 1); break;
        case 'fib': pt('Level 1', 0); pt('Level 0', 1); break;
        case 'rect': pt('Corner 1', 0); pt('Corner 2', 1); break;
        case 'hline': pt('Price', 0, false); break;
        case 'hray': pt('Start', 0); break;
        case 'vline': pt('Time', 0, true, false); break;
        case 'text': pt('Position', 0); break;
      }
      body.appendChild(el('p', { class: 'muted' }, 'Times are in the chart time zone, written as YYYY-MM-DD HH:MM.'));
    }

    if (tab === 'inputs') buildPositionInputs(f, body, w, timeIn);

    if (tab === 'journal') {
      const j = (w.journal ??= {});
      const pos = t === 'long' || t === 'short';
      const text = (get: () => string, set: (v: string) => void, placeholder = '', width = '260px') => {
        const i = el('input', { type: 'text', class: 'inp', placeholder, spellcheck: 'false', style: `width:${width}` }) as HTMLInputElement;
        i.value = get();
        i.oninput = () => set(i.value.trim());
        return i;
      };
      f.section('Journal');
      const day = text(() => j.day ?? '', (v) => { j.day = v || undefined; day.classList.toggle('bad', !!v && !/^\d{4}-\d{2}-\d{2}$/.test(v)); },
        pos ? `auto: ${dayOf(p[0].time)}` : 'YYYY-MM-DD', '150px');
      f.row('Day', day);
      if (!pos) f.row('Role', f.select(ROLES.map(([v, label]) => [v, label]), () => j.role ?? '', (v) => { j.role = v as Role; }));
      if (pos) {
        f.row('Idea', text(() => j.idea ?? '', (v) => { j.idea = v; }, 'e.g. Idea 1'));
        f.row('Model', text(() => j.model ?? '', (v) => { j.model = v; }, 'e.g. Model 1, CISD, 1H CRT'));
        const note = el('textarea', { class: 'inp', rows: '3', placeholder: 'Trigger / notes' }) as HTMLTextAreaElement;
        note.value = j.note ?? '';
        note.oninput = () => { j.note = note.value.trim(); };
        f.row('Notes', note);
      }
      const help = el('p', { class: 'muted' });
      help.textContent = pos
        ? `Exported to ${ctx.journalDir()}${ctx.symbol()}_trades.csv with the result replayed on M1 data. The day's bias comes from a drawing with a "Bias" role on the same day. Times are UTC+3.`
        : `Exported to ${ctx.journalDir()}${ctx.symbol()}_levels.csv. The day is the trading day this marking belongs to (UTC+3); new drawings get the day you are looking at.`;
      body.appendChild(help);
    }
    if (tab === 'visibility') {
      const grid = el('div', { class: 'tfgrid big' });
      for (const tf of ALL_TFS) {
        const l = el('label', { class: 'chk' }, `<input type="checkbox" ${w.visible.includes(tf) ? 'checked' : ''}/> ${TF_LABEL[tf]}`);
        (l.firstChild as HTMLInputElement).onchange = (e) => {
          const on = (e.target as HTMLInputElement).checked;
          w.visible = ALL_TFS.filter((x) => (x === tf ? on : w.visible.includes(x)));
        };
        grid.appendChild(l);
      }
      body.appendChild(grid);
    }
  }

  /** Long/short inputs: target/stop by price or by points. */
  function buildPositionInputs(f: Form, body: HTMLElement, w: Drawing, timeIn: (get: () => number, set: (v: number) => void) => HTMLInputElement) {
    const p = w.points;
    const dg = mgr.digits;
    const ps = pointSize(dg);
    const dir = w.type === 'long' ? 1 : -1;
    const fix = (x: number) => Number(x.toFixed(dg));
    const pts = (level: number) => Math.round(Math.abs(level - p[0].price) / ps);
    let tPts = pts(p[1].price), sPts = pts(p[2].price);
    const inputs: Record<string, HTMLInputElement> = {};
    const out: Record<string, HTMLElement> = {};
    const refresh = (skip?: string) => {
      const vals: Record<string, number> = { entry: p[0].price, tPrice: p[1].price, tPts, sPrice: p[2].price, sPts };
      for (const [k, i] of Object.entries(inputs)) if (k !== skip && k in vals) i.value = String(vals[k]);
      out.rr.textContent = sPts ? (tPts / sPts).toFixed(2) : '–';
    };
    const num = (key: string, get: () => number, set: (v: number) => void, stepv: string, width = '110px') => {
      const i = f.num(get, (v) => { set(v); refresh(key); }, stepv, width);
      inputs[key] = i;
      return i;
    };
    const span = (key: string) => { out[key] = el('span', { class: 'money' }); return out[key]; };

    f.section('Levels');
    f.row('Entry', num('entry', () => p[0].price, (v) => {
      p[0].price = v;
      p[1].price = fix(v + dir * tPts * ps);
      p[2].price = fix(v - dir * sPts * ps);
    }, step(dg)), timeIn(() => p[0].time, (v) => { p[0].time = v; }));
    f.row('Target', num('tPrice', () => p[1].price, (v) => { p[1].price = v; tPts = pts(v); }, step(dg)),
      num('tPts', () => tPts, (v) => { tPts = Math.max(0, Math.round(v)); p[1].price = fix(p[0].price + dir * tPts * ps); }, '1', '90px'), f.muted('points'));
    f.row('Stop', num('sPrice', () => p[2].price, (v) => { p[2].price = v; sPts = pts(v); }, step(dg)),
      num('sPts', () => sPts, (v) => { sPts = Math.max(0, Math.round(v)); p[2].price = fix(p[0].price - dir * sPts * ps); }, '1', '90px'), f.muted('points'));
    f.row('Risk : reward', span('rr'));
    f.row('End', timeIn(() => p[1].time, (v) => { p[1].time = v; p[2].time = v; }));
    refresh();
    body.appendChild(el('p', { class: 'muted' }, `1 point = ${fmtNum(ps, dg)} (the smallest price step). Gold: 1000 points = 10.00.`));
  }

  // ---- chart settings (candles, canvas, time zone) ---------------------------------------------------
  function openChartSettings(start: 'symbol' | 'canvas' | 'tz' = 'symbol') {
    const s = ctx.settings();
    const original = clone(s.chart);
    let w: ChartSettings = clone(s.chart);
    let tab: 'symbol' | 'canvas' | 'tz' = start;
    let committed = false;
    const sym = ctx.symbol();
    let session: SessionMode = s.sessions?.[sym] ?? defaultSession(sym);
    const sh = dialogShell('Chart settings', () => { if (!committed) ctx.applyChart(original); });
    const live = () => ctx.applyChart(w);
    const render = () => {
      sh.tabs.hidden = false;
      sh.tabs.innerHTML = '';
      for (const [id, name] of [['symbol', 'Symbol'], ['canvas', 'Canvas'], ['tz', 'Time zone']] as const) {
        const b = el('button', { class: `dlg-tab${tab === id ? ' active' : ''}` }, name);
        b.onclick = () => { tab = id; render(); };
        sh.tabs.appendChild(b);
      }
      sh.body.innerHTML = '';
      const f = formOn(sh.body);
      const pair = (upGet: () => string, upSet: (v: string) => void, dnGet: () => string, dnSet: (v: string) => void) =>
        [f.color(upGet, (v) => { upSet(v); live(); }, 'Bullish'), f.color(dnGet, (v) => { dnSet(v); live(); }, 'Bearish')];
      if (tab === 'symbol') {
        f.section('Candles (bullish / bearish)');
        f.row('', f.check('Body', () => w.showBody, (v) => { w.showBody = v; live(); }), ...pair(() => w.upBody, (v) => { w.upBody = v; }, () => w.downBody, (v) => { w.downBody = v; }));
        f.row('', f.check('Borders', () => w.showBorders, (v) => { w.showBorders = v; live(); }), ...pair(() => w.upBorder, (v) => { w.upBorder = v; }, () => w.downBorder, (v) => { w.downBorder = v; }));
        f.row('', f.check('Wick', () => w.showWick, (v) => { w.showWick = v; live(); }), ...pair(() => w.upWick, (v) => { w.upWick = v; }, () => w.downWick, (v) => { w.downWick = v; }));
      } else if (tab === 'canvas') {
        f.section('Chart basic styles');
        f.row('Background', f.color(() => w.background, (v) => { w.background = v; live(); }));
        f.row('Grid lines', f.check('Vertical', () => w.vertGrid, (v) => { w.vertGrid = v; live(); }), f.color(() => w.vertGridColor, (v) => { w.vertGridColor = v; live(); }));
        f.row('', f.check('Horizontal', () => w.horzGrid, (v) => { w.horzGrid = v; live(); }), f.color(() => w.horzGridColor, (v) => { w.horzGridColor = v; live(); }));
      } else {
        f.section('Time zone');
        f.row('Show chart in', f.select(DISPLAY_ZONES, () => w.timezone, (v) => { w.timezone = v; live(); }));
        f.row('Data time zone', f.select(DATA_ZONES, () => w.dataTz, (v) => { w.dataTz = v; live(); }));
        sh.body.appendChild(el('p', { class: 'muted' }, 'The CSV times are your broker\'s server time. Set "Data time zone" to your broker\'s server zone, then choose the zone you want the chart shown in. Saved drawings keep broker times, so changing the zone never moves them.'));
        f.section(`4H candles for ${sym}`);
        f.row('Start at', f.select([
          ['ny18', '18:00 New York (gold session)'],
          ['server', 'Server midnight (same as MT5)'],
        ], () => session, (v) => { session = v as SessionMode; }));
        sh.body.appendChild(el('p', { class: 'muted' }, 'Gold trades from 18:00 to 17:00 New York time. "18:00 New York" cuts 4H candles at 18:00, 22:00, 02:00… New York, so they stay the same all year (they move by an hour in a zone without summer time). MT5\'s own H4 is cut at server midnight instead. Needs the right data time zone.'));
      }
    };
    render();
    const tpl = templateDropdown(sh.dlg,
      () => s.chartTemplates.map((t) => ({
        name: t.name,
        apply: () => { w = { ...DEFAULT_CHART, ...clone(t.chart) }; live(); render(); },
        remove: () => { s.chartTemplates = s.chartTemplates.filter((x) => x.id !== t.id); ctx.saveSettings(); },
      })),
      (name) => {
        const existing = s.chartTemplates.find((t) => t.name === name);
        const t = { id: existing?.id ?? newId(), name, chart: clone(w) };
        s.chartTemplates = existing ? s.chartTemplates.map((x) => (x.id === t.id ? t : x)) : [...s.chartTemplates, t];
        ctx.saveSettings();
      },
      () => { w = { ...clone(DEFAULT_CHART), timezone: w.timezone, dataTz: w.dataTz }; live(); render(); },
      'Apply defaults (colors and canvas)');
    const cancel = el('button', { class: 'btn' }, 'Cancel');
    const ok = el('button', { class: 'btn accent' }, 'OK');
    cancel.onclick = sh.close;
    ok.onclick = () => {
      committed = true;
      s.chart = w;
      s.sessions = { ...(s.sessions ?? {}), [sym]: session };
      ctx.saveSettings();
      sh.close();
      ctx.applyChart(w);
    };
    sh.foot.append(tpl, el('div', { class: 'spacer' }), cancel, ok);
  }

  function confirmDeleteAll() {
    const n = mgr.drawings.length;
    if (!n) return;
    modal.innerHTML = '';
    const dlg = el('div', { class: 'dialog small' });
    dlg.appendChild(el('div', { class: 'dlg-title' }, 'Remove all drawings?'));
    dlg.appendChild(el('div', { class: 'dlg-body' }, `<p>This removes all ${n} drawings on this symbol, on every timeframe. You can undo it with Ctrl+Z.</p>`));
    const foot = el('div', { class: 'dlg-foot' });
    const cancel = el('button', { class: 'btn' }, 'Cancel');
    const ok = el('button', { class: 'btn danger' }, `Remove ${n}`);
    cancel.onclick = () => { modal.hidden = true; };
    ok.onclick = () => { mgr.removeAll(); modal.hidden = true; };
    foot.append(cancel, ok);
    dlg.appendChild(foot);
    modal.appendChild(dlg);
    modal.hidden = false;
    modal.onmousedown = (e) => { if (e.target === modal) modal.hidden = true; };
  }

  // ---- inline text editor ---------------------------------------------------------------------------
  let editing: { d: Drawing; isNew: boolean } | null = null;
  function openEditor(d: Drawing, isNew: boolean) {
    const c = ctx.conv();
    let x: number | null = null, y: number | null = null;
    if (d.type === 'rect') {
      const x0 = c.x(d.points[0].time), x1 = c.x(d.points[1].time), y0 = c.y(d.points[0].price), y1 = c.y(d.points[1].price);
      if (x0 != null && x1 != null && y0 != null && y1 != null) { x = (x0 + x1) / 2 - 80; y = (y0 + y1) / 2 - 14; }
    } else if (d.type === 'hline' || d.type === 'hray') {
      y = c.y(d.points[0].price);
      x = c.w - 240;
      if (y != null) y -= 34;
    } else {
      x = c.x(d.points[0].time);
      y = c.y(d.points[0].price);
    }
    editing = { d, isNew };
    mgr.editingText = true;
    editor.hidden = false;
    editor.value = d.text;
    editor.style.left = `${Math.max(0, x ?? 40)}px`;
    editor.style.top = `${Math.max(0, y ?? 40)}px`;
    editor.style.fontSize = `${d.style.fontSize}px`;
    editor.style.color = d.type === 'text' ? d.style.textColor : '#d1d4dc';
    editor.focus();
    editor.select();
  }
  function closeEditor(commit: boolean) {
    if (!editing) return;
    const { isNew } = editing;
    // Look the drawing up again: an outside change may have replaced the objects meanwhile.
    const d = mgr.drawings.find((x) => x.id === editing!.d.id) ?? editing.d;
    editing = null;
    mgr.editingText = false;
    editor.hidden = true;
    const v = editor.value.replace(/\s+$/, '');
    if (commit && v !== d.text) {
      if (isNew) { d.text = v; mgr.changed(); } else { mgr.beginEdit(); d.text = v; mgr.changed(); }
    }
    if (d.type === 'text' && !d.text.trim()) mgr.remove(d.id);
    renderProp();
  }
  editor.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeEditor(true); }
    if (e.key === 'Escape') { e.preventDefault(); closeEditor(false); }
  });
  editor.addEventListener('blur', () => closeEditor(true));

  // ---- wiring ---------------------------------------------------------------------------------------
  mgr.onToolChange = () => { renderTools(); renderFav(); };
  mgr.onSelect = () => { closePop(); renderProp(); };
  mgr.onTextEdit = openEditor;
  window.addEventListener('resize', placeFav);

  return {
    refresh() { renderTools(); renderFav(); renderProp(); },
    openChartSettings,
  };
}
