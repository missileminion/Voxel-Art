// Ties the workshop, compiler, simulator, 3D view and flight recorder together.
import { KINDS, count, part, partNote, ESP32 } from './catalog.js';
import { assemble, estimate, ownInertia } from './parts.js';
import { WEATHER_PRESETS, airDensity } from './world.js';
import { JOBS, F, suits } from './sim.js';
import { Builder, label } from './builder.js';
import { PROJECTS } from './projects.js';
import { cleanDesign, LIB } from './custom.js';
import { View } from './view.js';
import { Recorder, clock } from './recorder.js';
import { Editor, readOnly, parseLog } from './editor.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(`dead-reckoning:${k}`)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`dead-reckoning:${k}`, JSON.stringify(v)); } catch { /* private mode: nothing is saved */ } },
};
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const cpp = async (name) => { const r = await fetch(new URL(`../cpp/${name}`, import.meta.url)); if (!r.ok) throw new Error(`Missing file ${name}`); return r.text(); };

// ---- State
const DEFAULT_JOB = { quad: 'gusts', rocket: 'dual', balloon: 'float', custom: 'free' }, NAMES = { ...Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.name])), custom: 'Your own design' };
let kind = NAMES[store.get('kind')] ? store.get('kind') : 'quad', build, job;
function restore() { // each kind of craft keeps its own build, job and sketch
  const saved = store.get(`build:${kind}`) ?? {}, j = store.get(`job:${kind}`); job = JOBS[j] && suits(JOBS[j], kind) ? j : DEFAULT_JOB[kind];
  if (kind === 'custom') { if (!saved.items) { store.set('base', 'plane'); job = PROJECTS.plane.job; } build = cleanDesign(saved.items ? saved : PROJECTS.plane.design); return; }
  const k = KINDS[kind]; build = { ...k.start };
  for (const [slot] of k.slots) if (k.parts[slot].some((p) => p.id === saved[slot])) build[slot] = saved[slot];
  for (const [key, , min, max] of k.sliders) if (saved[key] >= min && saved[key] <= max) build[key] = saved[key];
}
restore();
let weather = { ...WEATHER_PRESETS.breeze, ...store.get('weather') };
let craft, est;
let flight = null;        // { worker, craft, job, pending, done, outcome, ... } the flight in the recorder
let mode = 'workshop';    // or 'flight', when the view shows the recorder's playhead
let head = 0, playing = false, speed = 1, busy = false;

const view = new View($('view'));
const recorder = new Recorder($('recorder'), { onScrub: (t) => { if (flight) { showFlight(); playing = false; head = Math.max(0, Math.min(recorder.end, t)); $('card').hidden = true; } }, load: (k) => store.get(`lanes:${k}`), save: (k, v) => store.set(`lanes:${k}`, v) });

// ---- Tabs
function tab(name) { document.body.dataset.tab = name; document.querySelectorAll('nav button').forEach((b) => b.setAttribute('aria-selected', b.dataset.t === name)); }
document.querySelectorAll('nav button').forEach((b) => { b.onclick = () => tab(b.dataset.t); });
tab('build');

// ---- Console
function say(kind, text, where) {
  const p = el('p', { className: kind });
  if (where) p.append(el('button', { textContent: `line ${where.line}`, onclick: () => { file('sketch'); editor.goTo(where.line, where.col); } }), `: ${text}`); else p.textContent = text;
  $('console').append(p); $('console').scrollTop = 1e9;
}

// ---- Jobs and weather
for (const [id, name] of Object.entries(NAMES)) $('kind').append(el('option', { value: id, textContent: name }));
$('kind').value = kind;
$('kind').onchange = async () => {
  toWorkshop(); kind = $('kind').value; store.set('kind', kind); restore();
  flight = null; $('console').replaceChildren(); $('play').disabled = $('csv').disabled = true; head = 0; setSpeeds();
  slots(); craft = assemble(kind, build); recorder.setKind(kind, craft); jobs(); examples(); await loadCode(); if (kind === 'custom') projectBar(); refreshJob(); view.frameCraft();
};
function jobs() { $('job').replaceChildren(...Object.entries(JOBS).filter(([, j]) => suits(j, kind)).map(([id, j]) => el('option', { value: id, textContent: j.name }))); $('job').value = job; }
$('job').onchange = () => { job = $('job').value; store.set(`job:${kind}`, job); toWorkshop(); refreshJob(); };
const currentWeather = () => (JOBS[job].weather ? WEATHER_PRESETS[JOBS[job].weather] : weather);
function refreshJob() { view.setJob(JOBS[job]); $('brief').replaceChildren(el('b', { textContent: JOBS[job].name }), JOBS[job].brief); weatherPane(); refreshBuild(); }

const SLIDERS = [['wind', 'Wind speed at 10 m', 0, 20, 0.5, (v) => `${v} m/s`], ['from', 'Wind from', 0, 355, 5, (v) => `${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(v / 45) % 8]} (${v}°)`],
  ['gust', 'Gust strength', 0, 5, 0.1, (v) => `±${(+v).toFixed(1)} m/s`], ['temp', 'Air temperature', -30, 45, 1, (v) => `${v} °C`], ['elevation', 'Site elevation', 0, 5000, 100, (v) => `${v} m`]];
const MORE = [['sun', 'Sunlight', 0, 1000, 50, (v) => `${v} W/m²`], ['current', 'Sea current, same way as the wind', 0, 1.5, 0.1, (v) => `${(+v).toFixed(1)} m/s`]];
function weatherPane() {
  const locked = !!JOBS[job].weather, w = { sun: 800, current: 0, ...currentWeather() }, pane = $('weather'); pane.replaceChildren();
  const density = el('p', { className: 'note' }), show = () => { density.textContent = `Air density ${airDensity(w).toFixed(3)} kg/m³. ${{ quad: 'Thinner air means faster propellers and more power to hover.', rocket: 'Thinner air means less drag, so rockets climb higher but land faster.', balloon: 'Wind grows with height, with a jet stream near 11 km.', custom: 'Thinner air gives wings and propellers less to push on.' }[kind]} Cold weakens the battery.`; };
  pane.append(el('p', { className: 'note', textContent: locked ? 'This job sets its own weather. Switch to Free flight to change it.' : 'You can change the wind during a flight.' }));
  if (!locked) pane.append(el('div', { className: 'presets' }, ...Object.values(WEATHER_PRESETS).map((p) => el('button', { textContent: p.name, onclick: () => { weather = { ...p }; changed(); weatherPane(); } }))));
  const changed = () => { store.set('weather', weather); if (flight?.job === job) flight.worker?.postMessage({ type: 'weather', weather }); refreshBuild(); };
  for (const [k, name, min, max, step, fmt] of kind === 'custom' ? [...SLIDERS, ...MORE] : SLIDERS) {
    const out = el('output', { textContent: fmt(w[k]) }), input = el('input', { type: 'range', min, max, step, value: w[k], disabled: locked });
    input.oninput = () => { weather[k] = w[k] = +input.value; out.textContent = fmt(input.value); show(); changed(); };
    pane.append(el('label', { className: 'slider' }, name, out, input));
  }
  show(); pane.append(density);
}

// ---- Workshop
// Each slot folds away to one line. Long lists get filters.
const builder = new Builder($('slots'), {
  onChange: (slots) => { build = builder.design; toWorkshop(); refreshBuild(slots); },
  onSelect: (slot) => { toWorkshop(); view.select(slot); },
});

/** Start from a complete example, or from nothing. */
async function openProject({ design, code, job: j, base }) {
  toWorkshop(); if (flight) { flight = null; $('play').disabled = $('csv').disabled = true; head = 0; }
  build = cleanDesign(design); job = JOBS[j] && suits(JOBS[j], kind) ? j : 'free'; store.set('job:custom', job); if (base) store.set('base', base);
  builder.load(build); build = builder.design; builder.draw(); jobs(); refreshJob(); recorder.setKind(kind, craft); editor.reset(code ?? await starter()); store.set('code:custom', editor.code); $('console').replaceChildren(); view.frameCraft(); projectBar();
}
/** Saved projects: a design, its code and its job, kept in this browser or in a file. */
let armed = null;
function projectBar() {
  const saved = store.get('projects') ?? {}, name = store.get('project') ?? '', pick = el('select', { ariaLabel: 'Open a project' }), title = el('input', { type: 'text', value: name, placeholder: 'Project name', ariaLabel: 'Project name', maxLength: 60 }), msg = el('small', { role: 'status' });
  const group = (label, list) => { const g = el('optgroup', { label }); g.append(...list.map(([value, textContent]) => el('option', { value, textContent }))); return g; };
  pick.append(el('option', { value: '', textContent: 'Open…' }), el('option', { value: 'new', textContent: 'New, empty design' }), group('Complete examples', Object.entries(PROJECTS).map(([k, p]) => [`x:${k}`, `${p.name}: ${JOBS[p.job].name}`])));
  if (Object.keys(saved).length) pick.append(group('Your projects', Object.keys(saved).sort().map((k) => [`s:${k}`, k])));
  const now = () => ({ format: 'dead-reckoning-1', name: title.value.trim(), design: builder.design, code: editor.code, job });
  const keep = () => { if (store.get('project') && saved[name]) return; const u = saved['Before opening another'] = now(); store.set('projects', { ...saved, 'Before opening another': u }); }; // never lose unsaved work
  pick.onchange = () => {
    const v = pick.value; keep();
    if (v === 'new') { store.set('project', ''); openProject({ design: {}, job: 'free', base: 'blank' }); }
    else if (v.startsWith('x:')) { const k = v.slice(2); store.set('project', ''); openProject({ ...PROJECTS[k], base: k }); }
    else { const k = v.slice(2); store.set('project', k); openProject(saved[k]); }
  };
  const save = el('button', { textContent: 'Save', onclick: () => { const n = title.value.trim(); if (!n) { title.focus(); msg.textContent = 'Give it a name first'; return; } store.set('projects', { ...store.get('projects'), [n]: now() }); store.set('project', n); const ok = store.get('projects')?.[n]; projectBar(); $('projects').querySelector('small').textContent = ok ? `Saved "${n}" in this browser` : 'This browser refused to save. Use Export instead.'; } });
  const out = el('button', { textContent: 'Export', onclick: () => { const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(now(), null, 1)], { type: 'application/json' })), download: `${(title.value.trim() || 'craft').replace(/[^\w -]+/g, '')}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); } });
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true }); file.onchange = async () => { try { const p = JSON.parse(await file.files[0].text()); if (!Array.isArray(p.design?.items)) throw 0; keep(); store.set('project', typeof p.name === 'string' ? p.name.slice(0, 60) : ''); await openProject({ design: p.design, code: typeof p.code === 'string' ? p.code : undefined, job: p.job }); } catch { msg.textContent = 'That file is not a Dead Reckoning project'; } };
  const del = saved[name] && el('button', { textContent: armed === name ? 'Really delete?' : 'Delete', onclick: () => { if (armed !== name) { armed = name; projectBar(); return; } armed = null; const all = store.get('projects'); delete all[name]; store.set('projects', all); store.set('project', ''); projectBar(); } });
  $('projects').replaceChildren(pick, title, save, out, el('button', { textContent: 'Import', onclick: () => file.click() }), ...(del ? [del] : []), file, msg);
}

function slots() {
  $('projects').hidden = kind !== 'custom';
  if (kind === 'custom') { $('sliders').replaceChildren(); builder.load(build); build = builder.design; builder.draw(); projectBar(); return; }
  const k = KINDS[kind]; $('slots').replaceChildren(); $('sliders').replaceChildren();
  for (const [slot, name] of k.slots) {
    const chosen = el('span', { className: 'chosen' }), box = el('div', { className: 'options' });
    const d = el('details', { id: `slot-${slot}`, name: 'slots' }, el('summary', {}, el('b', { textContent: name }), chosen));
    const show = () => { const p = part(kind, slot, build[slot]); chosen.textContent = p.name; };
    const list = (parts) => box.replaceChildren(...parts.map((p) => {
      const input = el('input', { type: 'radio', name: slot, value: p.id, checked: build[slot] === p.id });
      input.onchange = () => { build[slot] = p.id; show(); toWorkshop(); refreshBuild([slot]); };
      return el('label', { className: 'opt' }, input, el('span', { textContent: slot === 'srm' ? `${p.name} · ${p.maker}` : p.name }), el('small', { textContent: `${partNote(p)}${p.est ? ' · typical' : ''}` }));
    }));
    if (slot === 'srm') d.append(motorFilters(k.parts.srm, list)); else list(k.parts[slot]);
    d.append(box); show(); $('slots').append(d);
  }
  $('slots').append(el('p', { className: 'fixed' }, el('b', { textContent: 'Flight computer' }), el('span', { textContent: `${ESP32.name} · ${ESP32.mass * 1000} g · ${ESP32.watts} W` })));
  for (const [key, name, min, max, step, fmt] of k.sliders) {
    const out = el('output', { textContent: fmt(build[key]) }), input = el('input', { type: 'range', min, max, step, value: build[key] });
    input.oninput = () => { build[key] = +input.value; out.textContent = fmt(+input.value); toWorkshop(); refreshBuild(); };
    $('sliders').append(el('label', { className: 'slider' }, name, out, input));
  }
}

let refit = () => {}, fitKey = '';
function motorFilters(all, list) {
  const pick = (label, opts) => { const x = el('select', { ariaLabel: label }); x.append(...opts.map(([v, t]) => el('option', { value: v, textContent: t }))); return x; };
  const cls = pick('Class', [['', 'All classes'], ['L1', 'Level 1 (H, I)'], ['L2', 'Level 2 (J, K, L)'], ...'HIJKL'].map((c) => (Array.isArray(c) ? c : [c, `${c} motors`])));
  const maker = pick('Maker', [['', 'All makers'], ...[...new Set(all.map((m) => m.maker))].sort().map((m) => [m, m])]);
  const fits = el('input', { type: 'checkbox', checked: true }), found = el('small', { role: 'status' });
  const run = () => {
    const bore = part(kind, 'body', build.body).bore - 0.002, room = build.length * 0.62;
    const hits = all.filter((m) => (!cls.value || (cls.value[1] ? `L${m.level}` === cls.value : m.cls === cls.value)) && (!maker.value || m.maker === maker.value) && (!fits.checked || (m.dia <= bore && m.len <= room))).sort((a, b) => a.impulse - b.impulse);
    found.textContent = `${hits.length} of ${all.length} motors, smallest first`; list(hits);
  };
  cls.onchange = maker.onchange = fits.onchange = run; refit = run; run();
  return el('div', { className: 'filters' }, cls, maker, el('label', {}, fits, ' Fits this body'), found);
}

/** What each part weighs, and how much it adds to the craft's resistance to turning. */
function massTable() {
  const names = kind === 'custom' ? Object.fromEntries(build.items.map((it, i) => [`i${i}`, `${label(it).split(' · ')[0]}`])) : Object.fromEntries(KINDS[kind].slots), rows = new Map();
  for (const p of craft.parts) {
    const name = p.slot === 'esp32' ? 'ESP32 and wiring' : names[p.slot] ?? p.slot, r = rows.get(name) ?? [0, 0, 0, 0], own = ownInertia(p), [x, y, z] = p.pos.map((v, i) => v - craft.com[i]);
    r[0] += p.mass; if (!p.tethered) [y * y + z * z, x * x + z * z, x * x + y * y].forEach((d, i) => { r[i + 1] += own[i] + p.mass * d; });
    rows.set(name, r);
  }
  const num = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)), row = (tag, cells) => el('tr', {}, ...cells.map((c, i) => el(i && tag === 'td' ? 'td' : 'th', { textContent: c })));
  const line = ([m, ...I]) => [num(m * 1000), ...I.map((i) => (i ? num(i * 1e4) : '–'))];
  $('mass').replaceChildren(el('thead', {}, row('th', ['Part', 'g', 'Ix', 'Iy', 'Iz'])), el('tbody', {}, ...[...rows].sort((a, b) => b[1][0] - a[1][0]).map(([n, r]) => row('td', [n, ...line(r)]))), el('tfoot', {}, row('td', ['Total', ...line([craft.mass, ...craft.I])])));
}

const shown = () => (kind === 'custom' ? { xray: true, selected: builder.slot } : {});
function refreshBuild(changed = []) {
  craft = assemble(kind, build); est = estimate(craft, currentWeather()); store.set(`build:${kind}`, build);
  if (mode === 'workshop') view.setCraft(craft, changed, shown());
  $('stats').replaceChildren(...est.stats.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
  $('warn').textContent = craft.problems[0] ?? est.warn ?? '';
  massTable(); refreshLaunch();
  if (kind === 'rocket' && fitKey !== build.body + build.length) { fitKey = build.body + build.length; refit(); }
}

// Click a part in the 3D view to find it in the list
let down = null;
let grab = null; // a part being dragged
$('view').addEventListener('pointerdown', (e) => {
  down = [e.clientX, e.clientY];
  if (kind !== 'custom' || mode !== 'workshop' || e.button || e.target !== view.renderer.domElement || !builder.slot || !e.isPrimary) return;
  const g = view.grab(e, builder.slot); if (!g) return;
  grab = { ...g, id: e.pointerId, start: { ...build.items[builder.sel] }, moved: false }; view.controls.enabled = false; builder.note = null; e.target.setPointerCapture(e.pointerId);
}, true);
$('view').addEventListener('pointermove', (e) => { if (!grab || e.pointerId !== grab.id || (!grab.moved && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5)) return; grab.moved = true; const d = grab.move(e); if (d) builder.drag(grab.start, d, grab.twin); });
for (const n of ['pointerup', 'pointercancel']) $('view').addEventListener(n, () => { if (!grab) return; const moved = grab.moved; grab.end(); grab = null; view.controls.enabled = true; builder.note = null; if (moved) { refreshBuild(); down = null; } }, true);
view.renderer.domElement.addEventListener('pointerup', (e) => {
  if (mode !== 'workshop' || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
  const slot = view.pick(e); if (kind === 'custom') { if (slot !== builder.slot) { if (slot) tab('build'); builder.selectSlot(slot); } return; }
  const s = $(`slot-${slot}`); if (!s) return;
  tab('build'); s.open = true; s.scrollIntoView({ block: 'center', behavior: view.still ? 'auto' : 'smooth' }); s.classList.add('flash'); setTimeout(() => s.classList.remove('flash'), 900);
});

// ---- Code
const EXAMPLES = {
  quad: [['hover', 'First hover'], ['blank', 'Blank'], ['hold', 'Position hold (spoiler)']],
  rocket: [['ballistic', 'First launch'], ['empty', 'Blank'], ['deploy', 'Dual deploy (spoiler)'], ['rollhold', 'Dual deploy with fin steering (spoiler)']],
  balloon: [['ride', 'First balloon'], ['empty', 'Blank'], ['float', 'Float and cut away (spoiler)']],
  custom: [['projects/blank', 'Blank'], ...Object.entries(PROJECTS).map(([k, p]) => [`projects/${k}`, `Code for: ${p.name}`])],
};
const starter = () => cpp(kind === 'custom' ? `projects/${PROJECTS[store.get('base')] ? store.get('base') : 'blank'}.cpp` : `${EXAMPLES[kind][0][0]}.cpp`), savedCode = () => [store.get(`code:${kind}`), kind === 'quad' && store.get('code')].find((c) => typeof c === 'string' && c.trim());
const [header, first] = await Promise.all([cpp('drone.h'), savedCode() ?? starter()]);
const editor = new Editor($('editor'), { code: first, onChange: (c) => store.set(`code:${kind}`, c), onRun: launch });
async function loadCode() { const k = kind, code = savedCode() ?? await starter(); if (k === kind) { editor.reset(code); file('sketch'); } }
function examples() { $('examples').replaceChildren(el('option', { value: '', textContent: 'Load an example…' }), ...EXAMPLES[kind].map(([value, textContent]) => el('option', { value, textContent }))); }
readOnly($('header'), header);
function file(which) { const h = which === 'header'; $('editor').hidden = h; $('header').hidden = !h; $('fSketch').setAttribute('aria-pressed', !h); $('fHeader').setAttribute('aria-pressed', h); $('copy').hidden = !h; $('examples').hidden = h; }
$('fSketch').onclick = () => file('sketch'); $('fHeader').onclick = () => file('header');
const parts = () => `\nThe craft weighs ${craft.mass.toFixed(2)} kg. ${est.stats.map((s) => s.join(' ')).join(', ')}. Its parts, with positions in cm (forward, left, up):\n${build.items.map((it) => `- ${label(it)} at (${[it.x, it.y, it.z].map((v) => Math.round(v * 100)).join(', ')})${it.t === 'surface' ? `, pointing outward at ${it.ang} degrees (0 left, 90 up)` : ''}${it.mir ? ', mirrored on the right' : ''}`).join('\n')}\n`;
$('copy').onclick = async () => {
  const brief = `Write a sketch for a simulated ${kind === 'custom' ? 'craft of my own design' : NAMES[kind].toLowerCase()}. Use only what this header provides, and mind its axis and sign conventions. Job: ${JOBS[job].brief}\n${kind === 'custom' ? parts() : ''}\n--- drone.h ---\n${header}\n--- working starter sketch ---\n${await starter()}`;
  try { await navigator.clipboard.writeText(brief); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Your browser blocked copying'; }
  setTimeout(() => { $('copy').textContent = 'Copy for an AI chat'; }, 1800);
};
$('examples').onchange = async () => {
  const pick = $('examples'), name = pick.value, title = pick.selectedOptions[0].textContent; pick.value = '';
  editor.code = await cpp(`${name}.cpp`); file('sketch'); editor.mark([]); say('info', `Loaded "${title}". Undo in the editor brings your code back.`);
};

const compiler = new Worker(new URL('./compile-worker.js', import.meta.url), { type: 'module' });
let compilerState = 'loading', buildId = 0; const waiting = new Map();
$('compiler').textContent = 'Loading the C++ compiler…';
const compilerFailed = (text) => { compilerState = 'failed'; $('compiler').textContent = 'The C++ compiler did not load'; say('error', `The compiler did not load: ${text}. Reload the page to try again.`); refreshLaunch(); for (const f of waiting.values()) f(null); waiting.clear(); };
compiler.onerror = (e) => compilerFailed(e.message || 'the worker could not start');
compiler.onmessage = ({ data: m }) => {
  if (m.type === 'progress' && compilerState === 'loading') $('compiler').textContent = m.value < 1 ? `Loading the C++ compiler, ${Math.round(m.value * 100)}%` : 'Starting the C++ compiler…';
  else if (m.type === 'ready') { compilerState = 'ready'; $('compiler').textContent = ''; refreshLaunch(); }
  else if (m.type === 'failed') compilerFailed(m.text);
  else if (m.type === 'built') { waiting.get(m.id)?.(m); waiting.delete(m.id); }
};
let last = null; // most recent successful compile
async function compile(code) {
  if (last?.code === code) return last.wasm;
  const id = ++buildId, r = await new Promise((ok) => { waiting.set(id, ok); compiler.postMessage({ id, code }); });
  if (!r) return null;
  if (editor.code !== code) return null; // edited or switched craft meanwhile
  const problems = parseLog(r.log, code.split('\n').length); editor.mark(problems);
  for (const p of problems) say(p.severity, p.text, p.line ? p : null);
  if (!r.ok) { if (!problems.some((p) => p.severity === 'error')) say('error', r.log.trim() || 'Compile failed'); return null; }
  last = { code, wasm: r.wasm }; return r.wasm;
}

// ---- Flying
const inAir = () => flight && !flight.done;
function refreshLaunch() {
  const b = $('launch');
  b.textContent = busy ? 'Compiling…' : inAir() ? 'Stop' : 'Launch';
  b.disabled = busy || (!inAir() && (compilerState !== 'ready' || craft.problems.length > 0));
}
$('launch').onclick = () => (inAir() ? stop() : launch());

/** A message over the 3D view about something that stopped a launch. */
function notice(title, text, action) {
  const c = $('card'); c.className = 'failed'; c.hidden = false;
  c.replaceChildren(el('h2', { textContent: title }), el('p', { textContent: text }), el('div', {}, ...(action ? [el('button', { textContent: action[0], onclick: () => { c.hidden = true; action[1](); } })] : []), el('button', { textContent: 'Close', onclick: () => { c.hidden = true; } })));
}

async function launch() {
  if (busy || inAir() || compilerState !== 'ready' || craft.problems.length) return;
  toWorkshop(); $('console').replaceChildren();
  if (!editor.code.trim()) { tab('code'); file('sketch'); notice('There is no code to fly', 'The editor is empty.', ['Load the starter code', async () => { editor.code = await starter(); }]); return; }
  busy = true; refreshLaunch();
  const from = kind, wasm = await compile(editor.code);
  busy = false; refreshLaunch();
  if (from !== kind) return; // switched craft while compiling: that code belongs to the other one
  if (!wasm) {
    tab('code'); file('sketch');
    const bad = [...$('console').querySelectorAll('.error')], link = bad[0]?.querySelector('button');
    if (bad.length) notice(bad.length === 1 ? 'Your code has an error' : `Your code has ${bad.length} errors`, bad[0].textContent, link && ['Go to the line', () => link.click()]);
    return;
  }
  flight?.worker?.terminate();
  $('hud').replaceChildren(); $('zoom').setAttribute('aria-pressed', false); recorder.clear(); recorder.dt = craft.sampleDt; recorder.setPlotNames([]); head = 0; playing = true; if (kind === 'custom') { recorder.setKind(kind, craft); recorder.dt = craft.sampleDt; }
  const worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
  const f = flight = { worker, craft, job, weather: { ...currentWeather() }, done: false, outcome: null, ended: false, shown: 0, simT: 0, pending: true };
  worker.onmessage = ({ data }) => receive(f, data);
  worker.onerror = (e) => abort(f, `The simulator stopped: ${e.message || 'unknown error'}`);
  worker.postMessage({ type: 'start', wasm, craft, weather: f.weather, job, hover: est.hover, seed: (Math.random() * 1e9) | 0 });
  watch(f, 20000); // the first reply also covers loading the worker
  mode = 'workshop'; showFlight(); view.frameFlight(); refreshLaunch();
}

function watch(f, ms) { clearTimeout(f.timer); f.timer = setTimeout(() => abort(f, 'Your code never came back. Is there an endless loop in setup() or loop()?'), ms); }
function abort(f, text) {
  if (f !== flight || f.done) return;
  clearTimeout(f.timer); f.worker.terminate(); f.worker = null; f.done = true; f.outcome = { result: 'failed', text };
  recorder.events.push({ t: recorder.end, kind: 'fail', text }); refreshLaunch();
}
function receive(f, m) {
  if (f !== flight || f.done) return;
  clearTimeout(f.timer); f.pending = false;
  if (m.type === 'broken') { abort(f, `Your sketch could not start: ${m.text}`); return; }
  if (m.data.length) recorder.add(m.data);
  recorder.events.push(...m.events); recorder.setPlotNames(m.plotNames); f.simT = m.t;
  if (m.done) { f.done = true; f.outcome = m.outcome; f.worker.terminate(); f.worker = null; refreshLaunch(); }
}
function stop() { const f = flight; clearTimeout(f.timer); f.worker?.terminate(); f.worker = null; f.done = true; f.outcome = { result: 'ended', text: 'You stopped the flight' }; head = Math.min(head, recorder.end); refreshLaunch(); finish(); }

function showFlight() {
  if (mode === 'flight') return;
  mode = 'flight'; view.setCraft(flight.craft); view.setJob(JOBS[flight.job]); $('hud').hidden = $('arrows').hidden = false; $('brief').hidden = true; view.railTilt = null;
  $('play').disabled = false; $('csv').disabled = false;
}
function toWorkshop() {
  if (inAir()) stop();
  $('card').hidden = true;
  if (mode === 'workshop') return;
  mode = 'workshop'; playing = false; $('hud').hidden = $('arrows').hidden = true; $('brief').hidden = false; view.setCraft(craft, [], shown()); view.setJob(JOBS[job]); view.frameCraft();
}

function finish() {
  if (!recorder.n) { // it ended before anything was recorded
    const o = flight.outcome; flight.ended = true; toWorkshop(); $('play').disabled = $('csv').disabled = true;
    if (o?.result === 'failed') { say('error', o.text); notice('The flight could not start', o.text); }
    return;
  }
  const f = flight; playing = false; f.ended = true;
  recorder.all = true; recorder.dirty = true; $('zoom').setAttribute('aria-pressed', true);
  const s = recorder.at(recorder.end), o = f.outcome ?? { result: 'ended', text: 'Flight over' }, c = $('card');
  c.className = o.result; c.hidden = false;
  const used = s ? ` You used ${Math.max(0, (1 - s[F.soc]) * 100).toFixed(0)}% of the battery in ${recorder.end < 120 ? `${recorder.end.toFixed(0)} s` : clock(recorder.end)}.` : '';
  c.replaceChildren(el('h2', { textContent: o.result === 'success' ? 'Job done' : o.result === 'failed' ? 'Flight failed' : 'Flight over' }),
    el('p', { textContent: `${o.text}.${used}`.replace('?.', '?') }), ...(o.hint ? [el('p', { className: 'hint', textContent: o.hint })] : []),
    el('div', {}, el('button', { textContent: 'Replay', onclick: () => { c.hidden = true; head = 0; playing = true; } }), el('button', { textContent: 'Edit code', onclick: () => { c.hidden = true; tab('code'); } }), el('button', { textContent: 'Back to workshop', onclick: () => { toWorkshop(); tab('build'); } })));
}

// ---- Transport
$('play').onclick = () => { if (!flight) return; showFlight(); if (!playing && flight.done && head >= recorder.end - 0.02) head = 0; playing = !playing; $('card').hidden = true; };
const SPEEDS = { quad: [0.25, 1, 2, 8, 30], rocket: [0.1, 0.25, 1, 4, 15], balloon: [1, 10, 30, 100, 300], custom: [0.25, 1, 4, 15, 60] };
function setSpeeds() {
  if (!SPEEDS[kind].includes(speed)) speed = kind === 'balloon' ? 30 : 1;
  $('speeds').replaceChildren(...SPEEDS[kind].map((s) => { const b = el('button', { textContent: `${s === 0.25 ? '¼' : s}×`, onclick: () => { speed = s; setSpeeds(); $('speeds').children[SPEEDS[kind].indexOf(s)].focus(); } }); b.setAttribute('aria-pressed', s === speed); return b; }));
}
setSpeeds();
$('zoom').onclick = () => { recorder.all = !recorder.all; $('zoom').setAttribute('aria-pressed', recorder.all); recorder.dirty = true; if (!recorder.all) { recorder.t1 = Math.max(recorder.window, head + recorder.window / 2); recorder.t0 = recorder.t1 - recorder.window; } };
$('csv').onclick = () => { const a = el('a', { href: URL.createObjectURL(new Blob([recorder.csv()], { type: 'text/csv' })), download: 'flight.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$('arrows').onclick = () => { view.showArrows = !view.showArrows; $('arrows').setAttribute('aria-pressed', view.showArrows); };
addEventListener('keydown', (e) => {
  if (kind === 'custom' && mode === 'workshop' && !e.target.closest('input, select, .cm-editor')) {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); builder.remove(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) builder.step(builder.redo, builder.undo); else builder.step(builder.undo, builder.redo); return; }
  }
  if (e.key === ' ' && !e.target.closest('input, select, button, .cm-editor') && flight) { e.preventDefault(); $('play').click(); } });

const metres = (v) => (Math.abs(v) >= 10000 ? `${(v / 1000).toFixed(2)} km` : `${v.toFixed(Math.abs(v) < 100 ? 1 : 0)} m`);
let gates = 0, first0 = [0, 0];
function hud(s) {
  gates = recorder.events.reduce((n, e) => n + (e.kind === 'success' && e.t <= head + 0.05 && e.text.startsWith('Gate ')), 0); view.setGate(gates); const f0 = recorder.at(0); first0 = [f0[F.x], f0[F.y]];
  const j = JOBS[flight.job], goal = (j.radius || j.band) && !j.course, speedNow = Math.hypot(s[F.vx], s[F.vy], s[F.vz]), rows = [['Height', metres(s[F.z])]];
  if (j.radius) rows.push(['To target', metres(s[F.dist])]);
  if (kind === 'rocket') rows.push(['Speed', s[F.mach] > 0.8 ? `Mach ${s[F.mach].toFixed(2)}` : `${speedNow.toFixed(0)} m/s`], ['Load', `${s[F.accel].toFixed(1)} g`], ['From pad', metres(Math.hypot(s[F.x], s[F.y]))]);
  else if (kind === 'balloon') rows.push(['Climb', `${s[F.vz].toFixed(1)} m/s`], ['Balloon', s[F.balloon] ? `${s[F.balloon].toFixed(1)} m wide` : 'gone'], ['Outside', `${(s[F.rho] / 1.225 * 100).toFixed(0)}% air`], ['From pad', metres(Math.hypot(s[F.x], s[F.y]))]);
  else if (kind === 'custom') {
    const has = recorder.has; rows.push(['Speed', `${speedNow.toFixed(speedNow < 100 ? 1 : 0)} m/s`]); if (has.has('surface')) rows.push(['Airspeed', `${s[F.airspeed].toFixed(1)} m/s`]);
    if (has.has('water')) rows.push(['Depth', metres(Math.max(0, s[F.depth]))]); if (has.has('envelope')) rows.push(['Balloon', s[F.balloon] ? `${s[F.balloon].toFixed(1)} m wide` : 'gone']); if (has.has('solar')) rows.push(['Solar', `${s[F.solar].toFixed(0)} W`]);
    if (j.course) rows.push(['Gate', `${gates} of ${j.course.length}`]); else if (!j.radius) rows.push(['From start', metres(Math.hypot(s[F.x] - first0[0], s[F.y] - first0[1]))]);
  } else rows.push(['Speed', `${speedNow.toFixed(1)} m/s`]);
  rows.push(['Wind', `${s[F.wind].toFixed(1)} m/s`], ['Battery', `${Math.max(0, s[F.soc] * 100).toFixed(0)}%`]);
  const h = $('hud');
  if (h.childElementCount !== (goal ? 2 : 1)) { h.replaceChildren(el('dl')); if (goal) h.append(el('label', { id: 'hold' }, el('span'), el('progress', { max: j.hold }))); }
  const dl = h.firstChild; if (dl.childElementCount !== rows.length * 2) dl.replaceChildren(...rows.flatMap(() => [el('dt'), el('dd')]));
  rows.forEach(([k, v], i) => { dl.children[i * 2].textContent = k; dl.children[i * 2 + 1].textContent = v; });
  if (goal) { const t = Math.min(s[F.hold], j.hold); h.lastChild.firstChild.textContent = `In the ${j.radius ? 'ring' : 'band'}: ${t.toFixed(j.radius ? 1 : 0)} of ${j.hold} s`; h.lastChild.lastChild.max = j.hold; h.lastChild.lastChild.value = t; }
}

const windVector = () => { const w = currentWeather(), a = w.from * Math.PI / 180; return [-Math.sin(a) * w.wind, -Math.cos(a) * w.wind, 0]; };
view.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
$('count').textContent = `${count} parts`;
slots(); craft = assemble(kind, build); recorder.setKind(kind, craft); jobs(); examples(); refreshJob(); view.frameCraft();

let before = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - before) / 1000); before = now;
  if (flight) {
    if (playing) {
      head = Math.min(head + dt * speed, recorder.end);
      if (!flight.done && !flight.pending && recorder.end - head < 0.25 * speed) { flight.pending = true; watch(flight, 4000); flight.worker.postMessage({ type: 'advance', until: head + 0.4 * speed }); }
      if (flight.done && head >= recorder.end) { if (!flight.ended) finish(); else playing = false; }
    }
    while (flight.shown < recorder.events.length && recorder.events[flight.shown].t <= head + 0.05) { const e = recorder.events[flight.shown++]; say(e.kind, `${e.t < 600 ? `${e.t.toFixed(1)}s` : clock(e.t)}  ${e.text}`); }
  }
  const s = mode === 'flight' ? recorder.at(head) : null;
  if (s) hud(s);
  $('play').textContent = playing ? 'Pause' : 'Play'; $('clock').textContent = `${head < 600 ? `${head.toFixed(1)} s` : clock(head)}${inAir() && playing ? ' · live' : ''}`;
  view.render(s, dt * (mode === 'flight' ? (playing ? speed : 0) : 1), windVector(), s ? recorder.trail(head, kind === 'balloon' ? 900 : 25) : null, s && (kind === 'rocket' || kind === 'custom') ? recorder.smoke(head) : []);
  recorder.draw(head);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
