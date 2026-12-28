import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compile, fly, load, wasm } from './helper.mjs';
import { parseLog } from '../js/editor.js';
import { WEATHER_PRESETS as W } from '../js/world.js';
const sketch = (n) => readFile(new URL(`./sketches/${n}.cpp`, import.meta.url), 'utf8');
const problems = async (code) => { try { await compile(code); return []; } catch (e) { return parseLog(e.log ?? '', code.split('\n').length).filter((p) => p.severity === 'error'); } };

test('everyday Arduino code compiles and flies', async () => {
  const { sim, log } = await fly(await compile(await sketch('arduino-style')), { seconds: 15 });
  assert.ok(Math.abs(sim.height - 10) < 0.7, `height ${sim.height}`);
  assert.equal(log[0], 'ready'); assert.match(log[1], /^t=1 h=/);
});

test('reversed signs: works when flipped, and otherwise the game says why it failed', async () => {
  const code = await sketch('wrong-signs');
  const bad = await fly(await compile(code), { job: 'gusts', weather: W.gusty, seconds: 130 });
  assert.equal(bad.sim.outcome.result, 'failed'); assert.match(bad.sim.outcome.hint, /wrong sign/);
  const good = await compile(code.replace('PITCH_SIGN = -1', 'PITCH_SIGN = 1').replace('ROLL_SIGN  =  1', 'ROLL_SIGN = -1'));
  for (const seed of [1, 2, 3]) assert.equal((await fly(good, { job: 'gusts', weather: W.gusty, seconds: 130, seed })).sim.outcome.result, 'success');
});

test('failures come with advice', async () => {
  await load('hover', 'ballistic', 'empty', 'deploy');
  const hint = async (n, o) => (await fly(wasm[n], { seconds: 200, ...o })).sim;
  assert.match((await hint('hover', { job: 'gusts', weather: W.gusty })).outcome.hint, /wind carried/);
  assert.match((await hint('empty', { job: 'gusts' })).outcome.hint, /never sets the motors/);
  assert.match((await hint('ballistic', { kind: 'rocket', job: 'dual' })).outcome.hint, /No parachute was fired/);
  assert.ok((await hint('hover', { kind: 'rocket', seconds: 3 })).events.some((e) => /quadcopter code/.test(e.text)));
});

test('compiler errors point at the right line and say what to do', async () => {
  const shell = (body) => `#include "drone.h"\nvoid setup() {}\nvoid loop() {\n${body}\n}`;
  const one = async (code) => (await problems(code))[0];
  let p = await one(shell('  motors::spin(1);')); assert.equal(p.line, 4); assert.match(p.text, /drone\.h tab/);
  p = await one('#include "drone.h"\n#include <Wire.h>\nvoid setup() {}\nvoid loop() {}'); assert.equal(p.line, 2); assert.match(p.text, /Delete this line/);
  p = await one('#include "drone.h"\nvoid setup() {}\nvoid loop() {'); assert.ok(p.line <= 3); assert.match(p.text, /never closed/);
  p = await one('#include "drone.h"\nvoid setup() {}\nvoid loop() {}\n}'); assert.match(p.text, /too many/);
  p = await one('void setup() {}'); assert.equal(p.text, 'Your sketch needs a function: void loop()');
  assert.equal((await problems('')).length, 2);
});
