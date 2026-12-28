// node --test drone/test/*.mjs     Compiles the real sketches with the vendored Clang and flies them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { assemble, estimate, DEFAULT_BUILD, part, propCoefficients, thrustCurve, powerCurve } from '../js/parts.js';
import { airDensity, WEATHER_PRESETS as W } from '../js/world.js';
import { Sim, G, F, LOOP_DT } from '../js/sim.js';
import { Sketch } from '../js/sketch.js';
import { CLANG_ARGS, SKETCH } from '../js/build-args.js';

const here = (p) => new URL(`../${p}`, import.meta.url);
const text = (p) => readFile(here(p), 'utf8');

// The vendored files are gzipped; hand the bundle decompressed ones.
globalThis.fetch = async (url) => {
  const u = String(url), big = /llvm\.core\.wasm$|\.tar$/.test(u);
  const b = await readFile(new URL(big ? `${u}.gz` : u));
  return new Response(big ? gunzipSync(b) : b, { headers: { 'content-type': u.endsWith('.wasm') ? 'application/wasm' : 'application/x-tar' } });
};
// The bundle reads file: URLs through fs itself under Node, so load a copy that uses fetch.
const src = (await text('vendor/clang/bundle.js')).replaceAll('import.meta.url', JSON.stringify(here('vendor/clang/bundle.js').href)).replace('var fetch_default = fetch2;', 'var fetch_default = globalThis.fetch;');
const dir = await mkdtemp(join(tmpdir(), 'clang-'));
await writeFile(join(dir, 'bundle.mjs'), src);
const { commands } = await import(pathToFileURL(join(dir, 'bundle.mjs')));
test.after(() => rm(dir, { recursive: true }));

const files = { 'drone.h': await text('cpp/drone.h'), 'runtime.cpp': await text('cpp/runtime.cpp') };
const compile = async (code) => (await commands['clang++'](CLANG_ARGS, { ...files, [SKETCH]: code }, { stderr: () => {}, stdout: () => {}, fetchProgress: () => {} }))['sketch.wasm'];
const wasm = { hover: await compile(await text('cpp/hover.cpp')), hold: await compile(await text('cpp/hold.cpp')) };

async function fly(sketch, { build = {}, weather = W.calm, job = 'free', seconds = 30, seed = 1, log = [] } = {}) {
  const craft = assemble({ ...DEFAULT_BUILD, ...build });
  const est = estimate(craft, airDensity(weather));
  const sim = new Sim({ craft, weather, job, seed });
  const s = await Sketch.create(sketch, sim, est.hover, (l) => log.push(l));
  s.start();
  const rows = [];
  while (sim.t < seconds && !sim.done) { const r = sim.control(s.loop); if (r) rows.push(r); }
  return { sim, rows, est, log };
}

test('air density matches the standard atmosphere', () => {
  assert.ok(Math.abs(airDensity({ temp: 15, elevation: 0 }) - 1.225) < 0.001);
  assert.ok(Math.abs(airDensity({ temp: 2, elevation: 2000 }) - 1.0066) < 0.002);
});

test('10 x 4.7 propeller follows the UIUC wind tunnel data', () => {
  const { Ct0, Cp0, J0 } = propCoefficients(part('prop', 'p10'));
  // J, CT, CP from apcsf_10x4.7_rd0839 and rd0840 (about 6020 rpm; static CT there is 0.128, so compare shapes)
  for (const [J, CT, CP] of [[0.095, 0.1171, 0.0511], [0.24, 0.0932, 0.0469], [0.38, 0.0685, 0.0416], [0.48, 0.0471, 0.0351], [0.601, 0.016, 0.0254]]) {
    assert.ok(Math.abs(thrustCurve(J / J0) - CT / 0.128) < 0.04, `CT at J=${J}`);
    assert.ok(Math.abs(powerCurve(J / J0) - CP / 0.052) < 0.06, `CP at J=${J}`);
  }
  assert.ok(Math.abs(Ct0 / 0.1177 - 1) < 0.02 && Math.abs(Cp0 / 0.0474 - 1) < 0.02); // static, 4319 rpm
});

test('a dropped craft falls at g, less a little drag', () => {
  const sim = new Sim({ craft: assemble(DEFAULT_BUILD), weather: W.calm });
  sim.p[2] = 50;
  for (let i = 0; i < 250; i++) sim.control();
  assert.ok(sim.v[2] < -0.93 * G && sim.v[2] > -G, `v=${sim.v[2]}`);
});

test('a craft left alone sits still on the pad, even in a storm', () => {
  const sim = new Sim({ craft: assemble(DEFAULT_BUILD), weather: W.gusty });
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

test('commands turn the craft the documented way', async () => {
  // An open-loop craft drifts by itself, so compare against the same flight without the command.
  const run = async (cmd) => (await fly(await compile(`#include "drone.h"\nvoid setup(){}\nvoid loop(){ if(now()<1) motors::setAll(craft::hoverThrottle()*1.2f); else motors::mix(craft::hoverThrottle()*1.1f,${cmd}); }`), { seconds: 1.15 })).rows.at(-1);
  const [none, roll, pitch, yaw] = await Promise.all(['0,0,0', '0.02f,0,0', '0,0.02f,0', '0,0,0.05f'].map(run));
  for (const [name, row] of Object.entries({ roll, pitch, yaw })) assert.ok(row[F[name]] - none[F[name]] > 0.005, `${name}: ${row[F[name]]} vs ${none[F[name]]}`);
  assert.ok(roll[F.vy] < none[F.vy] && pitch[F.vx] > none[F.vx], 'right roll moves right, nose down moves forward');
});

test('battery runs flat near the estimated time', async () => {
  const { sim, est } = await fly(wasm.hold, { build: { frame: 'f5', motor: 'm2300', prop: 'p5', battery: 'b4s15' }, seconds: 3000 });
  assert.ok(sim.flat, 'should run flat');
  const minutes = sim.events.find((e) => e.kind === 'fail').t / 60;
  assert.ok(minutes > est.minutes * 0.95 && minutes < est.minutes * 1.45, `${minutes} vs 80% estimate ${est.minutes}`);
});

test('printf, print and compile errors', async () => {
  const w = await compile('#include "drone.h"\n#include <cstdio>\nvoid setup(){ printf("x=%.2f\\n", 1.5); print("hi"); }\nvoid loop(){}');
  const { log } = await fly(w, { seconds: 0.1 });
  assert.deepEqual(log, ['x=1.50', 'hi']);
  await assert.rejects(compile('#include "drone.h"\nvoid setup(){}\nvoid loop(){ oops }'));
});

test('report: every sensible build', async () => {
  const table = [];
  for (const [frame, motor, prop, battery] of [['f5', 'm2300', 'p5', 'b4s15'], ['f10', 'm920', 'p8', 'b4s50'], ['f10', 'm920', 'p10', 'b3s50'], ['f10', 'm920', 'p10', 'b4s50'], ['f15', 'm370', 'p15', 'b4s50'], ['f15', 'm370', 'p15', 'b6s80']]) {
    const r = await fly(wasm.hold, { build: { frame, motor, prop, battery }, job: 'gusts', weather: W.gusty, seconds: 130 });
    table.push({ build: [frame, motor, prop, battery].join(' '), kg: +r.est.mass.toFixed(2), hover: +r.est.hover.toFixed(2), W: Math.round(r.est.power), twr: +r.est.twr.toFixed(2), min: +r.est.minutes.toFixed(1), Tmax: Math.round(Math.max(...r.rows.map((x) => x[F.temp]))), gustMax: +Math.max(...r.rows.map((x) => x[F.wind])).toFixed(1), tilt: Math.round(57.3 * Math.max(...r.rows.map((x) => Math.hypot(x[F.roll], x[F.pitch])))), result: r.sim.outcome?.text });
  }
  console.table(table);
  assert.ok(table.every((r) => r.result.startsWith('Held')));
});
