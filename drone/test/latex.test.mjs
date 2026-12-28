import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, load, wasm, fly, quad } from './helper.mjs';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F } from '../js/sim.js';

await load('ride');

test('latex balloon bursts near the predicted height, and the parachute brings the box down', async () => {
  const { sim, est } = await fly(wasm.ride, { kind: 'balloon', build: { envelope: 'l350', fill: 1.2, pump: 'none', valve: 'none', burnwire: 'none' }, weather: W.calm, seconds: 14000 });
  assert.equal(est.how, 'burst'); assert.ok(Math.abs(sim.peak / est.top - 1) < 0.03, `${sim.peak} vs ${est.top}`);
  assert.ok(sim.landed && Math.abs(sim.landed.speed - est.landing) < 1.2, `landed ${sim.landed?.speed} vs ${est.landing}`);
});
