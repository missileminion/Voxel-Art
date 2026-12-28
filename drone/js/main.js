// Ties the workshop, compiler, simulator, 3D view and flight recorder together.
import { CATALOG, SLOTS, DEFAULT_BUILD, assemble, estimate } from './parts.js';
import { WEATHER_PRESETS, airDensity } from './world.js';
import { JOBS, F } from './sim.js';
import { View } from './view.js';
import { Recorder } from './recorder.js';
import { Editor, readOnly, parseLog } from './editor.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(`dead-reckoning:${k}`)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`dead-reckoning:${k}`, JSON.stringify(v)); } catch { /* private mode: nothing is saved */ } },
};
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const cpp = async (name) => { const r = await fetch(new URL(`../cpp/${name}`, import.meta.url)); if (!r.ok) throw new Error(`Missing file ${name}`); return r.text(); };

// ---- State
const build = { ...DEFAULT_BUILD, ...store.get('build') };
for (const [slot] of SLOTS) if (!CATALOG[slot].some((p) => p.id === build[slot])) build[slot] = DEFAULT_BUILD[slot];
let weather = { ...WEATHER_PRESETS.breeze, ...store.get('weather') };
let job = JOBS[store.get('job')] ? store.get('job') : 'gusts';
let craft, est;
let flight = null;        // { worker, craft, job, pending, done, outcome, ... } the flight in the recorder
let mode = 'workshop';    // or 'flight', when the view shows the recorder's playhead
let head = 0, playing = false, speed = 1, busy = false;

const view = new View($('view'));
const recorder = new Recorder($('recorder'), { onScrub: (t) => { if (flight) { showFlight(); playing = false; head = Math.max(0, Math.min(recorder.end, t)); $('card').hidden = true; } }, load: () => store.get('lanes'), save: (v) => store.set('lanes', v) });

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
for (const [id, j] of Object.entries(JOBS)) $('job').append(el('option', { value: id, textContent: j.name }));
$('job').value = job;
$('job').onchange = () => { job = $('job').value; store.set('job', job); toWorkshop(); refreshJob(); };
const currentWeather = () => (JOBS[job].weather ? WEATHER_PRESETS[JOBS[job].weather] : weather);
function refreshJob() { view.setJob(JOBS[job]); $('brief').replaceChildren(el('b', { textContent: JOBS[job].name }), JOBS[job].brief); weatherPane(); refreshBuild(); }

const SLIDERS = [['wind', 'Wind speed at 10 m', 0, 20, 0.5, (v) => `${v} m/s`], ['from', 'Wind from', 0, 355, 5, (v) => `${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(v / 45) % 8]} (${v}°)`],
  ['gust', 'Gust strength', 0, 5, 0.1, (v) => `±${(+v).toFixed(1)} m/s`], ['temp', 'Air temperature', -30, 45, 1, (v) => `${v} °C`], ['elevation', 'Site elevation', 0, 5000, 100, (v) => `${v} m`]];
function weatherPane() {
  const locked = !!JOBS[job].weather, w = currentWeather(), pane = $('weather'); pane.replaceChildren();
  const density = el('p', { className: 'note' }), show = () => { density.textContent = `Air density ${airDensity(w).toFixed(3)} kg/m³. Thinner air means faster propellers and more power to hover. Cold also weakens the battery.`; };
  pane.append(el('p', { className: 'note', textContent: locked ? 'This job sets its own weather. Switch to Free flight to change it.' : 'You can change the wind during a flight.' }));
  if (!locked) pane.append(el('div', { className: 'presets' }, ...Object.values(WEATHER_PRESETS).map((p) => el('button', { textContent: p.name, onclick: () => { weather = { ...p }; changed(); weatherPane(); } }))));
  const changed = () => { store.set('weather', weather); if (flight?.job === job) flight.worker?.postMessage({ type: 'weather', weather }); refreshBuild(); };
  for (const [k, name, min, max, step, fmt] of SLIDERS) {
    const out = el('output', { textContent: fmt(w[k]) }), input = el('input', { type: 'range', min, max, step, value: w[k], disabled: locked });
    input.oninput = () => { weather[k] = +input.value; out.textContent = fmt(input.value); show(); changed(); };
    pane.append(el('label', { className: 'slider' }, name, out, input));
  }
  show(); pane.append(density);
}

// ---- Workshop
for (const [slot, name] of SLOTS) {
  const set = el('fieldset', { id: `slot-${slot}` }, el('legend', { textContent: name })), box = el('div', { className: 'options' });
  for (const p of CATALOG[slot]) {
    const input = el('input', { type: 'radio', name: slot, value: p.id, checked: build[slot] === p.id });
    input.onchange = () => { build[slot] = p.id; toWorkshop(); refreshBuild([slot]); };
    box.append(el('label', { className: 'opt' }, input, el('span', { textContent: p.name }), el('small', { textContent: `${p.note} · ${Math.round(p.mass * 1000)} g` })));
  }
  set.append(box); $('slots').append(set);
}
$('bx').value = build.batteryX * 1000;
$('bx').oninput = () => { build.batteryX = $('bx').value / 1000; toWorkshop(); refreshBuild(); };

function refreshBuild(changed = []) {
  craft = assemble(build); est = estimate(craft, airDensity(currentWeather())); store.set('build', build);
  if (mode === 'workshop') { view.setCraft(craft, changed); }
  const mm = Math.round(est.comX * 1000), stat = (k, v) => [el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))];
  $('stats').replaceChildren(...stat('Weight', `${est.mass.toFixed(2)} kg`), ...stat('Hover throttle', est.canFly ? `${Math.round(est.hover * 100)}%` : '–'), ...stat('Lift / weight', `${est.twr.toFixed(1)}×`),
    ...stat('Hover power', est.canFly ? `${Math.round(est.power)} W` : '–'), ...stat('Hover time', est.canFly ? `${Math.round(est.minutes)} min` : '–'), ...stat('Balance', Math.abs(mm) < 2 ? 'centred' : `${Math.abs(mm)} mm ${mm > 0 ? 'nose' : 'tail'}-heavy`));
  $('warn').textContent = craft.problems[0] ?? (!est.canFly ? 'This build cannot lift itself in this air.' : est.twr < 1.6 ? 'Very little spare lift: it will struggle to climb and steer in wind.' : '');
  $('bxOut').textContent = build.batteryX ? `${Math.abs(Math.round(build.batteryX * 1000))} mm ${build.batteryX > 0 ? 'forward' : 'back'}` : 'centred';
  refreshLaunch();
}

// Click a part in the 3D view to find it in the list
let down = null;
view.renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
view.renderer.domElement.addEventListener('pointerup', (e) => {
  if (mode !== 'workshop' || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
  const slot = view.pick(e); if (!slot) return;
  tab('build'); const s = $(`slot-${slot}`); s.scrollIntoView({ block: 'center', behavior: view.still ? 'auto' : 'smooth' }); s.classList.add('flash'); setTimeout(() => s.classList.remove('flash'), 900);
});

// ---- Code
const [header, starter] = await Promise.all([cpp('drone.h'), cpp('hover.cpp')]);
const editor = new Editor($('editor'), { code: store.get('code') ?? starter, onChange: (c) => store.set('code', c), onRun: launch });
readOnly($('header'), header);
function file(which) { const h = which === 'header'; $('editor').hidden = h; $('header').hidden = !h; $('fSketch').setAttribute('aria-pressed', !h); $('fHeader').setAttribute('aria-pressed', h); }
$('fSketch').onclick = () => file('sketch'); $('fHeader').onclick = () => file('header');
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
  const problems = parseLog(r.log); editor.mark(problems);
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

async function launch() {
  if (busy || inAir() || compilerState !== 'ready' || craft.problems.length) return;
  busy = true; refreshLaunch(); $('console').replaceChildren(); $('card').hidden = true;
  const wasm = await compile(editor.code);
  busy = false;
  if (!wasm) { tab('code'); file('sketch'); refreshLaunch(); return; }
  flight?.worker?.terminate();
  recorder.clear(); recorder.setPlotNames([]); head = 0; playing = true;
  const worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
  const f = flight = { worker, craft, job, weather: { ...currentWeather() }, done: false, outcome: null, ended: false, shown: 0, simT: 0, pending: true };
  worker.onmessage = ({ data }) => receive(f, data);
  worker.onerror = (e) => abort(f, `The simulator stopped: ${e.message || 'unknown error'}`);
  worker.postMessage({ type: 'start', wasm, craft, weather: f.weather, job, hover: est.hover, seed: (Math.random() * 1e9) | 0 });
  watch(f, 8000); // the first reply also covers loading the worker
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
  mode = 'flight'; view.setCraft(flight.craft); view.setJob(JOBS[flight.job]); $('hud').hidden = $('arrows').hidden = false; $('brief').hidden = true;
  $('play').disabled = false; $('csv').disabled = false;
}
function toWorkshop() {
  if (inAir()) stop();
  $('card').hidden = true;
  if (mode === 'workshop') return;
  mode = 'workshop'; playing = false; $('hud').hidden = $('arrows').hidden = true; $('brief').hidden = false; view.setCraft(craft); view.setJob(JOBS[job]); view.frameCraft();
}

function finish() {
  const f = flight; playing = false; f.ended = true;
  recorder.all = true; recorder.dirty = true; $('zoom').setAttribute('aria-pressed', true);
  const s = recorder.at(recorder.end), o = f.outcome ?? { result: 'ended', text: 'Flight over' }, c = $('card');
  c.className = o.result; c.hidden = false;
  const used = s ? ` You used ${Math.max(0, (1 - s[F.soc]) * 100).toFixed(0)}% of the battery in ${recorder.end.toFixed(0)} s.` : '';
  c.replaceChildren(el('h2', { textContent: o.result === 'success' ? 'Job done' : o.result === 'failed' ? 'Flight failed' : 'Flight over' }),
    el('p', { textContent: `${o.text}.${used}`.replace('?.', '?') }),
    el('div', {}, el('button', { textContent: 'Replay', onclick: () => { c.hidden = true; head = 0; playing = true; } }), el('button', { textContent: 'Edit code', onclick: () => { c.hidden = true; tab('code'); } }), el('button', { textContent: 'Back to workshop', onclick: () => { toWorkshop(); tab('build'); } })));
}

// ---- Transport
$('play').onclick = () => { if (!flight) return; showFlight(); if (!playing && flight.done && head >= recorder.end - 0.02) head = 0; playing = !playing; $('card').hidden = true; };
for (const s of [0.25, 1, 2, 8, 30]) $('speeds').append(el('button', { textContent: `${s === 0.25 ? '¼' : s}×`, onclick: () => { speed = s; speeds(); } }));
const speeds = () => [0.25, 1, 2, 8, 30].forEach((s, i) => $('speeds').children[i].setAttribute('aria-pressed', s === speed)); speeds();
$('zoom').onclick = () => { recorder.all = !recorder.all; $('zoom').setAttribute('aria-pressed', recorder.all); recorder.dirty = true; if (!recorder.all) { recorder.t1 = Math.max(20, head + 10); recorder.t0 = recorder.t1 - 20; } };
$('csv').onclick = () => { const a = el('a', { href: URL.createObjectURL(new Blob([recorder.csv()], { type: 'text/csv' })), download: 'flight.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$('arrows').onclick = () => { view.showArrows = !view.showArrows; $('arrows').setAttribute('aria-pressed', view.showArrows); };
addEventListener('keydown', (e) => { if (e.key === ' ' && !e.target.closest('input, select, button, .cm-editor') && flight) { e.preventDefault(); $('play').click(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && !flight?.done) playing = false; });

function hud(s) {
  const j = JOBS[flight.job], rows = [['Height', `${s[F.z].toFixed(1)} m`], ['Speed', `${Math.hypot(s[F.vx], s[F.vy], s[F.vz]).toFixed(1)} m/s`], ['Wind', `${s[F.wind].toFixed(1)} m/s`], ['Battery', `${Math.max(0, s[F.soc] * 100).toFixed(0)}%`]];
  if (j.radius) rows.splice(1, 0, ['To target', `${s[F.dist].toFixed(1)} m`]);
  const h = $('hud');
  if (h.childElementCount !== (j.radius ? 2 : 1)) { h.replaceChildren(el('dl')); if (j.radius) h.append(el('label', { id: 'hold' }, el('span'), el('progress', { max: j.hold }))); }
  const dl = h.firstChild; if (dl.childElementCount !== rows.length * 2) dl.replaceChildren(...rows.flatMap(([k]) => [el('dt', { textContent: k }), el('dd')]));
  rows.forEach(([, v], i) => { dl.children[i * 2 + 1].textContent = v; });
  if (j.radius) { h.lastChild.firstChild.textContent = `In the ring: ${s[F.hold].toFixed(1)} of ${j.hold} s`; h.lastChild.lastChild.value = s[F.hold]; }
}

const windVector = () => { const w = currentWeather(), a = w.from * Math.PI / 180; return [-Math.sin(a) * w.wind, -Math.cos(a) * w.wind, 0]; };
view.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
refreshJob(); view.frameCraft();

let before = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - before) / 1000); before = now;
  if (flight) {
    if (playing) {
      head = Math.min(head + dt * speed, recorder.end);
      if (!flight.done && !flight.pending && recorder.end - head < 0.25 * speed) { flight.pending = true; watch(flight, 4000); flight.worker.postMessage({ type: 'advance', until: head + 0.4 * speed }); }
      if (flight.done && head >= recorder.end) { if (!flight.ended) finish(); else playing = false; }
    }
    while (flight.shown < recorder.events.length && recorder.events[flight.shown].t <= head + 0.05) { const e = recorder.events[flight.shown++]; say(e.kind, `${e.t.toFixed(1)}s  ${e.text}`); }
  }
  const s = mode === 'flight' ? recorder.at(head) : null;
  if (s) hud(s);
  $('play').textContent = playing ? 'Pause' : 'Play'; $('clock').textContent = `${head.toFixed(1)} s${inAir() && playing ? ' · live' : ''}`;
  view.render(s, dt * (mode === 'flight' ? (playing ? speed : 0) : 1), windVector(), s ? recorder.trail(head) : null);
  recorder.draw(head);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
