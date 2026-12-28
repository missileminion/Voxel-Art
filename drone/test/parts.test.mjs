import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, propCoefficients, thrustCurve, powerCurve, ownInertia, chargePressure } from '../js/parts.js';
import { KINDS, part, count } from '../js/catalog.js';
import { airDensity, airState } from '../js/world.js';

test('atmosphere matches the 1976 standard up to 30 km', () => {
  const std = { temp: 15, elevation: 0 };
  for (const [h, T, p] of [[5000, 255.65, 54020], [11000, 216.65, 22632], [20000, 216.65, 5474.9], [30000, 226.65, 1171.9]]) {
    const a = airState(std, h); assert.ok(Math.abs(a.T - T) < 0.1 && Math.abs(a.p / p - 1) < 0.003, `${h} m: ${a.T} K ${a.p} Pa`);
  }

  assert.ok(Math.abs(airDensity({ temp: 15, elevation: 0 }) - 1.225) < 0.001);
  assert.ok(Math.abs(airDensity({ temp: 2, elevation: 2000 }) - 1.0066) < 0.002);
});

test('10 x 4.7 propeller follows the UIUC wind tunnel data', () => {
  const { Ct0, Cp0, J0 } = propCoefficients(part('quad', 'prop', 'apcsf_10x4.7'));
  // J, CT, CP from apcsf_10x4.7_rd0839 and rd0840 (about 6020 rpm; static CT there is 0.128, so compare shapes)
  for (const [J, CT, CP] of [[0.095, 0.1171, 0.0511], [0.24, 0.0932, 0.0469], [0.38, 0.0685, 0.0416], [0.48, 0.0471, 0.0351], [0.601, 0.016, 0.0254]]) {
    assert.ok(Math.abs(thrustCurve(J / J0) - CT / 0.128) < 0.04, `CT at J=${J}`);
    assert.ok(Math.abs(powerCurve(J / J0) - CP / 0.052) < 0.06, `CP at J=${J}`);
  }
  assert.ok(Math.abs(Ct0 / 0.1237 - 1) < 0.01 && Math.abs(Cp0 / 0.05 - 1) < 0.01); // static, 5147 rpm
});

test('every part has mass and inertia, and simple shapes match the textbook', () => {
  for (const [kind, k] of Object.entries(KINDS)) for (const [slot] of k.slots) for (const p of k.parts[slot]) {
    const c = assemble(kind, { ...k.start, [slot]: p.id });
    assert.ok(c.mass > 0.1 && c.I.every((i) => i > 0), `${kind} ${slot} ${p.id}`);
    for (const q of c.parts) assert.ok(q.mass > 0 && ownInertia(q).every((i) => i > 0), `${kind} ${slot} ${p.id}: ${q.type}`);
  }
  assert.ok(count > 500);
  assert.deepEqual(ownInertia({ mass: 12, size: [2, 2, 3], shape: 'rod' }), [12, 12, 6]);
});

test('ejection pressure agrees with the common 0.006 D^2 L rule of thumb for 15 psi', () => {
  const D = 3, L = 8, grams = 0.006 * D * D * L, volume = Math.PI / 4 * D * D * L * 1.6387e-5;
  assert.ok(Math.abs(chargePressure(grams, volume) / 6894.76 - 15) < 1.5);
});
