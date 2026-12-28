import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compile, fly } from './helper.mjs';
import { PROJECTS } from '../js/projects.js';
import { cleanDesign } from '../js/custom.js';
import { JOBS } from '../js/sim.js';
import { WEATHER_PRESETS as W } from '../js/world.js';

const only = process.env.ONLY;
for (const [id, p] of Object.entries(PROJECTS)) {
  if (only && only !== id) continue;
  test(`project: ${p.name}`, async () => {
    p.design.items.forEach((it, i) => { if (it.id) assert.equal(cleanDesign(p.design).items[i].id, it.id, `unknown part ${it.id}`); });
    const code = await compile(await readFile(new URL(`../cpp/projects/${id}.cpp`, import.meta.url), 'utf8')), job = JOBS[p.job];
    for (const seed of p.job === 'sun' ? [1, 2] : [1, 2, 3, 5, 13, 24]) {
      const { sim, est } = await fly(code, { kind: 'custom', build: cleanDesign(p.design), job: p.job, weather: W[job.weather ?? 'breeze'], seconds: 2700, seed });
      if (process.env.SHOW) console.log(id, seed, est.stats.map((s) => s.join(' ')).join(' | '), 'warn:', est.warn, sim.craft.problems, '\n  ', JSON.stringify(sim.outcome), sim.t.toFixed(0), sim.p.map((v) => v.toFixed(1)).join(','), sim.events.slice(-5).map((e) => `${e.t.toFixed(0)} ${e.text}`).join('; '));
      assert.deepEqual(sim.craft.problems, []); assert.equal(est.warn, '');
      if (id === 'dropglider') { assert.equal(sim.outcome.result, 'ended'); assert.ok(Math.hypot(sim.landed.x, sim.landed.y) < 150, `landed ${sim.landed.x}, ${sim.landed.y}`); } else assert.equal(sim.outcome?.result, 'success', `seed ${seed}: ${sim.outcome?.text} ${sim.outcome?.hint}`);
    }
  });
}
