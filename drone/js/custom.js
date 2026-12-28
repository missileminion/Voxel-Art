// Free-form craft: a list of items placed anywhere, turned into the same flat part list the simulator flies.
// Item: { t: type, x, y, z (metres), ...fields }. `mir` adds a mirrored twin on the other side (y -> -y).
import { LISTS, ESP32 } from './catalog.js';
import { airState, SEA_LEVEL } from './world.js';
import { AVIONICS_W, propCoefficients, motorSteady, envelopeState, chargePressure, massProperties, R_GAS, M_AIR } from './parts.js';

const G = 9.80665, RPM = Math.PI / 30, SEAWATER = 1025;
export const CHANNELS = 8;
export const AXES = { up: [0, 0, 1], down: [0, 0, -1], forward: [1, 0, 0], back: [-1, 0, 0], left: [0, 1, 0], right: [0, -1, 0] };
const cm = (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)} cm`, deg = (v) => `${v}°`, g = (v) => (v < 1 ? `${Math.round(v * 1000)} g` : `${v.toFixed(2)} kg`);
const pick = (list) => (id) => list.find((p) => p.id === id) ?? list[0];
const outs = (n) => Array.from({ length: n }, (_, i) => [i, `${i}`]);
const len = (min, max, label = 'Length') => ['len', label, min, max, 0.01, cm];
const DIRS = (...d) => ['dir', 'Points', d.map((x) => [x, x])];

/** Every kind of item. fields: [key, label, min, max, step, format] is a slider, [key, label, [[value, text]...]] a menu. list: which database list `id` picks from. */
export const LIB = {
  esp32: { name: 'ESP32 and wiring', group: 'Electronics', fixed: true, start: {} },
  sensors: { name: 'Sensor set', group: 'Electronics', list: 'sensors', start: { id: 's1' } },
  battery: { name: 'Battery', group: 'Electronics', list: 'battery', start: { id: 'b3s2200' } },
  solar: { name: 'Solar cells', group: 'Electronics', note: '3.4 W per 12.5 cm cell in full sun', start: { n: 4, chord: 1 }, fields: [['n', 'Cells', 1, 40, 1, (v) => `${v}`], ['chord', 'Rows', 1, 4, 1, (v) => `${v}`]] },
  motor: { name: 'Motor and propeller', group: 'Propulsion', list: 'emotor', start: { id: 'm920', prop: 'apcsf_10x4.7', dir: 'up', spin: 1, ch: 0 },
    fields: [['prop', 'Propeller', LISTS.prop.map((p) => [p.id, `${p.name} ${p.maker ?? ''}`])], DIRS('up', 'down', 'forward', 'back'), ['spin', 'Spin', [[1, 'counter-clockwise'], [-1, 'clockwise']]], ['ch', 'Motor output', outs(CHANNELS)]] },
  thruster: { name: 'Underwater thruster', group: 'Propulsion', note: 'Blue Robotics T200, 350 W, runs both ways', start: { dir: 'forward', ch: 0 }, fields: [DIRS('forward', 'back', 'up', 'down', 'left', 'right'), ['ch', 'Motor output', outs(CHANNELS)]] },
  srm: { name: 'Solid rocket motor', group: 'Propulsion', list: 'srm', start: { id: 'AeroTech-H128W', dir: 'up', ign: -1 }, fields: [DIRS('up', 'forward'), ['ign', 'Lights', [[-1, 'by itself after 2 s'], ...outs(CHANNELS).map(([v]) => [v, `on pyro::fire(${v})`])]]] },
  surface: { name: 'Wing, tail or fin', group: 'Flying surfaces', start: { span: 0.5, chord: 0.18, ang: 0, along: 'forward', foil: 'curved', inc: 0, sweep: 0, servo: 'none', ch: 0 },
    fields: [['span', 'Span of this panel', 0.04, 2, 0.01, cm], ['chord', 'Chord', 0.03, 0.5, 0.01, cm], ['ang', 'Points outward at', -180, 180, 1, (v) => `${v}° (${{ 0: 'left', 90: 'up', 180: 'right', '-90': 'down', '-180': 'right' }[v] ?? 'angled'})`], ['along', 'Flies', [['forward', 'forward (plane)'], ['up', 'upward (rocket)']]],
      ['foil', 'Shape', [['curved', 'curved (lifts at 0°)'], ['flat', 'flat']]], ['inc', 'Built-in angle', -10, 10, 0.5, deg], ['sweep', 'Sweep', 0, 0.5, 0.01, cm], ['servo', 'Control flap servo', [['none', 'none'], ...LISTS.servos.map((s) => [s.id, s.name])]], ['ch', 'Servo output', outs(CHANNELS)]] },
  nose: { name: 'Nose cone', group: 'Structure', list: 'nose', start: { id: 'n_ogive4', d: 0.0799, dir: 'up' }, fields: [['d', 'Diameter', 0.03, 0.2, 0.0001, cm], DIRS('up', 'forward')] },
  tube: { name: 'Body tube or hull', group: 'Structure', list: 'body', start: { id: 't75', len: 0.8, dir: 'up', sealed: 0 }, fields: [len(0.1, 2.8), DIRS('up', 'forward'), ['sealed', 'Ends', [[0, 'open'], [1, 'sealed (floats)']]]] },
  beam: { name: 'Carbon tube', group: 'Structure', note: '12 mm, 60 g per metre', start: { len: 0.5, dir: 'forward' }, fields: [len(0.05, 2), DIRS('forward', 'left', 'up')] },
  box: { name: 'Foam box', group: 'Structure', list: 'box', start: { id: 'x1' } },
  foam: { name: 'Foam block', group: 'Structure', note: 'Floats. 35 g per litre', start: { len: 0.6, w: 0.1, h: 0.08 }, fields: [len(0.05, 1.5), ['w', 'Width', 0.02, 0.6, 0.01, cm], ['h', 'Height', 0.02, 0.4, 0.01, cm]] },
  leg: { name: 'Landing leg', group: 'Structure', start: { len: 0.12 }, fields: [len(0.03, 0.6)] },
  wheel: { name: 'Wheel', group: 'Structure', start: { d: 0.07 }, fields: [['d', 'Diameter', 0.03, 0.25, 0.01, cm]] },
  weight: { name: 'Ballast weight', group: 'Structure', start: { kg: 0.1 }, fields: [['kg', 'Weight', 0.01, 5, 0.01, g]] },
  chute: { name: 'Parachute and charge', group: 'Recovery', list: 'chutes', start: { id: 'c36d', grams: 0.8, ch: 0, auto: 0 }, fields: [['grams', 'Ejection charge', 0.1, 4, 0.1, (v) => `${(+v).toFixed(1)} g`], ['ch', 'Opens on', outs(CHANNELS).map(([v]) => [v, `pyro::fire(${v})`])], ['auto', 'Balloon cut loose', [[0, 'stays packed'], [1, 'opens by itself']]]] },
  envelope: { name: 'Balloon', group: 'Balloon', list: 'envelope', single: true, start: { id: 'l600', gas: 'he', fill: 0.5 }, fields: [['gas', 'Gas', [['he', 'Helium'], ['h2', 'Hydrogen']]], ['fill', 'Free lift at launch', 0.05, 1.5, 0.05, (v) => `${Math.round(v * 100)}% of total weight`]] },
  burnwire: { name: 'Nichrome burn wire', group: 'Balloon', list: 'burnwire', single: true, start: { id: 'w36_15' } },
  valve: { name: 'Solenoid valve', group: 'Balloon', list: 'valve', single: true, start: { id: 'v10' } },
  pump: { name: 'Air pump', group: 'Balloon', list: 'pump', single: true, start: { id: 'blow' } },
  tank: { name: 'Water ballast tank', group: 'Water', note: 'Built-in pump, 3 L/min both ways', single: true, start: { litres: 1, full: 0.5 }, fields: [['litres', 'Size', 0.1, 10, 0.1, (v) => `${(+v).toFixed(1)} L`], ['full', 'Full at launch', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`]] },
};
export const LAUNCH = { pad: 'From the ground', rail: 'Up a 2.4 m rail', throw: 'Thrown by hand into the wind', release: 'Let go (balloons)', water: 'In the sea' };
export const itemName = (it) => { const L = LIB[it.t], p = L.list && pick(LISTS[L.list])(it.id); return p ? `${L.name}: ${p.name}` : L.name; };

/** Turn anything (a saved file, an old save) into a safe design: known items only, every number inside its range. */
export function cleanDesign(raw) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d), items = [];
  for (const it of Array.isArray(raw?.items) ? raw.items.slice(0, 120) : []) {
    const L = Object.hasOwn(LIB, it?.t) && LIB[it.t]; if (!L || ((L.single || L.fixed) && items.some((i) => i.t === it.t))) continue;
    const o = { t: it.t, x: num(it.x, -3, 3, 0), y: num(it.y, -3, 3, 0), z: num(it.z, -1, 4, 0) };
    if (L.list) o.id = LISTS[L.list].some((p) => p.id === it.id) ? it.id : L.start.id;
    for (const [k, , a, b] of L.fields ?? []) o[k] = Array.isArray(a) ? (a.find(([v]) => String(v) === String(it[k]))?.[0] ?? L.start[k]) : num(it[k], a, b, L.start[k]);
    if (it.mir && !L.single && !L.fixed) { o.mir = 1; if ('ch' in o) o.ch2 = num(it.ch2, 0, CHANNELS - 1, o.ch) | 0; }
    items.push(o);
  }
  if (!items.some((i) => i.t === 'esp32')) items.unshift({ t: 'esp32', x: 0, y: 0, z: 0 });
  return { items, launch: Object.hasOwn(LAUNCH, raw?.launch) ? raw.launch : 'pad', speed: num(raw?.speed, 0, 20, 10), tilt: num(raw?.tilt, 0, 15, 3) };
}

export const orient = (dir, [a, b, c]) => (dir === 'forward' || dir === 'back' ? [c, b, a] : dir === 'left' || dir === 'right' ? [a, c, b] : [a, b, c]);
const add3 = (p, d, k) => p.map((v, i) => v + d[i] * k);

/** One item -> its simulator parts. Position is the item's middle, except noses, surfaces and legs, which are placed by the end that attaches. */
function make(it, slot, add) {
  const P = [it.x, it.y, it.z], L = LIB[it.t], p = L.list && pick(LISTS[L.list])(it.id), axis = AXES[it.dir];
  const put = (type, mass, pos, size, shape, extra = {}) => add({ type, mass, pos, size, shape, slot, ...extra });
  const block = ([x, y, z], cd = 1.05) => [y * z * cd, x * z * cd, x * y * cd];
  if (it.t === 'esp32') { put('computer', ESP32.mass, add3(P, [0, 0, 1], 0.01), ESP32.size, 'box', { inner: true }); put('carrier', 0.04, P, [0.06, 0.05, 0.006], 'box', { inner: true, cda: [0.0004, 0.0004, 0.003] }); }
  if (it.t === 'sensors') put('sensors', p.mass, P, [0.04, 0.04, 0.015], 'rod', { inner: true, cda: [0.0006, 0.0006, 0.0015] });
  if (it.t === 'battery') put('battery', p.mass, P, p.size, 'box', { inner: true, cda: block(p.size), cells: p.cells, ah: p.ah, R: p.R });
  if (it.t === 'solar') { const rows = Math.min(it.chord, it.n), cols = Math.ceil(it.n / rows), s = [rows * 0.127, cols * 0.127, 0.002]; put('solar', it.n * 0.01, P, s, 'box', { watts: it.n * 3.42, n: it.n, cda: [0.0002, 0.0002, 0] }); }
  if (it.t === 'motor') {
    const prop = pick(LISTS.prop)(it.prop), ms = orient(it.dir, [p.radius * 2, p.radius * 2, p.height]);
    put('motor', p.mass, P, ms, 'rod', { axis: it.dir, cda: [0.0008, 0.0008, 0.0008] });
    put('rotor', prop.mass, add3(P, axis, (p.height / 2 + 0.008)), orient(it.dir, [prop.D * 0.7, prop.D * 0.7, 0.004]), 'rod', { index: it.ch, spin: it.spin, dir: axis, axis: it.dir, D: prop.D, ...propCoefficients(prop), Kt: 1 / (p.kv * RPM), R: p.R, I0: p.I0, Imax: p.Imax,
      J: prop.mass * prop.D ** 2 / 12 + p.mass * 0.5 * p.radius ** 2 * 0.8, heatCap: p.mass * 500 });
  }
  if (it.t === 'thruster') put('thruster', 0.344, P, orient(it.dir, [0.1, 0.1, 0.113]), 'rod', { axis: it.dir, dir: axis, index: it.ch, cda: [0.004, 0.004, 0.004], vol: 0.000188 });
  if (it.t === 'srm') put('srm', p.mass, P, orient(it.dir, [p.dia, p.dia, p.len]), 'rod', { inner: true, axis: it.dir, dir: axis, ign: it.ign, curve: p.curve, impulse: p.impulse, dry: p.mass - p.propellant, propellant: p.propellant, name: p.name, dia: p.dia, len: p.len });
  if (it.t === 'surface') {
    const a = it.ang * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), up = it.along === 'up', f = up ? [0, 0, 1] : [1, 0, 0], e = up ? [c, s, 0] : [0, c, s];
    let n = up ? [-s, c, 0] : [0, -s, c]; if (!up && n[2] < -1e-6) n = n.map((v) => -v); // a positive angle always lifts, on both sides
    const area = it.span * it.chord, AR = Math.max(0.5, 2 * it.span / it.chord), thick = Math.max(0.003, it.chord * 0.06), flat = it.foil === 'flat';
    const mid = add3(add3(P, e, it.span * 0.5), f, -it.sweep * 0.5), size = up ? [Math.abs(c) * it.span + thick, Math.abs(s) * it.span + thick, it.chord] : [it.chord, Math.abs(c) * it.span + thick, Math.abs(s) * it.span + thick];
    const servo = LISTS.servos.find((x) => x.id === it.servo);
    put('surface', 0.01 + area * (up ? 3 : 0.9), mid, size, 'box', { f, e, n, area, AR, chord: it.chord, span: it.span, sweep: it.sweep, thick, root: P, flat, inc: it.inc * Math.PI / 180, slope: 2 * Math.PI * AR / (AR + 2), index: servo ? it.ch : -1, cp: add3(mid, f, it.chord * 0.25), vol: up ? 0 : area * thick * 0.6, level: Math.abs(n[2]) > 0.5 });
    if (servo) put('servo', servo.mass, add3(P, e, Math.min(0.05, it.span / 2)), [0.023, 0.012, 0.025], 'box', { index: it.ch, torque: servo.torque, rate: servo.rate, watts: servo.watts });
  }
  if (it.t === 'nose') { const D = it.d, Ln = p.ratio * D; put('nose', 0.02 + Math.PI * D / 2 * Math.hypot(D / 2, Ln) * 2.6, add3(P, axis, Ln / 3), orient(it.dir, [D, D, Ln]), 'cone', { axis: it.dir, dir: axis, shapeName: p.shape, D, h: Ln, A: Math.PI * D * D / 4, cp: add3(P, axis, Ln * (1 - p.cp)) }); }
  if (it.t === 'tube') put('tube', p.kgm * it.len + (it.sealed ? 0.08 + 40 * p.od ** 2 * 0.4 : 0), P, orient(it.dir, [p.od, p.od, it.len]), 'tube', { axis: it.dir, dir: axis, D: p.od, h: it.len, vol: it.sealed ? Math.PI / 4 * p.od ** 2 * it.len : 0, sealed: !!it.sealed });
  if (it.t === 'beam') { const s = orient(it.dir, [0.012, 0.012, it.len]); put('beam', 0.06 * it.len + 0.005, P, s, 'rod', { axis: it.dir, cda: block(s, 0.9) }); }
  if (it.t === 'box') put('box', p.mass, P, p.size, 'box', { cda: block(p.size), vol: p.size[0] * p.size[1] * p.size[2] * 0.9, shell: true });
  if (it.t === 'foam') { const s = [it.len, it.w, it.h]; put('foam', it.len * it.w * it.h * 35, P, s, 'box', { cda: block(s).map((v, i) => (i ? v : v * 0.35)), vol: it.len * it.w * it.h }); }
  if (it.t === 'leg') put('leg', 0.004 + it.len * 0.06, add3(P, [0, 0, -1], it.len / 2), [0.01, 0.01, it.len], 'rod', { cda: [0.01 * it.len, 0.01 * it.len, 0] });
  if (it.t === 'wheel') put('wheel', it.d ** 2 * 5, P, [it.d, it.d * 0.3, it.d], 'box', { cda: [it.d ** 2 * 0.3, it.d ** 2, 0], rolls: true });
  if (it.t === 'weight') { const s = Math.cbrt(it.kg / 7800); put('ballast', it.kg, P, [s, s, s], 'box', { inner: true }); }
  if (it.t === 'chute') { const D = 0.05 + p.D * 0.02, vol = 0.0002 + p.D * 0.0004; put('chute', p.mass, P, [D, D, 0.06], 'rod', { inner: true, channel: it.ch, D: p.D, Cd: p.Cd, strength: p.strength, line: p.D * 1.3, attach: P, auto: !!it.auto }); put('charge', 0.004 + it.grams / 1000, add3(P, [0, 0, -1], 0.03), [0.015, 0.015, 0.02], 'rod', { inner: true, channel: it.ch, grams: it.grams, volume: vol }); }
  if (it.t === 'burnwire') put('burnwire', p.mass, P, [0.03, 0.01, 0.01], 'box', { inner: true, ohms: p.ohms, d: p.d, len: p.len });
  if (it.t === 'valve') put('valve', p.mass, P, [0.025, 0.025, 0.04], 'rod', { inner: true, orifice: p.orifice, watts: p.watts });
  if (it.t === 'pump') put('pump', p.mass, P, [0.06, 0.03, 0.04], 'box', { inner: true, flow: p.flow, head: p.head, watts: p.watts });
  if (it.t === 'tank') { const s = Math.cbrt(it.litres / 1000); put('tank', 0.25 + it.litres * (0.06 + it.full * 1.025), P, [s, s, s], 'box', { inner: true, shell: 0.25 + it.litres * 0.06, litres: it.litres, water: it.litres * it.full, vol: it.litres / 1000 }); }
}

/** Mirror an item across the craft's centre line. */
export function twin(it) {
  const o = { ...it, y: -it.y }; delete o.mir;
  if (it.t === 'surface') o.ang = it.along === 'up' ? -it.ang : ((180 - it.ang + 540) % 360) - 180;
  if (it.t === 'motor') o.spin = -it.spin;
  if (it.dir === 'left' || it.dir === 'right') o.dir = it.dir === 'left' ? 'right' : 'left';
  if (it.ch2 != null) o.ch = it.ch2;
  return o;
}

export function assembleCustom(design) {
  const parts = [], problems = [], { items } = design;
  items.forEach((it, i) => { for (const one of it.mir ? [it, twin(it)] : [it]) make(one, it.t === 'esp32' ? 'esp32' : `i${i}`, (p) => { if (one !== it) p.twin = true; parts.push(p); }); });
  const of = (t) => parts.filter((p) => p.type === t);

  // Parts inside a tube or box are out of the wind (and dry, if it is sealed).
  const shells = parts.filter((p) => p.type === 'tube' || p.shell === true), inside = (p, s) => p.pos.every((v, k) => Math.abs(v - s.pos[k]) <= s.size[k] / 2 + 0.005);
  for (const p of parts) { const s = p.inner && shells.find((q) => inside(p, q)); if (s) { p.cda = undefined; p.hidden = true; if (s.sealed) p.vol = 0; } } // a sealed hull already counts the space inside it
  for (const t of of('tube')) { // a nose on the front makes a tube slippery
    const nosed = of('nose').some((n) => n.axis === t.axis && Math.hypot(...n.pos.map((v, k) => v - n.dir[k] * n.h / 3 - t.pos[k] - t.dir[k] * t.h / 2)) < 0.06), A = Math.PI * t.D ** 2 / 4;
    const end = A * (nosed ? 0.17 : 0.85) + Math.PI * t.D * t.h * 0.004, side = t.D * t.h * 1.1; t.nosed = nosed;
    t.cda = t.axis === 'up' ? [side, side, end] : [end, side, side];
  }
  for (const n of of('nose')) n.cda = n.axis === 'up' ? [n.D * n.h * 0.5, n.D * n.h * 0.5, n.A * 0.05] : [n.A * 0.05, n.D * n.h * 0.5, n.D * n.h * 0.5];

  // Electrical
  const bats = of('battery'), cells = bats[0]?.cells ?? 1;
  if (!bats.length) problems.push('Add a battery: nothing runs without one.');
  if (bats.some((b) => b.cells !== cells)) problems.push('Batteries wired together must have the same number of cells (the S number).');
  const battery = { cells, ah: bats.reduce((s, b) => s + b.ah, 0) || 0.1, R: 1 / (bats.reduce((s, b) => s + 1 / b.R, 0) || 1) };
  const best = of('sensors').map((_, i) => pick(LISTS.sensors)(items.filter((x) => x.t === 'sensors')[i]?.id)).sort((a, b) => a.q - b.q)[0];
  if (!best) problems.push('Add a sensor set, or your code is flying blind.');

  // Two propellers may not share the same air
  const rot = of('rotor');
  rot.forEach((a, i) => rot.slice(i + 1).forEach((b) => { if (a.dir.every((v, k) => Math.abs(v) === Math.abs(b.dir[k]))) { const d = a.pos.map((v, k) => v - b.pos[k]), along = Math.abs(d.reduce((s, v, k) => s + v * a.dir[k], 0)), apart = Math.sqrt(Math.max(0, d.reduce((s, v) => s + v * v, 0) - along ** 2)); if (along < 0.02 && apart < (a.D + b.D) / 2 * 1.02) problems.push('Two propellers would hit each other. Move them apart.'); } }));
  for (const s of of('srm')) { const t = of('tube').find((q) => q.axis === s.axis && inside(s, q)); if (t && s.dia > t.D - 0.004) problems.push(`The ${s.name} is too wide for the tube it sits in.`); }

  // Balloon gas is measured out for the finished weight
  const envs = items.find((i) => i.t === 'envelope');
  if (envs) {
    const env = pick(LISTS.envelope)(envs.id), gas = pick(LISTS.gas)(envs.gas), payload = parts.reduce((s, p) => s + p.mass, 0) + env.mass, air = airState({ temp: 15, elevation: 0 }, 0), P = [envs.x, envs.y, envs.z];
    const rhoGas = air.p * gas.M / (R_GAS * air.T), V0 = payload * (1 + envs.fill) / (air.rho - rhoGas), vMax = Math.PI / 6 * (env.kind === 'latex' ? env.burst : env.D) ** 3;
    if (V0 > vMax * 0.98) problems.push(env.kind === 'latex' ? 'That much gas would burst this balloon on the ground. Use a bigger balloon or a lighter craft.' : 'This balloon is too small to lift that much. Use a bigger one, a lighter craft or less free lift.');
    parts.push({ type: 'envelope', mass: env.mass + V0 * rhoGas, pos: add3(P, [0, 0, 1], 4), size: [2, 2, 2], shape: 'sphere', slot: `i${items.indexOf(envs)}`, tethered: true, film: env.mass, gasMass: V0 * rhoGas, airMass: 0, M: gas.M, kind: env.kind, vMax, limit: env.limit ?? Infinity, attach: P, mass0V: V0 });
  } else if (design.launch === 'release') problems.push('"Let go" needs a balloon. Pick another launch, or add one.');

  // Where it can touch the ground: the outermost corners in every direction
  const corners = [];
  for (const p of parts) {
    if (p.hidden || p.tethered || p.type === 'charge') continue;
    if (p.type === 'surface') { const tip = add3(add3(p.root, p.e, p.span), p.f, -p.sweep); for (const k of [-0.5, 0.5]) corners.push({ pos: add3(p.root, p.f, k * p.chord) }, { pos: add3(tip, p.f, k * p.chord) }); continue; }
    const s = p.type === 'rotor' ? [0.02, 0.02, 0.01] : p.size;
    if (p.rolls) { corners.push({ pos: add3(p.pos, [0, 0, -1], s[2] / 2), rolls: true }); continue; }
    for (const i of [-0.5, 0.5]) for (const j of [-0.5, 0.5]) for (const k of [-0.5, 0.5]) corners.push({ pos: [p.pos[0] + i * s[0], p.pos[1] + j * s[1], p.pos[2] + k * s[2]] });
  }
  const contacts = new Set(corners.filter((c) => c.rolls));
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (i || j || k) { let top = null, v = -Infinity; for (const c of corners) { const d = c.pos[0] * i + c.pos[1] * j + c.pos[2] * k * 1.01; if (d > v + 1e-9) { v = d; top = c; } } if (top) contacts.add(top); }
  const list = [...contacts].map((c) => ({ pos: c.pos, ok: true, rolls: !!c.rolls }));
  const legs = of('leg').length + of('wheel').length, size = Math.max(0.15, ...list.map((c) => Math.hypot(...c.pos)));
  const vol = parts.reduce((s, p) => s + (p.vol ?? 0), 0), mass = parts.reduce((s, p) => s + p.mass, 0);
  if (design.launch === 'water' && vol * SEAWATER < mass) problems.push(`It would sink: it weighs ${mass.toFixed(1)} kg but only pushes aside ${(vol * SEAWATER).toFixed(1)} kg of water. Add foam or a sealed hull.`);

  // Largest level surface is the wing; level surfaces behind it sit in its downwash
  const level = of('surface').filter((s) => s.f[0] && s.level), wing = [...level].sort((a, b) => b.area - a.area)[0];
  for (const s of level) s.tail = s.cp[0] < wing.cp[0] - wing.chord;

  const craft = { parts, contacts: list, battery, sensors: best ?? { q: 2 }, problems, safeSpeed: legs >= 3 ? 4 : 3, floats: false, hasFloat: vol * SEAWATER > mass, viewSize: size, sampleDt: envs ? 0.1 : 0.02, physDt: 0.001,
    launch: { mode: design.launch, speed: design.speed }, wingArea: level.filter((s) => !s.tail).reduce((s, q) => s + q.area, 0) };
  craft.floats = !craft.hasFloat && ['rail', 'release'].includes(design.launch); // a recovery boat picks these up
  if (design.launch === 'rail') craft.rail = { length: 2.4, tilt: design.tilt * Math.PI / 180 };
  if (design.launch === 'release') craft.hold = 2; if (design.launch === 'throw') craft.hold = 1;
  return craft;
}

/** Combined throttle at which `rotors` give force T, or 1 if they cannot. */
function throttleFor(rotors, T, battery, rho) {
  const total = (d) => { let v = battery.cells * 3.8, r; for (let k = 0; k < 12; k++) { r = rotors.map((q) => motorSteady(q, v * d, rho)); const I = r.reduce((s, q) => s + Math.max(0, q.I), 0) * d; v += 0.5 * (battery.cells * 3.8 - I * battery.R - v); } return { T: r.reduce((s, q) => s + q.T, 0), W: r.reduce((s, q) => s + q.I, 0) * d * v }; };
  const full = total(1); if (full.T < T) return { d: 1, ...full, max: full.T };
  let lo = 0, hi = 1; for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2; if (total(m).T < T) lo = m; else hi = m; }
  return { d: hi, ...total(hi), max: full.T };
}

export function estimateCustom(craft, air, weather) {
  const of = (t) => craft.parts.filter((p) => p.type === t), W = craft.mass * G, stats = [['Weight', `${craft.mass.toFixed(2)} kg`]], wh = craft.battery.cells * 3.7 * craft.battery.ah, mm = (v) => `${Math.abs(Math.round(v * 1000))} mm`;
  let warn = '', hover = 0, out = { mass: craft.mass };
  const ups = of('rotor').filter((r) => r.dir[2] > 0), fwd = of('rotor').filter((r) => r.dir[0] > 0), env = of('envelope')[0];
  if (ups.length) {
    const t = throttleFor(ups, W, craft.battery, air.rho), power = t.W + AVIONICS_W; hover = t.d; out = { ...out, power, twr: t.max / W };
    stats.push(['Lift / weight', `${(t.max / W).toFixed(1)}×`], ['Hover throttle', t.d < 0.98 ? `${Math.round(t.d * 100)}%` : '–'], ['Hover time', t.d < 0.98 ? `${Math.round(0.8 * wh / power * 60)} min` : '–']);
    const tot = ups.reduce((s, r) => s + r.Ct0 * r.D ** 4, 0), cx = ups.reduce((s, r) => s + r.pos[0] * r.Ct0 * r.D ** 4, 0) / tot - craft.com[0], cy = ups.reduce((s, r) => s + r.pos[1] * r.Ct0 * r.D ** 4, 0) / tot - craft.com[1];
    if (!craft.wingArea && !env) { if (t.max / W < 1.15) warn = 'The upward propellers cannot lift this weight with anything to spare.'; else if (Math.hypot(cx, cy) > craft.viewSize * 0.12) warn = `The balance point is ${mm(Math.hypot(cx, cy))} away from the centre of lift. Move the battery towards the middle.`; }
  }
  if (fwd.length) { const t = throttleFor(fwd, 1e9, craft.battery, air.rho); stats.push(['Forward thrust', `${(t.max / G).toFixed(2)} kg`], ['Full throttle', `${Math.round(0.8 * wh / (t.W + AVIONICS_W) * 60)} min`]); if (!ups.length && craft.wingArea && t.max / W < 0.2) warn = 'Weak engine for its weight: it may not climb.'; if (!hover) hover = 0.5; }
  if (craft.wingArea && craft.launch.mode !== 'water' && (fwd.length || of('srm').some((s) => s.dir[0] > 0) || craft.launch.mode !== 'rail')) {
    const level = of('surface').filter((s) => s.f[0] && s.level), k = (s) => s.area * s.slope * (s.tail ? 0.6 : 1), np = level.reduce((s, q) => s + k(q) * q.cp[0], 0) / level.reduce((s, q) => s + k(q), 0), chord = level.find((s) => !s.tail).chord, margin = (craft.com[0] - np) / chord;
    const stall = Math.sqrt(2 * (craft.mass - (env?.mass ?? 0)) * G / (air.rho * craft.wingArea * 1.25)); out = { ...out, stall, margin, np }; craft.np = np;
    stats.push(['Stall speed', `${stall.toFixed(1)} m/s`], ['Pitch stability', `${Math.round(margin * 100)}%`]);
    if (!warn && margin < 0.02) warn = 'Tail-heavy: it will flip up and stall. Move the battery forward, or make the tail bigger or further back.'; else if (!warn && margin > 0.6) warn = 'Very nose-heavy: the elevator may not be able to hold the nose up. Move weight back.';
    if (!warn && craft.launch.mode === 'throw' && craft.launch.speed < stall * 0.95) warn = `Thrown at ${craft.launch.speed} m/s it is below its stall speed. Throw harder or use bigger wings.`;
  }
  const rockets = of('srm').filter((s) => s.dir[2] > 0);
  if (rockets.length && craft.launch.mode === 'rail') {
    const fins = of('surface').filter((s) => s.f[2]), noses = of('nose').filter((n) => n.dir[2] > 0); let F = 0, M = 0;
    for (const n of noses) { F += 2 * n.A; M += 2 * n.A * n.cp[2]; } for (const s of fins) { const w = s.area * s.slope * Math.abs(s.n[0]) ** 2; F += w; M += w * s.cp[2]; }
    const D = Math.max(0.03, ...noses.map((n) => n.D), ...of('tube').map((t) => t.D)), margin = F ? (craft.com[2] - M / F) / D : -9, peak = rockets.filter((r) => r.ign < 0).reduce((s, r) => s + Math.max(...r.curve.map((c) => c[1])), 0); out = { ...out, stability: margin };
    if (F) craft.cp = M / F;
    stats.push(['Stability', F ? `${margin.toFixed(1)} cal` : '–'], ['Thrust / weight', `${(peak / W).toFixed(1)}×`], ['Total impulse', `${Math.round(rockets.reduce((s, r) => s + r.impulse, 0))} N·s`]);
    if (peak && peak / W < 3) warn = 'Too little thrust: it will leave the rail too slowly to fly straight.'; else if (margin < 1) warn = 'Unstable: the centre of pressure must sit below the balance point. Use bigger or lower fins, or add nose weight.';
  }
  if (env) {
    const s0 = envelopeState(env, air); let top = 0, how = 'Floats at'; for (let h = 0; h < 45000; h += 50) { const a = airState(weather, h), s = envelopeState(env, a); if (s.V * a.rho < craft.mass) break; if (s.full >= 1 && (env.kind === 'latex' || s.over > env.limit)) { how = 'Bursts at'; break; } top = h; }
    stats.push([how, top > 9999 ? `${(top / 1000).toFixed(1)} km` : `${top} m`], ['Hangs below', `${(craft.mass - env.mass).toFixed(2)} kg`]); if (s0.V * air.rho < craft.mass) warn = 'Not enough gas to lift off.'; out.top = top;
  }
  const vol = craft.parts.reduce((s, p) => s + (p.vol ?? 0), 0);
  if (craft.launch.mode === 'water') { stats.push(['Floating reserve', `${((vol * SEAWATER / craft.mass - 1) * 100).toFixed(0)}%`]); const lift = [0, 1, 2].map((k) => craft.parts.reduce((s, p) => s + (p.vol ?? 0) * p.pos[k], 0) / vol); if (!of('foam').length && lift[2] < craft.com[2]) warn = 'Top-heavy: it will roll over. Put the heavy parts lower.'; }
  const sun = of('solar').reduce((s, p) => s + p.watts, 0); if (sun) stats.push(['Solar, full sun', `${Math.round(sun)} W`]);
  const chutes = of('chute'); if (chutes.length) stats.push(['Chute landing', `${Math.sqrt(2 * (craft.mass - (env?.mass ?? 0)) * G / (air.rho * chutes.reduce((s, c) => s + c.Cd * Math.PI * c.D ** 2 / 4, 0))).toFixed(1)} m/s`]);
  for (const c of of('charge')) { const kPa = chargePressure(c.grams, c.volume) / 1000; if (!warn && (kPa < 55 || kPa > 415)) warn = `An ejection charge makes ${Math.round(kPa)} kPa: ${kPa < 55 ? 'too little to push the parachute out' : 'enough to burn the parachute'}. Aim for 70 to 200.`; }
  if (!of('rotor').length && !of('srm').length && !env && !of('thruster').length && !craft.wingArea) warn = 'Nothing here can make it move yet. Add a motor, rocket, thruster, wing or balloon.';
  return { ...out, hover: Math.min(1, hover), canFly: true, warn, stats };
}
