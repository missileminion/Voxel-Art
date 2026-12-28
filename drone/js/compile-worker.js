// Runs Clang off the main thread. The two large toolchain files are gzipped in the repo; this unpacks them on the way in.
import { CLANG_ARGS, SKETCH, prepare } from './build-args.js';

const CACHE = 'dead-reckoning-clang-22.0.0-13';
const PACKED = { 'llvm.core.wasm': 22500568, 'llvm-resources.tar': 2605775 };
const total = Object.values(PACKED).reduce((a, b) => a + b, 0);
let done = 0;
const realFetch = globalThis.fetch.bind(globalThis);

async function cached(url) {
  const cache = await globalThis.caches?.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit;
  const res = await realFetch(url);
  if (!res.ok) throw new Error(`Could not download the compiler (${res.status} for ${url})`);
  if (cache) cache.put(url, res.clone()).catch(() => {}); // no room is fine: it just downloads again next time
  return res;
}

globalThis.fetch = async (input, init) => {
  const name = String(input).split('/').pop();
  if (!PACKED[name]) return realFetch(input, init);
  const res = await cached(`${input}.gz`);
  const counted = res.body.pipeThrough(new TransformStream({ transform(chunk, c) { done += chunk.length; postMessage({ type: 'progress', value: Math.min(1, done / total) }); c.enqueue(chunk); } }));
  // Some servers send .gz files with Content-Encoding: gzip, in which case the browser has already unpacked them.
  const body = res.headers.get('content-encoding') === 'gzip' ? counted : counted.pipeThrough(new DecompressionStream('gzip'));
  return new Response(body, { headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/x-tar' } });
};

const ready = (async () => {
  const [{ commands }, header, runtime] = await Promise.all([
    import('../vendor/clang/bundle.js'),
    realFetch(new URL('../cpp/drone.h', import.meta.url)).then((r) => r.text()),
    realFetch(new URL('../cpp/runtime.cpp', import.meta.url)).then((r) => r.text()),
  ]);
  const files = { 'drone.h': header, 'Arduino.h': '#include "drone.h"\n', 'runtime.cpp': runtime };
  const build = async (code) => {
    let log = '';
    const dec = new TextDecoder(), sink = (b) => { if (b) log += dec.decode(b, { stream: true }); };
    try {
      const out = await commands['clang++'](CLANG_ARGS, { ...files, [SKETCH]: prepare(code) }, { stdout: sink, stderr: sink, fetchProgress: () => {} });
      return { ok: true, wasm: out['sketch.wasm'], log };
    } catch (e) {
      return { ok: false, log: log || String(e) };
    }
  };
  const warm = await build('void setup(){}\nvoid loop(){}'); // loads everything, so the first real compile is quick
  if (!warm.ok) throw new Error(warm.log);
  postMessage({ type: 'ready' });
  return build;
})();
ready.catch((e) => postMessage({ type: 'failed', text: String(e.message ?? e) }));

onmessage = async ({ data }) => {
  const build = await ready.catch(() => null);
  if (build) postMessage({ type: 'built', id: data.id, ...await build(data.code) });
};
