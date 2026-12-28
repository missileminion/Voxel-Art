// Flight recorder: stores every sample and draws stacked graphs on one shared time axis.
import { F, STRIDE } from './sim.js';

const S = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263']; // fixed categorical order, checked on the dark graph surface
const INK = { grid: '#243034', text: '#93a4a8', head: '#eef4f3', hover: '#7d8f94', good: '#35c98a', bad: '#ff6b6b' };
const deg = 180 / Math.PI;
export const LANES = [
  { id: 'height', name: 'Height', unit: 'm', span: 2, series: [{ n: 'true', f: 'z' }, { n: 'barometer', f: 'baro' }, { n: 'target', f: 'tz' }] },
  { id: 'dist', only: 'quad custom', name: 'Distance to target', unit: 'm', span: 2, zero: true, series: [{ n: 'distance', f: 'dist' }] },
  { id: 'speed', name: 'Airspeed', unit: 'm/s', span: 2, zero: true, series: [{ n: 'airspeed', f: 'airspeed' }] },
  { id: 'climb', only: 'rocket balloon custom', name: 'Climb rate', unit: 'm/s', span: 2, series: [{ n: 'climb', f: 'vz' }] },
  { id: 'force', only: 'rocket custom', name: 'Thrust and drag', unit: 'N', span: 20, zero: true, series: [{ n: 'thrust', f: 'push' }, { n: 'drag', f: 'drag' }] },
  { id: 'accel', name: 'Load', unit: 'g', span: 1, zero: true, series: [{ n: 'load', f: 'accel' }] },
  { id: 'mach', only: 'rocket custom', name: 'Mach number', unit: '', span: 0.2, zero: true, series: [{ n: 'Mach', f: 'mach' }] },
  { id: 'tilt', only: 'rocket balloon custom', name: 'Tilt from vertical', unit: '°', span: 10, zero: true, series: [{ n: 'tilt', f: 'tilt', k: deg }] },
  { id: 'fins', only: 'rocket', name: 'Fin servos', unit: '°', span: 5, series: [0, 1, 2, 3].map((i) => ({ n: `fin ${i}`, f: `s${i}` })) },
  { id: 'over', only: 'balloon custom', needs: 'envelope', name: 'Envelope pressure', unit: 'kPa', span: 1, zero: true, series: [{ n: 'above outside', f: 'over' }] },
  { id: 'ballast', only: 'balloon custom', needs: 'envelope', name: 'Ballast air', unit: 'g', span: 10, zero: true, series: [{ n: 'air', f: 'ballast' }] },
  { id: 'act', only: 'balloon custom', needs: 'envelope', name: 'Pump and valve', unit: '%', span: 10, zero: true, series: [{ n: 'pump', f: 'pump' }, { n: 'valve', f: 'valve' }] },
  { id: 'wire', only: 'balloon custom', needs: 'burnwire', name: 'Burn wire', unit: '°C', span: 50, series: [{ n: 'temperature', f: 'wire' }] },
  { id: 'size', only: 'balloon custom', needs: 'envelope', name: 'Balloon diameter', unit: 'm', span: 0.5, zero: true, series: [{ n: 'diameter', f: 'balloon' }] },
  { id: 'mass', only: 'rocket balloon custom', name: 'Mass', unit: 'kg', span: 0.1, series: [{ n: 'total', f: 'mass' }] },
  { id: 'lean', only: 'quad custom', name: 'Lean', unit: '°', span: 10, series: [{ n: 'roll', f: 'roll', k: deg }, { n: 'pitch', f: 'pitch', k: deg }] },
  { id: 'motors', only: 'quad', name: 'Motors', unit: '%', span: 10, zero: true, series: ['front L', 'front R', 'rear L', 'rear R'].map((n, i) => ({ n, f: `m${i}`, k: 100 })) },
  { id: 'wind', name: 'Wind at the craft', unit: 'm/s', span: 2, zero: true, series: [{ n: 'speed', f: 'wind' }] },
  { id: 'east', name: 'East position', unit: 'm', span: 2, series: [{ n: 'true', f: 'x' }, { n: 'GPS', f: 'gx' }] },
  { id: 'north', name: 'North position', unit: 'm', span: 2, series: [{ n: 'true', f: 'y' }, { n: 'GPS', f: 'gy' }] },
  { id: 'power', name: 'Power', unit: 'W', span: 20, zero: true, series: [{ n: 'draw', f: 'watts' }] },
  { id: 'volts', name: 'Battery', unit: 'V', span: 1, series: [{ n: 'voltage', f: 'volts' }] },
  { id: 'temp', only: 'quad custom', name: 'Hottest motor', unit: '°C', span: 10, series: [{ n: 'temperature', f: 'temp' }] },
  { id: 'out', only: 'custom', needs: 'power', name: 'Motor outputs', unit: '%', span: 10, zero: true, series: [] },
  { id: 'servos', only: 'custom', needs: 'servo', name: 'Servos', unit: '°', span: 5, series: [] },
  { id: 'depth', only: 'custom', needs: 'water', name: 'Depth', unit: 'm', span: 1, series: [{ n: 'depth', f: 'depth' }] },
  { id: 'solar', only: 'custom', needs: 'solar', name: 'Solar power', unit: 'W', span: 10, zero: true, series: [{ n: 'from the sun', f: 'solar' }] },
  { id: 'soc', name: 'Charge', unit: '%', span: 5, series: [{ n: 'battery', f: 'soc', k: 100 }] },
  { id: 'user', name: 'Your plots', unit: '', span: 0.1, series: [] },
];

export const clock = (t) => (t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}` : Math.floor(t / 60)) + `:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export class Recorder {
  constructor(el, { onScrub, load, save }) {
    this.el = el; this.save = save;
    this.load = load; this.dt = 0.02; this.window = 20;
    this.chips = el.querySelector('#chips'); this.lanes = el.querySelector('#lanes');
    this.setKind('quad');
    new ResizeObserver(() => { this.dirty = true; }).observe(this.lanes);
    const at = (e) => { const b = this.plotBox(); return b && this.t0 + (e.clientX - b.left) / b.width * (this.t1 - this.t0); };
    const inPlot = (e) => { const b = this.plotBox(); return b && this.n && e.clientX >= b.left && e.clientX <= b.right; };
    let drag = false;
    this.lanes.addEventListener('pointerdown', (e) => { if (!inPlot(e)) return; drag = true; this.lanes.setPointerCapture(e.pointerId); onScrub(at(e)); });
    this.lanes.addEventListener('pointermove', (e) => { this.hover = inPlot(e) ? at(e) : null; this.dirty = true; if (drag) onScrub(at(e)); });
    const end = () => { drag = false; };
    this.lanes.addEventListener('pointerup', end); this.lanes.addEventListener('pointercancel', end);
    this.lanes.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true; });
  }

  /** Show the graphs that make sense for this kind of craft. */
  setKind(kind, craft) {
    this.has = new Set(craft?.parts.map((p) => p.type)); if (craft?.launch?.mode === 'water') this.has.add('water');
    const used = (types, prefix, k, name) => [...new Set((craft?.parts ?? []).filter((p) => types.includes(p.type)).map((p) => p.index))].sort().map((i) => ({ n: `${name} ${i}`, f: `${prefix}${i}`, k }));
    const out = used(['rotor', 'thruster'], 'm', 100, 'output'); if (out.length) this.has.add('power');
    if (kind === 'custom') { LANES.find((l) => l.id === 'out').series = out; LANES.find((l) => l.id === 'servos').series = used(['servo'], 's', 1, 'servo'); }
    this.kind = kind; this.window = { quad: 20, rocket: 40, balloon: 900, custom: craft?.parts.some((p) => p.type === 'envelope') ? 300 : 40 }[kind]; this.shown = new Set(this.load(kind) ?? { quad: ['height', 'dist', 'lean', 'user'], rocket: ['height', 'speed', 'force', 'user'], balloon: ['height', 'climb', 'act', 'ballast'], custom: ['height', 'speed', 'out', 'servos', 'depth', 'user'] }[kind]);
    this.chips.replaceChildren(); this.clear();
    for (const l of LANES) {
      if (!this.fits(l)) continue;
      const b = document.createElement('button'); b.textContent = l.name; b.className = 'chip'; b.setAttribute('aria-pressed', this.shown.has(l.id));
      b.onclick = () => { this.shown.has(l.id) ? this.shown.delete(l.id) : this.shown.add(l.id); b.setAttribute('aria-pressed', this.shown.has(l.id)); this.save(kind, [...this.shown]); this.layout(); };
      this.chips.append(b);
    }
    this.layout();
  }

  fits(l) { return (!l.only || l.only.includes(this.kind)) && (!l.needs || this.kind !== 'custom' || this.has.has(l.needs)); }

  clear() { this.buf = new Float32Array(STRIDE * 3000); this.n = 0; this.events = []; this.plotNames = []; this.all = false; this.dirty = true; this.t0 = 0; this.t1 = this.window; }

  add(data) {
    const need = this.n * STRIDE + data.length;
    if (need > this.buf.length) { const b = new Float32Array(Math.max(need, this.buf.length * 2)); b.set(this.buf.subarray(0, this.n * STRIDE)); this.buf = b; }
    this.buf.set(data, this.n * STRIDE); this.n += data.length / STRIDE; this.dirty = true;
  }

  setPlotNames(names) {
    if (names.length === this.plotNames.length) return;
    this.plotNames = names; LANES.at(-1).series = names.map((n, i) => ({ n, f: `u${i}` })); this.layout();
  }

  get end() { return this.n ? (this.n - 1) * this.dt : 0; }

  /** Recorder row at time t, linearly interpolated (attitude is renormalised by the viewer). */
  at(t) {
    if (!this.n) return null;
    const x = Math.max(0, Math.min(this.n - 1, t / this.dt)), i = Math.floor(x), j = Math.min(i + 1, this.n - 1), k = x - i;
    const out = new Float32Array(STRIDE), A = i * STRIDE, B = j * STRIDE, b = this.buf;
    const flip = b[A + F.qw] * b[B + F.qw] + b[A + F.qx] * b[B + F.qx] + b[A + F.qy] * b[B + F.qy] + b[A + F.qz] * b[B + F.qz] < 0;
    for (let c = 0; c < STRIDE; c++) { const e = flip && c >= F.qw && c <= F.qz ? -b[B + c] : b[B + c]; out[c] = b[A + c] + (e - b[A + c]) * k; }
    out[F.crashed] = b[A + F.crashed];
    return out;
  }

  trail(t, seconds = 25) {
    const out = [], hi = Math.min(this.n - 1, Math.floor(t / this.dt)), lo = Math.max(0, hi - seconds / this.dt);
    for (let i = hi; i >= lo; i -= 5) { const o = i * STRIDE; out.push([this.buf[o + F.x], this.buf[o + F.y], this.buf[o + F.z]]); }
    return out;
  }

  /** Puffs of smoke left where the motor was burning: [x, y, z, age]. */
  smoke(t, seconds = 1.5) {
    const out = [], b = this.buf, hi = Math.min(this.n - 2, Math.floor(t / this.dt)), lo = Math.max(0, hi - seconds / this.dt);
    for (let i = hi; i >= lo; i--) {
      const o = i * STRIDE, n = o + STRIDE; if (b[o + F.push] <= 1) continue;
      for (let k = 7; k >= 0; k--) { // fill the gaps between samples, or a fast rocket leaves dots
        const f = k / 8, age = t - (i + f) * this.dt; if (age < 0.01) continue;
        const at = (c) => b[o + c] + (b[n + c] - b[o + c]) * f;
        out.push([at(F.x) + b[o + F.wx] * age * 0.5, at(F.y) + b[o + F.wy] * age * 0.5, at(F.z) - 0.8, age]);
      }
    }
    return out;
  }

  csv() {
    const cols = Object.keys(F).filter((c) => !/^u\d$/.test(c)), users = this.plotNames;
    const lines = [[...cols, ...users.map((n) => `"${n.replaceAll('"', '""')}"`)].join(',')];
    for (let i = 0; i < this.n; i++) { const o = i * STRIDE; lines.push([...cols.map((c) => +this.buf[o + F[c]].toPrecision(6)), ...users.map((_, k) => +this.buf[o + F[`u${k}`]].toPrecision(6))].join(',')); }
    return lines.join('\n');
  }

  plotBox() { return this.rows[0]?.canvas.getBoundingClientRect(); }

  layout() {
    this.lanes.replaceChildren(); this.rows = [];
    for (const l of LANES) {
      if (!this.shown.has(l.id) || !this.fits(l)) continue;
      const row = document.createElement('div'); row.className = 'lane';
      const key = document.createElement('div'); key.className = 'key';
      const h = document.createElement('b'); h.textContent = l.unit ? `${l.name} (${l.unit})` : l.name; key.append(h);
      const values = l.series.map((s, i) => { const d = document.createElement('div'), c = document.createElement('i'), n = document.createElement('span'), v = document.createElement('output'); c.style.background = S[i]; n.textContent = s.n; d.append(c, n, v); key.append(d); return v; });
      if (!l.series.length) { const p = document.createElement('p'); p.textContent = 'Call plot("name", value) in your code'; key.append(p); }
      const canvas = document.createElement('canvas'); canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `${l.name} over time. Download the CSV for the numbers.`);
      const wrap = document.createElement('div'); wrap.className = 'plot'; wrap.append(canvas);
      row.append(key, wrap); this.lanes.append(row); this.rows.push({ l, canvas, values });
    }
    if (!this.rows.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'Pick a graph above.'; this.lanes.append(p); }
    this.dirty = true;
  }

  draw(playhead) {
    if (!this.dirty && playhead === this.lastHead) return;
    this.lastHead = playhead; this.dirty = false;
    if (this.all) { this.t0 = 0; this.t1 = Math.max(this.end, 1); }
    else if (playhead < this.t0 || playhead > this.t1 - this.window * 0.05) { this.t1 = Math.max(this.window, playhead + this.window * 0.05); this.t0 = this.t1 - this.window; }
    const { t0, t1 } = this, show = this.hover ?? playhead, row = this.at(show), dpr = Math.min(devicePixelRatio, 2);
    this.rows.forEach(({ l, canvas, values }, laneNo) => {
      l.series.forEach((s, i) => { const v = row ? row[F[s.f]] * (s.k ?? 1) : NaN; values[i].textContent = Number.isFinite(v) ? v.toFixed(Math.abs(v) >= 100 ? 0 : Math.abs(v) < 1 && l.id === 'user' ? 3 : 1) : '–'; });
      const w = canvas.parentElement.clientWidth, h = canvas.parentElement.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
      const X = (t) => (t - t0) / (t1 - t0) * w;
      c.font = '10px system-ui, sans-serif'; c.lineWidth = 1;
      // time grid
      const step = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600].find((x) => (t1 - t0) / x <= Math.max(3, w / 90)) ?? 7200;
      c.strokeStyle = INK.grid; c.fillStyle = INK.text;
      for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) { const x = Math.round(X(t)) + 0.5; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); if (laneNo === 0 && x < w - 24) c.fillText(step >= 60 || t >= 120 ? clock(t) : `${t}s`, x + 3, 10); }
      if (this.n) {
        const i0 = Math.max(0, Math.floor(t0 / this.dt)), i1 = Math.min(this.n - 1, Math.ceil(t1 / this.dt)), per = Math.max(1, Math.floor((i1 - i0) / w));
        let lo = l.zero ? 0 : Infinity, hi = -Infinity;
        for (const s of l.series) { const o = F[s.f], k = s.k ?? 1; for (let i = i0; i <= i1; i++) { const v = this.buf[i * STRIDE + o] * k; if (v < lo) lo = v; if (v > hi) hi = v; } }
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          if (hi - lo < l.span) { const mid = (hi + lo) / 2; if (l.zero) hi = lo + l.span; else { lo = mid - l.span / 2; hi = mid + l.span / 2; } }
          const pad = (hi - lo) * 0.08; hi += pad; if (!l.zero) lo -= pad;
          const top = laneNo ? 5 : 15, Y = (v) => h - 3 - (v - lo) / (hi - lo) * (h - 3 - top);
          const raw = (hi - lo) / 2.2, mag = 10 ** Math.floor(Math.log10(raw)), ys = [1, 2, 5, 10].map((m) => m * mag).find((m) => m >= raw);
          for (let v = Math.ceil(lo / ys) * ys; v <= hi; v += ys) { const y = Math.round(Y(v)) + 0.5; c.strokeStyle = INK.grid; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); if (y > 20 || laneNo) { c.fillStyle = INK.text; c.fillText(+v.toPrecision(3), 3, y - 3 < 9 ? y + 10 : y - 3); } }
          c.lineWidth = 2; c.lineJoin = 'round';
          l.series.forEach((s, si) => {
            const o = F[s.f], k = s.k ?? 1; c.strokeStyle = S[si]; c.beginPath(); let pen = false;
            for (let i = i0; i <= i1; i += per) {
              let a = Infinity, b = -Infinity;
              for (let j = i; j < Math.min(i + per, i1 + 1); j++) { const v = this.buf[j * STRIDE + o] * k; if (v < a) a = v; if (v > b) b = v; }
              if (a === Infinity) { pen = false; continue; }
              const x = X(i * this.dt); if (pen) c.lineTo(x, Y(a)); else c.moveTo(x, Y(a)); if (b !== a) c.lineTo(x, Y(b)); pen = true;
            }
            c.stroke();
          });
        }
        c.lineWidth = 1;
        for (const e of this.events) { if (e.kind === 'print' || e.t < t0 || e.t > t1) continue; const x = X(e.t); c.strokeStyle = e.kind === 'success' ? INK.good : e.kind === 'info' ? INK.hover : INK.bad; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); c.setLineDash([]); }
        const px = X(playhead); c.strokeStyle = INK.head; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, h); c.stroke();
        if (this.hover != null) { c.strokeStyle = INK.hover; c.lineWidth = 1; const hx = X(this.hover); c.beginPath(); c.moveTo(hx, 0); c.lineTo(hx, h); c.stroke(); }
      }
    });
  }
}
