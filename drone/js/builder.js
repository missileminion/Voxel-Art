// The free-form builder panel: add any part, put it anywhere, tune it, undo it, save it as a project.
import { LIB, LAUNCH, CHANNELS, cleanDesign, itemName } from './custom.js';
import { partNote, LISTS } from './catalog.js';

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
const GROUPS = [...new Set(Object.values(LIB).map((l) => l.group))];
const button = (text, onclick, props = {}) => el('button', { textContent: text, onclick, ...props });

/** One line saying what an item is and which output it listens to. */
export function label(it) {
  const parts = [it.t === 'surface' ? (it.along === 'up' ? 'Rocket fin' : Math.abs(Math.sin(it.ang * Math.PI / 180)) > 0.8 ? 'Upright fin' : 'Wing or tail') : itemName(it)];
  if (it.t === 'motor' || it.t === 'thruster') parts.push(it.dir, `output ${it.ch}${it.mir ? ` and ${it.ch2}` : ''}`);
  if (it.t === 'surface') { parts.push(`${Math.round(it.span * 100)} × ${Math.round(it.chord * 100)} cm`); if (it.servo !== 'none') parts.push(`servo ${it.ch}${it.mir && it.ch2 !== it.ch ? ` and ${it.ch2}` : ''}`); }
  if (it.t === 'chute') parts.push(`pyro ${it.ch}`);
  if (it.t === 'srm') parts.push(it.ign < 0 ? 'lights at 2 s' : `pyro ${it.ign}`);
  return parts.join(' · ');
}

export class Builder {
  /** onChange(changedSlots) after every edit; onSelect(slot) when the selection moves. */
  constructor(box, { onChange, onSelect }) { Object.assign(this, { box, onChange, onSelect, sel: -1, undo: [], redo: [], adding: false }); this.load({}); }

  load(design) { this.design = cleanDesign(design); this.sel = -1; this.undo = []; this.redo = []; this.adding = this.design.items.length < 2; this.note = null; }

  /** Change the design. Edits with the same tag in a row (dragging a slider) undo together. */
  edit(fn, tag = null) {
    if (!tag || tag !== this.note) { this.undo.push(JSON.stringify(this.design)); if (this.undo.length > 100) this.undo.shift(); }
    this.note = tag; this.redo = []; fn(this.design); this.changed(tag ? [] : [`i${this.sel}`]); if (!tag) this.draw();
  }
  changed(slots = []) { this.onChange(slots); this.list?.querySelectorAll('.item').forEach((b, i) => { if (this.design.items[i]) b.lastChild.textContent = label(this.design.items[i]); }); if (this.undoB) { this.undoB.disabled = !this.undo.length; this.redoB.disabled = !this.redo.length; } }
  step(from, to) { if (!from.length) return; to.push(JSON.stringify(this.design)); this.design = JSON.parse(from.pop()); this.note = null; this.sel = Math.min(this.sel, this.design.items.length - 1); this.changed(); this.draw(); this.onSelect(this.slot); }
  get slot() { return this.sel < 0 ? null : this.design.items[this.sel].t === 'esp32' ? 'esp32' : `i${this.sel}`; }

  select(i, scroll) {
    this.sel = i; this.adding = false; this.note = null; this.draw(); this.onSelect(this.slot);
    if (scroll) this.box.querySelector('.item[aria-expanded=true]')?.scrollIntoView({ block: 'nearest' });
  }
  selectSlot(slot) { this.select(slot === 'esp32' ? this.design.items.findIndex((i) => i.t === 'esp32') : slot ? +slot.slice(1) : -1, true); }

  /** Dragged in the 3D view, in metres from where the drag began. */
  drag(start, d, twin) { this.edit(({ items }) => { const it = items[this.sel]; ['x', 'y', 'z'].forEach((k, i) => { const lim = k === 'z' ? [-1, 4] : [-3, 3]; it[k] = Math.min(lim[1], Math.max(lim[0], Math.round((start[k] + d[i] * (twin && i === 1 ? -1 : 1)) * 100) / 100)); }); }, 'drag'); this.box.querySelectorAll('[data-pos]').forEach((i) => { i.value = +(this.design.items[this.sel][i.dataset.pos] * 100).toFixed(1); }); }

  add(t) {
    const L = LIB[t], near = this.design.items[this.sel] ?? this.design.items[0], it = { t, x: near.x, y: L.single ? 0 : near.y, z: near.z, ...L.start };
    const used = new Set(this.design.items.filter((i) => ['motor', 'thruster'].includes(i.t)).flatMap((i) => (i.mir ? [i.ch, i.ch2] : [i.ch])));
    if (t === 'motor' || t === 'thruster') it.ch = [...Array(CHANNELS).keys()].find((c) => !used.has(c)) ?? 0;
    this.sel = this.design.items.length; this.adding = false; this.edit((d) => { d.items.push(it); }); this.onSelect(this.slot);
    this.box.querySelector('.item[aria-expanded=true]')?.scrollIntoView({ block: 'nearest' });
  }
  remove() { if (this.sel < 0 || LIB[this.design.items[this.sel].t].fixed) return; const i = this.sel; this.sel = -1; this.edit((d) => { d.items.splice(i, 1); }); this.onSelect(null); }
  copy() { const it = structuredClone(this.design.items[this.sel]); it.z += 0.05; this.sel = this.design.items.length; this.edit((d) => { d.items.push(it); }); this.onSelect(this.slot); }

  draw() {
    const top = this.box.closest('.pane')?.scrollTop, d = this.design;
    this.undoB = button('Undo', () => this.step(this.undo, this.redo), { disabled: !this.undo.length }); this.redoB = button('Redo', () => this.step(this.redo, this.undo), { disabled: !this.redo.length });
    this.list = el('div', { className: 'items' });
    d.items.forEach((it, i) => {
      const open = i === this.sel, b = button('', () => this.select(open ? -1 : i), { className: 'item' }); b.setAttribute('aria-expanded', open); b.append(el('span', { textContent: label(it) })); this.list.append(b);
      if (open) this.list.append(this.controls(it));
    });
    this.box.replaceChildren(
      el('div', { className: 'row' }, el('label', { className: 'field' }, 'Starts', this.menu('launch', Object.entries(LAUNCH), d.launch, (v) => this.edit((x) => { x.launch = v; })))),
      d.launch === 'throw' ? this.slider(d, ['speed', 'Throwing speed', 4, 20, 1, (v) => `${v} m/s`]) : d.launch === 'rail' ? this.slider(d, ['tilt', 'Rail tilt into the wind', 0, 15, 1, (v) => `${v}°`]) : '',
      el('div', { className: 'row' }, button(this.adding ? 'Close parts list' : 'Add a part', () => { this.adding = !this.adding; this.draw(); if (this.adding) this.box.querySelector('input[type=search]').focus(); }, { className: 'add' }), this.undoB, this.redoB),
      this.adding ? this.shelf() : '', this.list,
      el('p', { className: 'note', textContent: 'Tap a part to select it, then drag it in the 3D view. x is forward, y is left, z is up.' }));
    if (top != null) this.box.closest('.pane').scrollTop = top;
  }

  shelf() {
    const find = el('input', { type: 'search', placeholder: 'Search parts, such as "servo" or "J350"', ariaLabel: 'Search parts' }), out = el('div', { className: 'shelf' });
    const fill = () => {
      const q = find.value.trim().toLowerCase(); out.replaceChildren();
      for (const g of GROUPS) {
        const hits = Object.entries(LIB).filter(([, L]) => L.group === g && !L.fixed && (!q || `${L.name} ${L.note ?? ''} ${g} ${L.fields?.map((f) => f[1]).join(' ') ?? ''}`.toLowerCase().includes(q)));
        if (hits.length) out.append(el('h3', { textContent: g }), el('div', {}, ...hits.map(([t, L]) => button(L.name, () => this.add(t), { title: L.note ?? '', disabled: !!L.single && this.design.items.some((i) => i.t === t) }))));
      }
      if (q.length > 1) { // exact parts out of the database
        const exact = Object.entries(LIB).flatMap(([t, L]) => (L.list && !(L.single && this.design.items.some((i) => i.t === t)) ? LISTS[L.list].filter((p) => `${p.name} ${p.maker ?? ''}`.toLowerCase().includes(q)).map((p) => [t, p]) : []));
        if (exact.length) out.append(el('h3', { textContent: `From the database${exact.length > 40 ? `: first 40 of ${exact.length}` : ''}` }), el('div', {}, ...exact.slice(0, 40).map(([t, p]) => button(`${p.name}${p.maker ? ` · ${p.maker}` : ''}`, () => { this.add(t); this.edit((d) => { d.items[this.sel].id = p.id; }, 'pick'); this.draw(); }))));
      }
      if (!out.childElementCount) out.append(el('p', { className: 'note', textContent: 'No part matches that.' }));
    };
    find.oninput = fill; fill(); return el('div', { className: 'shelfbox' }, find, out);
  }

  menu(name, options, value, onPick) { const s = el('select', { ariaLabel: name }); s.append(...options.map(([v, t]) => el('option', { value: v, textContent: t }))); s.value = value; s.onchange = () => onPick(options.find(([v]) => String(v) === s.value)[0]); return s; }
  slider(target, [key, name, min, max, step, fmt]) {
    const out = el('output', { textContent: fmt(target[key]) }), input = el('input', { type: 'range', min, max, step, value: target[key] });
    input.oninput = () => { out.textContent = fmt(+input.value); this.edit((d) => { (target === d || !d.items.includes(target) ? d : target)[key] = +input.value; }, `${this.sel}${key}`); };
    return el('label', { className: 'slider' }, name, out, input);
  }

  controls(it) {
    const L = LIB[it.t], box = el('div', { className: 'edit' }), field = (name, node) => box.append(el('label', { className: 'field' }, name, node));
    if (L.note) box.append(el('p', { className: 'note', textContent: L.note }));
    if (L.list) {
      const all = LISTS[L.list], say = (p) => [p.id, `${p.name}${p.maker ? ` · ${p.maker}` : ''} (${partNote(p)}${p.est ? ', typical' : ''})`], holder = el('span');
      const show = (q = '') => { const hits = all.filter((p) => p.id === it.id || `${p.name} ${p.maker ?? ''}`.toLowerCase().includes(q)); holder.replaceChildren(this.menu('Which one', hits.map(say), it.id, (v) => this.edit(() => { it.id = v; }))); };
      if (all.length > 25) { const f = el('input', { type: 'search', placeholder: `Filter ${all.length}, such as "J" or "Cesaroni"`, ariaLabel: 'Filter' }); f.oninput = () => show(f.value.trim().toLowerCase()); field('Filter', f); }
      show(); field('Which one', holder);
    }
    for (const f of L.fields ?? []) {
      if (f[0] === 'ch' && it.t === 'surface' && it.servo === 'none') continue;
      if (Array.isArray(f[2])) field(f[1], this.menu(f[1], f[2], it[f[0]], (v) => this.edit(() => { it[f[0]] = v; }))); else box.append(this.slider(it, f));
    }
    box.append(el('div', { className: 'pos' }, ...['x', 'y', 'z'].map((k) => {
      const n = el('input', { type: 'number', step: 1, value: +(it[k] * 100).toFixed(1) }); n.dataset.pos = k;
      n.oninput = () => { const v = +n.value / 100, [lo, hi] = k === 'z' ? [-1, 4] : [-3, 3]; if (n.value !== '' && Number.isFinite(v)) this.edit(() => { it[k] = Math.min(hi, Math.max(lo, v)); }, `${this.sel}${k}`); };
      return el('label', {}, { x: 'Forward', y: 'Left', z: 'Up' }[k], n, 'cm');
    })));
    if (!L.fixed && !L.single) {
      const m = el('input', { type: 'checkbox', checked: !!it.mir }); m.onchange = () => this.edit(() => { if (m.checked) { it.mir = 1; if ('ch' in it) it.ch2 = it.t === 'motor' || it.t === 'thruster' ? (it.ch + 1) % CHANNELS : it.ch; if (!it.y && it.t !== 'surface') it.y = 0.15; } else { delete it.mir; delete it.ch2; } });
      box.append(el('label', { className: 'check' }, m, 'Mirror on the right side'));
      if (it.mir && 'ch' in it && (it.t !== 'surface' || it.servo !== 'none')) field('Output on the right side', this.menu('Right output', [...Array(CHANNELS).keys()].map((c) => [c, `${c}`]), it.ch2, (v) => this.edit(() => { it.ch2 = v; })));
      box.append(el('div', { className: 'row' }, button('Duplicate', () => this.copy()), button('Delete', () => this.remove())));
    }
    return box;
  }
}
