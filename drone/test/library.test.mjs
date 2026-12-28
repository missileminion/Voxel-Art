// Every part in the builder's library goes on a craft and gets simulated, then random craft try to break the physics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIB, cleanDesign, LAUNCH, CHANNELS } from '../js/custom.js';
import { LISTS } from '../js/catalog.js';
import { assemble, estimate } from '../js/parts.js';
import { Sim } from '../js/sim.js';
import { WEATHER_PRESETS as W, rng } from '../js/world.js';
import { PROJECTS } from '../js/projects.js';

const I = (t, x, y, z, o = {}) => ({ t, x, y, z, ...LIB[t].start, ...o });
function run(design, { seconds = 2, weather = W.breeze, seed = 1, each = () => {}, job = 'free' } = {}) {
  const craft = assemble('custom', cleanDesign(design)), est = estimate(craft, weather), sim = new Sim({ craft, weather, job, seed });
  for (const [k, v] of est.stats) assert.ok(!/NaN|Infinity|undefined/.test(v), `${k}: ${v}`);
  while (sim.t < seconds && !sim.done) sim.control(() => each(sim));
  for (const v of [...sim.p, ...sim.v, ...sim.w, ...sim.q, sim.mass, sim.volts, sim.soc, ...sim.I]) assert.ok(Number.isFinite(v), `not a number after ${sim.t}s`);
  return { sim, craft, est };
}
const base = [I('battery', 0, 0, 0), I('sensors', 0, 0, 0.03), I('foam', 0, 0, -0.05)];

test('every database part adds its own weight and simulates cleanly', () => {
  let n = 0;
  for (const [t, L] of Object.entries(LIB)) for (const id of L.list ? LISTS[L.list].map((p) => p.id) : [null]) {
    if (L.fixed || t === 'srm') continue;
    for (const p of t === 'motor' && id === 'm920' ? LISTS.prop : [null]) {
      const it = I(t, 0.2, t === 'surface' ? 0.05 : 0, 0.2, { ...(id && { id }), ...(p && { prop: p.id }) }), with_ = assemble('custom', cleanDesign({ items: [...base, it] })), without = assemble('custom', cleanDesign({ items: base }));
      assert.ok(with_.mass > without.mass, `${t} ${id} weighs nothing`);
      const { sim } = run({ items: [...base, it] }, { each: (s) => { for (let c = 0; c < CHANNELS; c++) { if (s.outputs.has(c)) s.setMotor(c, 0.4); if (s.t > 1) s.fire(c); } } });
      if (t === 'motor') assert.ok(sim.thrust[0] > 0.01, `${id} ${p?.id} makes no thrust`);
      n++;
    }
  }
  assert.ok(n > 100, `${n}`); console.log(`${n} parts`);
});

test('every solid motor lights, burns its rated impulse and stops', () => {
  let lifted = 0, weak = 0;
  for (const m of LISTS.srm) {
    const { sim, craft } = run({ launch: 'rail', items: [I('battery', 0, 0, 1.4, { id: 'b2s300' }), I('sensors', 0, 0, 1.5), I('weight', 0, 0, 2, { kg: 5 }), I('tube', 0, 0, 1.1, { id: 't137', len: 2.2 }), I('nose', 0, 0, 2.2, { d: 0.14 }), I('srm', 0, 0, m.len / 2 + 0.02, { id: m.id }), ...[0, 90, 180, -90].map((ang) => I('surface', 0.07 * Math.cos(ang * Math.PI / 180), 0.07 * Math.sin(ang * Math.PI / 180), 0.12, { ang, along: 'up', foil: 'flat', span: 0.18, chord: 0.24 }))] }, { seconds: 2.2 + m.curve.at(-1)[0] });
    const q = sim.srms[0], strong = Math.max(...m.curve.map((c) => c[1])) > 8 * 9.8 * craft.mass; lifted += strong; if (sim.done && !strong) { weak++; continue; } // cannot lift this rocket: it falls over and the flight ends assert.ok(q.spent, `${m.name} never burned out`); assert.ok(Math.abs(q.used / m.impulse - 1) < 0.05, `${m.name}: ${q.used} of ${m.impulse} N·s`); if (strong) assert.ok(sim.v[2] > 20, `${m.name} only reached ${sim.v[2]} m/s`);
  }
  console.log(`${LISTS.srm.length} motors, ${lifted} strong enough for this heavy rocket, ${weak} too weak to finish burning`); assert.ok(lifted > 100 && weak < 20);
});

test('nothing gains energy for free: unpowered gliders and dropped craft in still air', () => {
  const still = { ...W.calm };
  for (const id of ['plane', 'solar', 'hex', 'cluster', 'boat']) for (let seed = 1; seed <= 3; seed++) {
    let last = null; const d = structuredClone(PROJECTS[id].design); d.launch = 'throw'; d.speed = 14; d.items = d.items.filter((i) => i.t !== 'srm');
    run(d, { seconds: 12, weather: still, seed, each: (s) => { if (!s.lifted) { s.lifted = true; s.p[2] += 400; } if (s.t < 1.1 || s.p[2] < 20) return; for (const c of s.servoOn.keys()) s.actuate(1, c, 15 * Math.sin(s.t * 3 + c)); const I0 = s.I, E = s.mass * (0.5 * s.v.reduce((a, v) => a + v * v, 0) + 9.80665 * s.p[2]) + 0.5 * s.w.reduce((a, w, k) => a + I0[k] * w * w, 0) + s.J[0] * s.w[0] * s.w[1] + s.J[1] * s.w[0] * s.w[2] + s.J[2] * s.w[1] * s.w[2]; if (last !== null) assert.ok(E < last + 0.02 * s.mass * 9.8, `${id} gained ${E - last} J at ${s.t}`); last = E; } });
  }
});

test('a sealed hull floats at the depth Archimedes says, and sinks when too heavy', () => {
  const hull = (kg) => ({ launch: 'water', items: [I('tube', 0, 0, 0, { id: 't98', len: 1, dir: 'forward', sealed: 1 }), I('battery', 0, 0, -0.02, { id: 'b2s300' }), I('sensors', 0.2, 0, 0), I('weight', 0, 0, -0.04, { kg: kg / 2 }), I('weight', 0.05, 0, -0.04, { kg: kg / 2 })] });
  const { sim, craft } = run(hull(3), { seconds: 40, weather: W.calm }); const vol = craft.parts.reduce((a, p) => a + (p.vol ?? 0), 0);
  assert.ok(Math.abs(sim.water - craft.mass / (1025 * vol)) < 0.03, `${sim.water} vs ${craft.mass / (1025 * vol)}`); assert.ok(Math.hypot(...sim.v) < 0.05);
  assert.match(assemble('custom', cleanDesign(hull(9))).problems.join(), /sink/);
});

test('400 random craft: no crash in the code, no explosion in the physics', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed), u = (a, b) => a + (b - a) * r(), pick = (a) => a[Math.floor(r() * a.length)], types = Object.keys(LIB).filter((t) => !LIB[t].fixed), items = [I('battery', 0, 0, 0, { id: pick(LISTS.battery).id }), I('sensors', 0, 0, 0)];
    for (let k = 0, n = 2 + Math.floor(r() * 14); k < n; k++) { const t = pick(types), L = LIB[t], it = I(t, u(-0.8, 0.8), u(-0.8, 0.8), u(0, 1)); if (L.list) it.id = pick(LISTS[L.list]).id; for (const f of L.fields ?? []) it[f[0]] = Array.isArray(f[2]) ? pick(f[2])[0] : u(f[2], f[3]); if (r() < 0.3) { it.mir = 1; it.ch2 = Math.floor(r() * CHANNELS); } items.push(it); }
    const design = { items, launch: pick(Object.keys(LAUNCH)), speed: u(4, 20) }, before = JSON.stringify(cleanDesign(design)); let fast = 0;
    assert.equal(JSON.stringify(cleanDesign(JSON.parse(before))), before, 'saving and loading changes nothing');
    try { run(design, { seconds: 6, weather: pick([W.calm, W.gusty, W.storm]), seed, each: (s) => { fast = Math.max(fast, Math.hypot(...s.v)); if (r() < 0.05) { s.setMotor(Math.floor(r() * 8), u(-1, 1)); s.actuate(Math.floor(r() * 5), Math.floor(r() * 8), u(-30, 30)); } } }); } catch (e) { e.message = `seed ${seed}: ${e.message}`; throw e; }
    if (!items.some((i) => i.t === 'srm')) assert.ok(fast < 90, `seed ${seed}: reached ${fast.toFixed(0)} m/s without a rocket motor`);
  }
});

test('broken or hostile files load as a safe design', () => {
  for (const bad of [null, 5, 'x', [], {}, { items: 'no' }, { items: [null, 1, { t: '__proto__' }, { t: 'constructor' }, { t: 'motor', id: '<img>', ch: 99, x: 1e9, dir: 'sideways' }], launch: 'toString' }]) { const d = cleanDesign(bad), c = assemble('custom', d); assert.ok(d.items.length >= 1 && Number.isFinite(c.mass)); assert.ok(d.launch in LAUNCH); }
});
