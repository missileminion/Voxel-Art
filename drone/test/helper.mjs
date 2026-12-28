// node --test drone/test/*.mjs     Compiles the real sketches with the vendored Clang and flies them.
import { after } from 'node:test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { assemble, estimate } from '../js/parts.js';
import { KINDS } from '../js/catalog.js';
import { WEATHER_PRESETS as W } from '../js/world.js';
import { Sim } from '../js/sim.js';
import { Sketch } from '../js/sketch.js';
import { CLANG_ARGS, SKETCH, prepare } from '../js/build-args.js';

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
after(() => rm(dir, { recursive: true }));

const files = { 'drone.h': await text('cpp/drone.h'), 'Arduino.h': '#include "drone.h"\n', 'runtime.cpp': await text('cpp/runtime.cpp') };
export const compile = async (code) => {
  let log = ''; const sink = (b) => { if (b) log += new TextDecoder().decode(b); };
  try { return (await commands['clang++'](CLANG_ARGS, { ...files, [SKETCH]: prepare(code) }, { stderr: sink, stdout: sink, fetchProgress: () => {} }))['sketch.wasm']; } catch (e) { throw Object.assign(new Error(log || String(e)), { log }); }
};
export const wasm = {};
export const load = async (...names) => { for (const n of names) wasm[n] = await compile(await text(`cpp/${n}.cpp`)); };
export const quad = (b) => assemble('quad', { ...KINDS.quad.start, ...b });

export async function fly(sketch, { kind = 'quad', build = {}, weather = W.calm, job = 'free', seconds = 30, seed = 1, log = [] } = {}) {
  const craft = assemble(kind, kind === 'custom' ? build : { ...KINDS[kind].start, ...build });
  const est = estimate(craft, weather);
  const sim = new Sim({ craft, weather, job, seed });
  const s = await Sketch.create(sketch, sim, est.hover, (l) => log.push(l));
  s.start();
  const rows = [];
  while (sim.t < seconds && !sim.done) { const r = sim.control(s.loop); if (r) rows.push(r); }
  return { sim, rows, est, log };
}
