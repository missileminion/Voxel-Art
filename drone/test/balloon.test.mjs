import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, load, wasm, fly, quad } from './helper.mjs';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F } from '../js/sim.js';

await load('float');

test('balloon job: float, cut away, land', async () => {
  for (const seed of [1, 2, 3]) {
    const { sim } = await fly(wasm.float, { kind: 'balloon', job: 'float', weather: W.breeze, seconds: 5400, seed });
    assert.equal(sim.outcome?.result, 'success', `seed ${seed}: ${sim.outcome?.text} ${sim.events.map((e) => `${e.t.toFixed(0)} ${e.text}`).join('; ')}`);
  }
});

test('burn wire: right wire cuts, short thick wire melts', async () => {
  const cut = await compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ burnwire::heat(now() > 20); }');
  const good = await fly(cut, { kind: 'balloon', seconds: 25 }), bad = await fly(cut, { kind: 'balloon', build: { burnwire: 'w30_3' }, seconds: 25 });
  assert.ok(!good.sim.envelope); assert.ok(bad.sim.envelope && bad.sim.wire.gone);
});
