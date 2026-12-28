// Runs the simulation and the sketch. If the sketch hangs, the page kills this worker, so nothing else freezes.
import { Sim, STRIDE } from './sim.js';
import { Sketch } from './sketch.js';

let sim, sketch, prints = 0;
const print = (text) => { if (prints++ < 500) sim.event('print', text); else if (prints === 501) sim.event('info', 'Too much printing: the rest is hidden'); };

function send(rows) {
  const data = new Float32Array(rows.length * STRIDE);
  rows.forEach((r, i) => data.set(r, i * STRIDE));
  postMessage({ type: 'chunk', data, events: sim.events.splice(0), plotNames: sim.plotNames, done: sim.done, outcome: sim.outcome, t: sim.t }, [data.buffer]);
}

function guard(fn) {
  try { fn(); } catch (e) {
    sketch.loop = null; sim.duty.fill(0);
    sim.event('fail', `Your code crashed: ${e.message}. Motors off.`);
  }
}

onmessage = async ({ data: m }) => {
  if (m.type === 'start') {
    sim = new Sim(m);
    try { sketch = await Sketch.create(m.wasm, sim, m.hover, print); } catch (e) { postMessage({ type: 'broken', text: e.message }); return; }
    guard(sketch.start);
    send([]);
  } else if (m.type === 'advance') {
    const rows = [];
    const loop = () => guard(() => sketch.loop?.());
    while (sim.t < m.until && !sim.done) { const r = sim.control(loop); if (r) rows.push(r); }
    send(rows);
  } else if (m.type === 'weather') Object.assign(sim.env, m.weather);
};
