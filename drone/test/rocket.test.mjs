import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, load, wasm, fly, quad } from './helper.mjs';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F } from '../js/sim.js';

await load('deploy', 'ballistic', 'rollhold');

test('ballistic sketch crashes the rocket; dual deploy passes on every seed', async () => {
  const w = W.breeze, bad = await fly(wasm.ballistic, { kind: 'rocket', job: 'dual', weather: w, seconds: 600 });
  assert.match(bad.sim.outcome.text, /broke up/);
  for (let seed = 1; seed <= 8; seed++) {
    const { sim, est } = await fly(wasm.deploy, { kind: 'rocket', job: 'dual', weather: w, seconds: 600, seed });
    assert.equal(sim.outcome.result, 'success', `seed ${seed}: ${sim.outcome.text}`);
    assert.ok(Math.abs(sim.peak / est.apogee - 1) < 0.06, `peak ${sim.peak}, estimate ${est.apogee}`);
  }
});

test('an unstable rocket tumbles', async () => {
  const build = { fins: 'small4', length: 0.75, srm: 'AeroTech-J350W', nose: 'n_ogive5' }, { sim, est } = await fly(wasm.ballistic, { kind: 'rocket', build, weather: W.breeze, seconds: 60 });
  assert.ok(est.stability < 0.1, `stability ${est.stability}`);
  assert.ok(sim.peak < est.apogee * 0.7, `peak ${sim.peak} of ${est.apogee}`);
});

test('fin servos stop the spin', async () => {
  const rate = async (s) => { const { rows, sim } = await fly(s, { kind: 'rocket', build: { finServo: 'mg90s' }, seconds: 8, weather: W.gusty }); return { spin: Math.abs(sim.w[2]), fin: Math.max(...rows.map((r) => Math.abs(r[F.s0]))) }; };
  const kick = await compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ for(int i=0;i<4;i++) servo::set(i, 5); }');
  const spun = await rate(kick), held = await rate(wasm.rollhold);
  assert.ok(spun.spin > 3, `spin ${spun.spin}`); assert.ok(held.spin < 0.5, `held ${held.spin}`);
});
