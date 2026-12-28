import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, load, wasm, fly, quad } from './helper.mjs';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F } from '../js/sim.js';

test('commands turn the craft the documented way', async () => {
  // An open-loop craft drifts by itself, so compare against the same flight without the command.
  const run = async (cmd) => (await fly(await compile(`#include "drone.h"\nvoid setup(){}\nvoid loop(){ if(now()<1) motors::setAll(craft::hoverThrottle()*1.2f); else motors::mix(craft::hoverThrottle()*1.1f,${cmd}); }`), { seconds: 1.15 })).rows.at(-1);
  const [none, roll, pitch, yaw] = await Promise.all(['0,0,0', '0.02f,0,0', '0,0.02f,0', '0,0,0.05f'].map(run));
  for (const [name, row] of Object.entries({ roll, pitch, yaw })) assert.ok(row[F[name]] - none[F[name]] > 0.005, `${name}: ${row[F[name]]} vs ${none[F[name]]}`);
  assert.ok(roll[F.vy] < none[F.vy] && pitch[F.vx] > none[F.vx], 'right roll moves right, nose down moves forward');
});

test('printf, print and compile errors', async () => {
  const w = await compile('#include "drone.h"\n#include <cstdio>\nvoid setup(){ printf("x=%.2f\\n", 1.5); print("hi"); }\nvoid loop(){}');
  const { log } = await fly(w, { seconds: 0.1 });
  assert.deepEqual(log, ['x=1.50', 'hi']);
  await assert.rejects(compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ oops }'));
});

test('Serial and millis work; delay is refused', async () => {
  const { log } = await fly(await compile('#include "drone.h"\nvoid setup(){ Serial.begin(115200); Serial.print("v="); Serial.println(1.5, 1); Serial.println((int)millis()); }\nvoid loop(){}'), { seconds: 0.1 });
  assert.deepEqual(log, ['v=1.5', '0']);
  await assert.rejects(compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ delay(10); }'));
});
