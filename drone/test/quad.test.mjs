import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, load, wasm, fly, quad } from './helper.mjs';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F } from '../js/sim.js';

await load('hover', 'hold');

test('a dropped craft falls at g, less a little drag', () => {
  const sim = new Sim({ craft: quad(), weather: W.calm });
  sim.p[2] = 50;
  for (let i = 0; i < 250; i++) sim.control();
  assert.ok(sim.v[2] < -0.93 * G && sim.v[2] > -G, `v=${sim.v[2]}`);
});

test('a craft left alone sits still on the pad, even in a storm', () => {
  const sim = new Sim({ craft: quad(), weather: W.gusty });
  for (let i = 0; i < 2500; i++) sim.control();
  assert.ok(!sim.crashed && Math.hypot(sim.p[0], sim.p[1]) < 0.05, `p=${sim.p}`);
});

test('hover sketch holds 10 m in calm air, and hover power matches the workshop estimate', async () => {
  const { sim, rows, est } = await fly(wasm.hover, { seconds: 40 });
  assert.ok(!sim.crashed);
  const late = rows.filter((r) => r[0] > 25);
  const mean = (k) => late.reduce((a, r) => a + r[F[k]], 0) / late.length;
  assert.ok(Math.abs(mean('z') - 10) < 1, `z=${mean('z')}`);
  assert.ok(Math.abs(mean('watts') / est.power - 1) < 0.08, `sim ${mean('watts')} W, estimate ${est.power} W`);
});

test('hover sketch is blown away in the job; hold sketch passes on every seed', async () => {
  const lose = await fly(wasm.hover, { job: 'gusts', weather: W.gusty, seconds: 130 });
  assert.notEqual(lose.sim.outcome?.result, 'success');
  for (let seed = 1; seed <= 12; seed++) {
    const { sim } = await fly(wasm.hold, { job: 'gusts', weather: W.gusty, seconds: 130, seed });
    assert.equal(sim.outcome?.result, 'success', `seed ${seed}: ${sim.outcome?.text}`);
  }
});

test('same seed, same flight', async () => {
  const a = await fly(wasm.hold, { weather: W.gusty, seconds: 10, seed: 5 }), b = await fly(wasm.hold, { weather: W.gusty, seconds: 10, seed: 5 });
  assert.deepEqual(a.sim.p, b.sim.p);
});

test('battery runs flat near the estimated time', async () => {
  const { sim, est } = await fly(wasm.hold, { build: { frame: 'f5', motor: 'm2300', prop: 'da4052_5x4.92', battery: 'b4s1500' }, seconds: 3000 });
  assert.ok(sim.flat, 'should run flat');
  const minutes = sim.events.find((e) => e.kind === 'fail').t / 60;
  assert.ok(minutes > est.minutes * 0.95 && minutes < est.minutes * 1.45, `${minutes} vs 80% estimate ${est.minutes}`);
});

test('report: every sensible build', async () => {
  const table = [];
  for (const [frame, motor, prop, battery] of [['f5', 'm2300', 'da4052_5x4.92', 'b4s1500'], ['f8', 'm1300', 'apce_8x4', 'b4s3300'], ['f10', 'm920', 'apcsf_10x4.7', 'b3s5000'], ['f10', 'm920', 'apcsf_10x4.7', 'b4s5000'], ['f12', 'm580', 'apcsf_11x4.7', 'b6s5000'], ['f15', 'm370', 'p15', 'b6s8000']]) {
    const r = await fly(wasm.hold, { build: { frame, motor, prop, battery }, job: 'gusts', weather: W.gusty, seconds: 130 });
    table.push({ build: [frame, motor, prop, battery].join(' '), kg: +r.est.mass.toFixed(2), hover: +r.est.hover.toFixed(2), W: Math.round(r.est.power), twr: +r.est.twr.toFixed(2), min: +r.est.minutes.toFixed(1), Tmax: Math.round(Math.max(...r.rows.map((x) => x[F.temp]))), gustMax: +Math.max(...r.rows.map((x) => x[F.wind])).toFixed(1), tilt: Math.round(57.3 * Math.max(...r.rows.map((x) => Math.hypot(x[F.roll], x[F.pitch])))), result: r.sim.outcome?.text });
  }
  console.table(table);
  assert.ok(table.every((r) => r.result.startsWith('Held')));
});

test('rescue parachute saves a quadcopter with dead motors', async () => {
  const save = await compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ if(now()<4) motors::setAll(craft::hoverThrottle()*1.25f); else { motors::setAll(0); if(now()>4.5) pyro::fire(0); } }');
  const { sim } = await fly(save, { build: { rescue: 'c60d' }, seconds: 60 });
  assert.match(sim.outcome.text, /under the parachute/);
});
