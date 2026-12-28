// Rigid-body simulator. Every step it asks each part for its force, sums forces and torques, and integrates.
// Quadcopters, rockets and balloons all run through this same loop; only their part lists differ.
// Pure logic with no browser APIs, so it runs in a worker and under Node for the tests.
import { terrain, airState, Wind, rng, SEA_LEVEL } from './world.js';
import { AVIONICS_W, thrustCurve, powerCurve, massProperties, curveAt, machLift, rocketCd, chargePressure, envelopeState, sphereCd, R_GAS, M_AIR } from './parts.js';

export const G = 9.80665;
export const LOOP_DT = 0.004;     // the sketch's loop() runs at 250 Hz
export const USER_PLOTS = 8;
const UP = [0, 0, 1], SEAWATER = 1025;
const CUT_TEMP = 260;             // C, where a nylon line lets go

const eight = (n) => Array.from({ length: 8 }, (_, i) => `${n}${i}`);
const FIELDS = ['t', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'qw', 'qx', 'qy', 'qz', 'roll', 'pitch', 'yaw', 'tilt',
  ...eight('m'), ...eight('T'), 'wx', 'wy', 'wz', 'wind', 'baro', 'gx', 'gy', 'gz',
  'volts', 'watts', 'soc', 'temp', 'dist', 'hold', 'tz', 'crashed',
  'mass', 'airspeed', 'mach', 'accel', 'push', 'drag', 'rho', ...eight('s'), 'chute0', 'chute1', 'chute2', 'chute3', 'lit', 'solar', 'depth', 'balloon', 'over', 'ballast', 'valve', 'pump', 'wire',
  ...Array.from({ length: USER_PLOTS }, (_, i) => `u${i}`)];
export const F = Object.fromEntries(FIELDS.map((n, i) => [n, i]));
export const STRIDE = FIELDS.length;

/** Can this kind of craft take this job? */
export const suits = (job, kind) => !job.kind || [].concat(job.kind).includes(kind);
export const JOBS = {
  free: { name: 'Free flight', target: [0, 0, 10], limit: 2700, brief: 'No goal. Pick any weather, launch, and see what your code does.' },
  gusts: {
    kind: ['quad', 'custom'], name: 'Hold position in gusts', target: [12, 6, 10], radius: 2, hold: 30, limit: 120, weather: 'gusty',
    brief: 'Fly to the orange ring, 10 m up and 13 m from the pad, and stay within 2 m of its centre for 30 seconds without a break. You have 2 minutes. The wind averages 7 m/s with stronger gusts.',
  },
  dual: {
    kind: ['rocket', 'custom'], name: 'Dual deploy', target: [0, 0, 0], limit: 600, weather: 'breeze', apogee: 300, landing: 8, drift: 400,
    brief: 'Climb past 300 m. Fire the drogue near the peak and the main low down, so the rocket lands slower than 8 m/s and within 400 m of the pad. The motor lights by itself after 2 seconds.',
  },
  float: {
    kind: ['balloon', 'custom'], name: 'Float, then cut away', target: [0, 0, 2500], band: 50, hold: 120, limit: 5400, weather: 'breeze', landing: 8,
    brief: 'Hold 2500 m, give or take 50 m, for 2 minutes using the pump and valve. Then heat the burn wire to cut the balloon loose and parachute down slower than 8 m/s. Speed up time: the climb takes a while.',
  },
  gates: {
    kind: 'custom', name: 'Fly the gates', course: [[90, 0, 30], [90, 100, 30], [-90, 100, 30], [-90, -100, 30], [90, -100, 30], [90, 0, 30]], radius: 14, limit: 420, weather: 'breeze', lost: 700,
    brief: 'Pass through six gates around the island, 30 m up, in order. job::target() always holds the next one. You have 7 minutes.',
  },
  harbour: {
    kind: 'custom', name: 'Harbour course', course: [[190, 0, 0], [190, 60, 0], [130, 60, 0], [130, 0, 0]], radius: 4, limit: 600, weather: 'breeze', water: true, lost: 500,
    brief: 'Steer around four buoys, passing within 4 m of each. job::target() holds the next one. Launch in the sea.',
  },
  dive: {
    kind: 'custom', name: 'Dive and hold', target: [130, 0, -3], band: 0.4, hold: 60, limit: 900, weather: 'calm', water: true,
    brief: 'Dive to 3 m and stay within 40 cm of that depth for a minute. water::depth() reads your depth. Launch in the sea.',
  },
  sun: {
    kind: 'custom', name: 'Stay up on sunlight', target: [0, 0, 60], limit: 1500, weather: 'calm', soc: 0.5, stay: 1200, floor: 20,
    brief: 'Start with half a battery. Stay above 20 m for 20 minutes and finish with more charge than you started with.',
  },
};

const OCV = [[0, 3.2], [0.05, 3.5], [0.1, 3.62], [0.2, 3.71], [0.5, 3.83], [0.8, 4.0], [1, 4.2]];
function cellVoltage(soc) {
  if (soc <= 0) return Math.max(0, 3.2 + soc * 40);
  for (let i = 1; i < OCV.length; i++) if (soc <= OCV[i][0]) { const [a, va] = OCV[i - 1], [b, vb] = OCV[i]; return va + (vb - va) * (soc - a) / (b - a); }
  return 4.2;
}
for (const j of Object.values(JOBS)) j.target ??= j.course[0];
const SUN = (([x, y, z]) => { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; })([46, -26, 34]); // the same low sun the 3D view draws
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class Sim {
  constructor({ craft, weather, job = 'free', seed = 1 }) {
    craft = this.craft = structuredClone(craft); // parts change mass in flight
    this.env = { ...weather }; this.job = JOBS[job]; this.target = this.job.target; this.gate = 0; this.jobId = job; this.dt = craft.physDt;
    this.t = 0; this.tick = 0; this.parts = craft.parts;
    const of = (type) => this.parts.filter((p) => p.type === type);
    this.rotors = of('rotor'); this.bodies = this.parts.filter((p) => p.cda); this.fins = of('fin'); this.servos = of('servo'); this.chutes = of('chute'); this.charges = of('charge');
    this.srms = of('srm').map((m) => Object.assign(m, { t0: null, used: 0 })); this.surfaces = of('surface'); this.noses = craft.kind === 'custom' ? of('nose') : []; this.thrusters = of('thruster'); this.solar = of('solar'); [this.tank] = of('tank');
    this.wet = this.parts.filter((p) => p.vol || p.cda); this.servoOn = new Map(this.servos.map((v) => [v.index, v]));
    this.outputs = new Map([...this.rotors.map((r) => [r.index, 0]), ...this.thrusters.map((r) => [r.index, -1])]); [this.envelope] = of('envelope'); [this.wire] = of('burnwire'); [this.valve] = of('valve'); [this.pump] = of('pump');
    this.mass = craft.mass; this.com = craft.com; this.setInertia(craft.I, craft.P);
    this.q = [1, 0, 0, 0]; this.v = [0, 0, 0]; this.w = [0, 0, 0];
    this.contacts = craft.contacts; this.placeContacts();
    this.low = -Math.min(...this.contacts.map((c) => c.r[2])); // centre of mass height when standing on the pad
    this.p = [0, 0, this.low];
    if (craft.rail) { // the rail leans into the wind
      const az = this.env.from * Math.PI / 180, h = craft.rail.tilt / 2, ax = [-Math.cos(az), Math.sin(az)];
      this.q = [Math.cos(h), ax[0] * Math.sin(h), ax[1] * Math.sin(h), 0];
      this.rail = { s: 0, v: 0, on: true };
    }
    if (craft.hold) this.held = true;
    this.origin = [0, 0];
    const L = craft.launch; // custom craft choose how they start
    if (L?.mode === 'throw') { const yaw = Math.PI / 2 - this.env.from * Math.PI / 180; this.q = [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)]; this.p[2] += 1.7; this.throwSpeed = L.speed; }
    if (L?.mode === 'water') { this.p = [130, 0, SEA_LEVEL + 0.02]; this.low = SEA_LEVEL; this.origin = [130, 0]; this.afloat = true; }

    this.duty = Array(8).fill(0); this.sunW = 0; this.water = 0; this.rw = this.rotors.map(() => 0); this.im = this.rotors.map(() => 0); this.thrust = this.rotors.map(() => 0);
    this.motorTemp = this.rotors.map(() => this.env.temp); this.motorDead = this.rotors.map(() => false);
    this.servoCmd = Array(8).fill(0); this.servoPos = Array(8).fill(0); this.valveCmd = 0; this.pumpCmd = 0; this.wireOn = false; this.wireTemp = this.env.temp; this.cutTime = 0;
    for (const c of this.chutes) Object.assign(c, { open: 0, out: false, torn: false });
    for (const c of this.charges) c.fired = false;
    this.push = 0; this.wash = 0; this.dragN = 0; this.buffet = [0, 0, 0];
    this.soc = this.job.soc ?? 1; this.volts = craft.battery.cells * cellVoltage(this.soc); this.amps = 0;
    this.crashed = false; this.done = false; this.endAt = Infinity; this.outcome = null; this.holdTime = 0; this.bestHold = 0; this.peak = 0; this.flown = false; this.landed = null;
    this.events = []; this.noted = new Set(); this.ran = false; this.away = 0;
    const rand = this.rand = rng(seed);
    this.wind = new Wind(rng(seed + 77)); this.wake = rng(seed + 990);
    this.misalign = [(this.wake() - 0.5) * 0.006, (this.wake() - 0.5) * 0.006]; // no real motor pushes perfectly straight
    this.air = airState(this.env, 0); this.airspeed = 0; this.gload = 1;
    this.specific = this.rot().slice(6).map((c) => c * G);
    const q = craft.sensors.q, n3 = (s) => [rand.normal() * s, rand.normal() * s, rand.normal() * s];
    this.sens = { gyro: [0, 0, 0], accel: [0, 0, G], baro: 0, heading: 0, gpsP: [0, 0, 0], gpsV: [0, 0, 0], gpsCount: 0, volts: this.volts, amps: 0, pressure: this.air.p, temp: this.env.temp, over: 0, pitot: 0, depth: 0 };
    this.bias = { gyro: n3(0.006 * q), accel: n3(0.08 * q), heading: rand.normal() * 0.03 * q, baro: 0, gps: [0, 0, 0] };
    this.gpsNext = null;
    this.plots = new Float32Array(USER_PLOTS).fill(NaN); this.plotNames = [];
    this.updateSensors();
  }

  event(kind, text) { this.events.push({ t: this.t, kind, text }); }
  get height() { return this.p[2] - this.low; }

  rot() {
    const [w, x, y, z] = this.q;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  }

  placeContacts() { for (const c of [...this.contacts, ...this.parts.filter((p) => p.attach || p.cp)]) { const at = c.attach ?? c.cp ?? c.pos; c[c.pos && !c.attach && !c.cp ? 'r' : 'at'] = at.map((v, k) => v - this.com[k]); } }

  /** Full inertia tensor and its inverse. */
  setInertia([a, b, c], [d, e, f]) {
    d = -d; e = -e; f = -f; const A = b * c - f * f, B = e * f - d * c, C = d * f - b * e, det = a * A + d * B + e * C;
    this.I = [a, b, c]; this.J = [d, e, f]; this.inv = [A, a * c - e * e, a * b - d * d, B, C, d * e - a * f].map((v) => v / det);
  }

  /** Recompute mass, balance and inertia after a part gained or lost mass. The body itself doesn't jump when the balance point moves. */
  reweigh() {
    const old = this.com, m = massProperties(this.parts), R = this.rot(), d = m.com.map((c, k) => c - old[k]);
    for (let k = 0; k < 3; k++) this.p[k] += R[k * 3] * d[0] + R[k * 3 + 1] * d[1] + R[k * 3 + 2] * d[2];
    this.mass = m.mass; this.com = m.com; this.setInertia(m.I, m.P); this.placeContacts();
  }

  /** What probably went wrong, in terms of the code or the build. */
  advice() {
    const kind = this.craft.kind, job = this.job, out = (ch) => this.charges.find((c) => c.channel === ch)?.fired;
    if (kind === 'quad') {
      if (this.peak < 1) return this.ran ? 'It never left the ground. Raise the throttle above craft::hoverThrottle().' : 'It never left the ground, because your code never sets the motors. Call motors::mix() or motors::setAll() in loop().';
      if (this.flat) return 'The battery ran out. Fit a bigger one, or finish sooner.';
      if (job.radius && this.away > 0) return this.away > 1 ? 'It drove itself away from the ring, faster than the wind could push it. A lean angle probably has the wrong sign: +pitch moves it forward (+x at yaw 0), +roll moves it right (-y at yaw 0).' : 'The wind carried it away. Compare gps::position() with job::target() and lean towards the target.';
      if (this.crashed && this.peak > 3) return 'Look at the lean and motor graphs just before the crash. If it flipped, a roll or pitch sign may be reversed, or the gains may be too high.';
      if (job.radius) return this.bestHold > 0 ? 'It reached the ring but did not stay. Less overshoot helps: try a lower approach speed or a stronger response to speed error.' : 'It never reached the ring. Compare gps::position() with job::target().';
    }
    if (kind === 'rocket' && this.crashed) {
      if (this.chutes.some((c) => c.torn)) return 'A parachute was destroyed. Open it nearer the peak, when the rocket is slowest, or use a stronger one or a smaller charge.';
      if (!out(0) && !out(1)) return 'No parachute was fired. Watch baro::altitude(), and when it stops rising call pyro::fire(0), then pyro::fire(1) lower down.';
      if (!out(1)) return 'The main parachute never fired. Call pyro::fire(1) when baro::altitude() drops below about 120 m.';
      return 'The parachutes were fired but did not slow it enough. Fire them higher, use bigger ones, or check the charge pressure in the Build tab.';
    }
    if (kind === 'custom') {
      if (this.outputs.size && !this.ran && !this.tank) return 'Your code never ran a motor. Call motors::set(output, power) in loop().';
      if (this.crashed && this.surfaces.some((x) => x.level) && this.peak < 15) return 'It came straight down. Check the stall speed and pitch stability in the Build tab, and that a positive elevator flap pushes the nose down.';
      if (this.crashed && this.chutes.length && !this.chutes.some((c) => c.out)) return 'The parachute never opened. Call pyro::fire() with its channel.';
      if (job.course) return `It passed ${this.gate} of ${job.course.length} gates. Steer by the angle to job::target(): atan2(target.y - pos.y, target.x - pos.x).`;
      if (job.band && !this.envelope && !this.held30) return 'It never held the height or depth long enough.';
    }
    if (kind === 'balloon' && job.band && !this.held30) return 'It never held the height long enough. Pump air in to sink, and open the valve to rise.';
    if (kind === 'balloon' && job.band && this.envelope) return 'The balloon was never cut loose. Call burnwire::heat(true) once the hold is done.';
    return '';
  }

  crash(text) {
    if (this.crashed) return;
    this.crashed = true; this.motorDead.fill(true);
    this.event('crash', text); this.finish('failed', text, 3);
  }
  finish(result, text, after = 2) { if (this.outcome) return; this.outcome = { result, text, hint: result === 'success' ? '' : this.advice() }; this.endAt = Math.min(this.endAt, this.t + after); }

  // ---- Things the sketch can switch
  /** Tell the pilot, once, when the sketch switches something this craft doesn't carry. */
  missing(what) { if (!this.noted.has(what)) { this.noted.add(what); this.event('fail', `Your code uses ${what}, but this craft has none fitted`); } }
  setMotor(i, value) {
    if (!this.outputs.has(i)) { if (value) this.missing(this.outputs.size ? `motor output ${i}` : 'motors (quadcopter code?)'); return; }
    this.ran = true; this.duty[i] = Number.isFinite(value) ? clamp(value, this.outputs.get(i), 1) : 0;
  }
  /** kind 0: fire pyro channel, 1: servo angle in degrees, 2: valve 0..1, 3: pump 0..1, 4: burn wire on/off */
  actuate(kind, index, value) {
    if (!Number.isFinite(value)) return;
    const has = [this.charges.some((c) => c.channel === index) || this.srms.some((m) => m.ign === index), this.servoOn.has(index), this.valve, this.pump || this.tank, this.wire][kind];
    if (!has) { if (value) this.missing([`ejection charge ${index}`, `servo output ${index}`, 'a valve', 'a pump', 'a burn wire'][kind]); return; }
    if (kind === 0) this.fire(index);
    else if (kind === 1 && index >= 0 && index < 8) this.servoCmd[index] = clamp(value, ...(this.craft.kind === 'custom' ? [-30, 30] : [-15, 15]));
    else if (kind === 2) this.valveCmd = clamp(value, 0, 1);
    else if (kind === 3) this.pumpCmd = clamp(value, this.tank ? -1 : 0, 1);
    else if (kind === 4) this.wireOn = value > 0;
  }
  fire(channel) {
    if (this.volts < 3) return;
    for (const m of this.srms) if (m.ign === channel) this.light(m);
    for (const q of this.charges) {
      if (q.channel !== channel || q.fired) continue;
      q.fired = true; q.mass = 0.004;
      const c = this.chutes.find((x) => x.channel === channel && !x.out && !x.stuck), kPa = chargePressure(q.grams, q.volume) / 1000, name = this.craft.kind === 'rocket' ? (channel ? 'Main' : 'Drogue') : this.craft.kind === 'quad' ? 'Rescue' : `Channel ${channel}`;
      if (!c) continue;
      if (kPa < 55) { c.stuck = true; this.event('fail', `${name} charge fired but ${Math.round(kPa)} kPa was too little: the parachute is stuck inside`); }
      else { c.out = true; if (kPa > 415) c.torn = true; this.event(c.torn ? 'fail' : 'info', c.torn ? `${name} charge was far too big (${Math.round(kPa)} kPa) and burned the parachute` : `${name} parachute out at ${Math.round(this.height)} m, ${Math.round(this.airspeed)} m/s`); }
      this.stale = true;
    }
  }
  light(m) { if (m.t0 === null) { m.t0 = this.t; this.event('info', `Ignition: ${m.name}`); } }

  // ---- Electrical: motors, servos, valve, pump and burn wire share one battery
  battery(dt) {
    const b = this.craft.battery, cold = Math.max(0, 20 - this.env.temp), Rb = b.R * (1 + 0.03 * cold), ocv = b.cells * cellVoltage(this.soc);
    // Solve bus voltage together with the motor currents; stepping them separately is unstable at high throttle.
    let num = ocv, den = 1;
    this.rotors.forEach((r, i) => { const d = this.duty[r.index]; if (d > 0 && !this.motorDead[i]) { num += Rb * d * this.rw[i] * r.Kt / r.R; den += Rb * d * d / r.R; } });
    const heating = this.wireOn && this.wire && !this.wire.gone; if (heating) den += Rb / this.wire.ohms;
    const V = Math.min(num / den, ocv);
    let watts = AVIONICS_W;
    if (this.valve) watts += this.valveCmd * this.valve.watts;
    if (this.pump) watts += this.pumpCmd * this.pump.watts;
    if (this.tank) watts += Math.abs(this.pumpCmd) * 15;
    for (const h of this.thrusters) watts += this.flat ? 0 : 350 * Math.abs(this.duty[h.index]) ** 3 * (this.volts / 16) ** 3 * (this.water ? 1 : 0.1);
    watts -= this.sunW;
    this.servos.forEach((s) => { watts += 0.05 + (Math.abs(this.servoCmd[s.index] - this.servoPos[s.index]) > 0.3 ? s.watts : 0); });
    let bus = watts / Math.max(V, 1);
    this.rotors.forEach((r, i) => {
      const d = this.duty[r.index];
      if (d <= 0 || this.motorDead[i]) { this.im[i] = 0; return; }
      bus += d * (this.im[i] = clamp((d * V - this.rw[i] * r.Kt) / r.R, -r.Imax * 0.5, r.Imax));
    });
    if (this.wire && !this.wire.gone) { // thin wire heats in a blink: solve each step exactly instead of stepping through it
      const w = this.wire, P = heating ? V * V / w.ohms : 0, area = Math.PI * w.d * w.len, h = 300 * (this.air.rho / 1.225) ** 0.3, Ta = this.air.T - 273.15;
      const goal = Ta + P / (area * h), rate = area * h / (Math.PI / 4 * w.d ** 2 * w.len * 8400 * 450);
      this.wireTemp = goal + (this.wireTemp - goal) * Math.exp(-rate * dt);
      if (heating) bus += V / w.ohms;
      if (this.wireTemp > CUT_TEMP && this.envelope && !this.held) { this.cutTime += dt; if (this.cutTime > 0.3) this.release(`Burn wire cut the line at ${Math.round(this.height)} m`); }
      if (this.wireTemp > 1400) { w.gone = true; this.event('fail', 'The burn wire melted. Too much current: use a longer or thinner wire'); }
    }
    this.amps = this.sunW && this.soc < 1 ? bus : Math.max(bus, 0); this.volts = clamp(ocv - this.amps * Rb, 0, b.cells * 4.2);
    this.soc -= this.amps * dt / (b.ah * 3600 * (1 - 0.007 * cold)); if (this.soc > 1) this.soc = 1;
    if (this.soc < 0.05 && this.volts < b.cells * 2.8 && !this.flat) { this.flat = true; this.motorDead.fill(true); this.event('fail', this.outputs.size ? 'Battery empty: motors cut out' : 'Battery empty: the flight computer is off'); }
  }

  /** The balloon is gone (cut or burst). The parachute above the payload fills by itself. */
  release(text, kind = 'info') {
    this.event(kind, text); this.parts = this.parts.filter((p) => p !== this.envelope); this.envelope = null; this.craft.parts = this.parts;
    for (const c of this.chutes) if (c.auto) c.out = true;
    this.stale = true;
  }

  // ---- Slow part changes, once per control period
  updateParts(dt) {
    for (const m of this.srms) {
      if (m.ign < 0 && this.t >= 2) this.light(m);
      if (m.t0 === null || m.spent) continue;
      m.mass = m.dry + m.propellant * Math.max(0, 1 - m.used / m.impulse); this.stale = true;
      if (this.t - m.t0 > m.curve.at(-1)[0]) { m.spent = true; m.mass = m.dry; this.event('info', `Burnout at ${Math.round(this.height)} m, ${Math.round(Math.hypot(...this.v))} m/s`); }
    }
    if (this.solar.length) { const R = this.rot(), sun = SUN[0] * R[2] + SUN[1] * R[5] + SUN[2] * R[8]; this.sunW = this.solar.reduce((a, p) => a + p.watts, 0) * (this.env.sun ?? 800) / 1000 * Math.max(0, sun) * (this.p[2] < SEA_LEVEL ? 0.3 : 1); }
    if (this.tank && this.pumpCmd && !this.flat && (this.water || this.pumpCmd < 0)) { this.tank.water = clamp(this.tank.water + this.pumpCmd * 0.05 * dt, 0, this.tank.litres); this.tank.mass = this.tank.shell + this.tank.water * 1.025; this.stale = true; }
    this.servoOn.forEach((s, i) => { this.servoPos[i] += clamp(this.servoCmd[i] - this.servoPos[i], -s.rate * dt, s.rate * dt); });
    const e = this.envelope;
    if (e) {
      const st = this.gasState = envelopeState(e, this.air), power = !this.flat;
      if (this.pump && power && this.pumpCmd > 0) e.airMass += this.pumpCmd * this.pump.flow * Math.max(0, 1 - st.over / this.pump.head) * this.air.rho * dt;
      if (this.valve && power && this.valveCmd > 0) { // orifice flow; a latex balloon's skin squeezes its gas at about 300 Pa
        const latex = e.kind === 'latex', dp = latex ? 300 : st.over, rho = latex ? this.air.p * e.M / (R_GAS * this.air.T) : (this.air.p + dp) * M_AIR / (R_GAS * this.air.T);
        const out = 0.6 * Math.PI / 4 * this.valve.orifice ** 2 * Math.sqrt(2 * dp * rho) * this.valveCmd * dt;
        if (latex) e.gasMass = Math.max(0, e.gasMass - out); else e.airMass = Math.max(0, e.airMass - out);
      }
      e.mass = e.film + e.gasMass + e.airMass; e.V = st.V; e.D = st.D; e.over = st.over;
      this.stale = true;
      if (e.kind === 'latex' ? st.full >= 1 : st.over > e.limit) this.release(e.kind === 'latex' ? `The balloon burst at ${Math.round(this.height)} m` : `The envelope burst: ${Math.round(st.over / 1000)} kPa was more than it can hold`, e.kind === 'latex' ? 'info' : 'fail');
      if (this.held && this.t >= this.craft.hold) { this.held = false; this.event('info', 'Ground crew let go'); }
    }
    if (this.stale) { this.stale = false; this.reweigh(); }
  }

  step(dt) {
    const { p, v, w } = this, R = this.rot(), rho = this.air.rho, wind = this.wind.v;
    const ground = Math.max(terrain(p[0], p[1]), this.craft.floats ? SEA_LEVEL : -Infinity);
    const toBody = (a) => [R[0] * a[0] + R[3] * a[1] + R[6] * a[2], R[1] * a[0] + R[4] * a[1] + R[7] * a[2], R[2] * a[0] + R[5] * a[1] + R[8] * a[2]];
    const toWorld = (a) => [R[0] * a[0] + R[1] * a[1] + R[2] * a[2], R[3] * a[0] + R[4] * a[1] + R[5] * a[2], R[6] * a[0] + R[7] * a[1] + R[8] * a[2]];
    const rel = [v[0] - wind[0], v[1] - wind[1], v[2] - wind[2]], air = toBody(rel), speed = this.airspeed = Math.hypot(...rel);
    const force = [0, 0, 0], torque = [0, 0, 0];
    const apply = (r, fx, fy, fz) => {
      force[0] += fx; force[1] += fy; force[2] += fz;
      torque[0] += r[1] * fz - r[2] * fy; torque[1] += r[2] * fx - r[0] * fz; torque[2] += r[0] * fy - r[1] * fx;
    };
    const airAt = (r) => [air[0] + w[1] * r[2] - w[2] * r[1], air[1] + w[2] * r[0] - w[0] * r[2], air[2] + w[0] * r[1] - w[1] * r[0]];
    this.battery(dt);

    // Blunt parts: quadratic drag on each axis
    const mach = speed / this.air.sound, wave = mach < 0.8 ? 1 : 1 + 1.5 * Math.min(1, (mach - 0.8) / 0.3); // drag jumps near the speed of sound
    for (const b of this.bodies) {
      const a = airAt(b.r), s = -0.5 * rho * Math.hypot(a[0], a[1], a[2]) * wave;
      apply(b.r, s * b.cda[0] * a[0], s * b.cda[1] * a[1], s * b.cda[2] * a[2]);
    }
    this.dragN = Math.hypot(...force);

    const spinH = [0, 0, 0];
    if (this.rotors.length) this.spinRotors(spinH, dt, R, airAt, apply, torque, ground);
    if (this.srms.length) this.burn(dt, apply);
    if (this.craft.aero) this.rocketForces(airAt, apply, speed);
    if (this.surfaces.length || this.noses.length) this.wings(airAt, apply, speed);

    // Turbulent wake: the drag force flickers sideways as eddies peel off
    const flick = 0.15 * this.dragN; force[0] += this.buffet[0] * flick; force[1] += this.buffet[1] * flick; force[2] += this.buffet[2] * flick;

    for (const c of this.chutes) if (c.out && !this.landed) {
      c.open = Math.min(1, c.open + Math.max(speed, 0.5) / (8 * c.D) * dt); // fills over about 8 diameters of travel
      const area = c.Cd * Math.PI * c.D ** 2 / 4 * c.open ** 2 * (c.torn ? 0.12 : 1), r = c.at ?? c.r, a = airAt(r), s = Math.hypot(...a);
      const k = Math.min(0.5 * rho * area * s, this.mass / dt * 0.2);
      if (k * s > c.strength && !c.torn) { c.torn = true; this.event('fail', `A parachute tore at ${Math.round(s)} m/s: it opened too fast`); }
      apply(r, -k * a[0], -k * a[1], -k * a[2]);
    }

    // Balloon: buoyancy and drag up top, felt by the payload through the line
    let carried = this.mass;
    if (this.envelope?.V) {
      const e = this.envelope, A = Math.PI * e.D ** 2 / 4, Cd = sphereCd(rho * speed * e.D / this.air.mu), k = -0.5 * rho * Cd * A * speed;
      const pull = [k * rel[0], k * rel[1], k * rel[2] + rho * e.V * G], line = toBody([pull[0], pull[1], pull[2] - e.mass * G]), r = e.at, all = toBody(pull);
      force[0] += all[0]; force[1] += all[1]; force[2] += all[2];
      torque[0] += r[1] * line[2] - r[2] * line[1]; torque[1] += r[2] * line[0] - r[0] * line[2]; torque[2] += r[0] * line[1] - r[1] * line[0];
      carried += 0.5 * rho * e.V; // air that has to move out of the way
      this.dragN = Math.abs(k) * speed;
      for (let i = 0; i < 3; i++) torque[i] -= w[i] * this.I[i] * 0.8; // the line and wind damp the swing
    }

    if (this.rail?.on || this.held) { this.hold(dt, force, R); return; }

    this.water = 0;
    if (this.craft.kind === 'custom' && p[2] < SEA_LEVEL + this.craft.viewSize) this.swim(dt, R, toBody, apply, torque);
    if (p[2] - ground < 1 + this.craft.viewSize * 1.5) this.touch(R, toBody, toWorld, apply);
    if (p[2] < SEA_LEVEL && !this.craft.floats && !this.craft.hasFloat && !this.afloat) {
      this.crash('Lost at sea: this craft does not float');
      const b = toBody(v); for (let k = 0; k < 3; k++) force[k] -= this.mass * 6 * b[k];
    }

    // Gyroscopic torque from spinning props: -(w x H)
    torque[0] -= w[1] * spinH[2] - w[2] * spinH[1]; torque[1] -= w[2] * spinH[0] - w[0] * spinH[2]; torque[2] -= w[0] * spinH[1] - w[1] * spinH[0];

    // Integrate (semi-implicit Euler)
    const m = this.mass, fw = toWorld(force), I = this.I;
    const acc = [fw[0] / carried, fw[1] / carried, (fw[2] - m * G) / carried];
    for (let k = 0; k < 3; k++) { v[k] += acc[k] * dt; p[k] += v[k] * dt; }
    this.specific = toBody([acc[0], acc[1], acc[2] + G]);
    const J = this.J, N = this.inv, L = [I[0] * w[0] + J[0] * w[1] + J[1] * w[2], J[0] * w[0] + I[1] * w[1] + J[2] * w[2], J[1] * w[0] + J[2] * w[1] + I[2] * w[2]];
    const M = [torque[0] - (w[1] * L[2] - w[2] * L[1]), torque[1] - (w[2] * L[0] - w[0] * L[2]), torque[2] - (w[0] * L[1] - w[1] * L[0])];
    const dw = [N[0] * M[0] + N[3] * M[1] + N[4] * M[2], N[3] * M[0] + N[1] * M[1] + N[5] * M[2], N[4] * M[0] + N[5] * M[1] + N[2] * M[2]];
    for (let k = 0; k < 3; k++) w[k] = clamp(w[k] + dw[k] * dt, -200, 200);
    const [qw, qx, qy, qz] = this.q, h = dt / 2;
    const q = [qw - h * (qx * w[0] + qy * w[1] + qz * w[2]), qx + h * (qw * w[0] + qy * w[2] - qz * w[1]),
      qy + h * (qw * w[1] - qx * w[2] + qz * w[0]), qz + h * (qw * w[2] + qx * w[1] - qy * w[0])];
    const s = 1 / Math.hypot(...q);
    this.q = q.map((c) => c * s);
    this.t += dt;
  }

  /** Held by the launch rail or the ground crew: only motion along the rail, no rotation. */
  hold(dt, force, R) {
    const u = [R[2], R[5], R[8]];
    let a = 0;
    if (this.rail) {
      const r = this.rail; a = force[2] / this.mass - G * u[2];
      if (r.s <= 0 && a < 0) a = 0;
      r.v += a * dt; r.s += r.v * dt;
      for (let k = 0; k < 3; k++) { this.v[k] = u[k] * r.v; this.p[k] += this.v[k] * dt; }
      if (r.s > this.craft.rail.length) { r.on = false; this.event(r.v < 14 ? 'fail' : 'info', `Left the rail at ${r.v.toFixed(0)} m/s${r.v < 14 ? ': slow, so the fins have little grip' : ''}`); }
      if (this.srms.length && this.srms.every((m) => m.spent) && r.on) { this.event('fail', 'The motor could not lift the rocket'); this.finish('failed', 'The motor could not lift the rocket', 1); }
    }
    if (this.held && this.throwSpeed && this.t >= this.craft.hold) { this.held = false; const s = this.throwSpeed; this.v = [R[0] * s, R[3] * s, R[6] * s + s * 0.1]; this.event('info', `Thrown at ${s} m/s`); }
    this.specific = [R[6] * G, R[7] * G, R[8] * G + a];
    this.t += dt;
  }

  spinRotors(spinH, dt, R, airAt, apply, torque, ground) {
    const { rho } = this.air;
    this.rotors.forEach((r, i) => {
      const a = airAt(r.r), n = Math.max(this.rw[i] / (2 * Math.PI), 0), u = r.dir ?? UP, along = a[0] * u[0] + a[1] * u[1] + a[2] * u[2];
      let T = 0, Q = 0;
      if (n > 1) {
        const x = clamp(along / (n * r.D), -0.4, 1.3 * r.J0) / r.J0;
        T = r.Ct0 * thrustCurve(x) * rho * n * n * r.D ** 4;
        Q = r.Cp0 * powerCurve(x) * rho * n * n * r.D ** 5 / (2 * Math.PI);
        // Ground effect (Cheeseman & Bennett), only when level and close to the ground.
        const h = this.p[2] + R[6] * r.r[0] + R[7] * r.r[1] + R[8] * r.r[2] - ground;
        if (u[2] > 0 && R[8] > 0.8 && h < 2 * r.D) T *= 1 / (1 - Math.min(0.3, (r.D / 8 / Math.max(h, 0.05)) ** 2));
      }
      // Blade flapping and induced drag, lumped as a sideways force proportional to thrust and airspeed.
      // 0.03 s/m puts the total in the 0.24-0.54 1/s measured on a real quadcopter by Faessler et al., arXiv:1712.02402.
      const k = -0.03 * Math.max(T, 0), I = this.im[i], push = I * r.Kt;
      apply(r.r, k * (a[0] - along * u[0]) + T * u[0], k * (a[1] - along * u[1]) + T * u[1], k * (a[2] - along * u[2]) + T * u[2]);
      this.rw[i] = Math.max(0, this.rw[i] + (push - Q - (this.rw[i] > 1 ? r.I0 * r.Kt : 0)) / r.J * dt);
      const h = r.spin * r.J * this.rw[i]; for (let c = 0; c < 3; c++) { torque[c] -= r.spin * push * u[c]; spinH[c] += h * u[c]; }
      this.thrust[i] = T;
      const cooling = 0.35 + 0.02 * n * r.D; // W/K, rising with the airflow from the prop
      this.motorTemp[i] += (I * I * r.R + (I ? r.I0 * this.volts * 0.5 : 0) - cooling * (this.motorTemp[i] - this.env.temp)) / r.heatCap * dt;
      if (this.motorTemp[i] > 140 && !this.motorDead[i]) { this.motorDead[i] = true; this.event('fail', `Motor ${i} overheated and burned out`); }
    });
  }

  burn(dt, apply) {
    this.push = 0;
    for (const m of this.srms) {
      if (m.t0 === null || m.spent) continue;
      const T = curveAt(m.curve, this.t - m.t0), [a, b] = this.misalign, u = m.dir, h = (m.len ?? m.size[2]) / 2; m.used += T * dt; this.push += T;
      const at = m.r.map((v, k) => v - u[k] * h); // pushes at the nozzle
      if (T) apply(at, u[0] ? T : T * a, T * b, u[2] ? T : T * a);
    }
  }

  /** Wings, tails and fins one panel at a time: lift, stall, drag and control flaps come from the air each panel meets. */
  wings(airAt, apply, speed) {
    const { rho, sound } = this.air, lift = machLift(speed / sound); let mainCL = 0, mainA = 0;
    for (const s of this.surfaces) {
      const a = airAt(s.at), vf = a[0] * s.f[0] + a[1] * s.f[1] + a[2] * s.f[2], vn = a[0] * s.n[0] + a[1] * s.n[1] + a[2] * s.n[2], V = Math.hypot(vf, vn);
      if (V < 0.3) continue;
      const q = 0.5 * rho * V * V, servo = this.servoOn.get(s.index); let flap = servo ? this.servoPos[s.index] * Math.PI / 180 : 0;
      if (flap) { const hinge = q * s.area * 0.25 * s.chord * 0.25 * Math.abs(flap) * 1.5; if (hinge > servo.torque) flap *= servo.torque / hinge; }
      const alpha = Math.atan2(-vn, vf) + s.inc - (s.tail && vf > 0 ? this.wash : 0), eff = alpha + 0.5 * flap + (s.flat ? 0 : 0.05), t = Math.abs(eff);
      const grip = t < 0.24 ? 1 : t > 0.42 ? 0 : (0.42 - t) / 0.18, sin = Math.sin(eff), cos = Math.cos(eff); // attached flow gives way to stall between 14 and 24 degrees
      const attached = s.slope * lift * eff, CL = grip * attached + (1 - grip) * 2 * sin * cos * 0.9, CD = 0.014 + 0.03 * flap * flap + grip * Math.min(1, attached * attached / (Math.PI * s.AR * 0.8)) + (1 - grip) * 1.9 * sin * sin + (speed > 0.8 * sound ? 0.03 : 0);
      const L = q * s.area * CL / V, D = q * s.area * CD / V, Ff = -vn * L - vf * D, Fn = vf * L - vn * D;
      apply(s.at, Ff * s.f[0] + Fn * s.n[0], Ff * s.f[1] + Fn * s.n[1], Ff * s.f[2] + Fn * s.n[2]);
      if (!s.flat && grip) { const M = -0.05 * grip * q * s.area * s.chord; const c = 0.1, F = M / (2 * c); apply(s.at.map((v, k) => v + s.f[k] * c), F * s.n[0], F * s.n[1], F * s.n[2]); apply(s.at.map((v, k) => v - s.f[k] * c), -F * s.n[0], -F * s.n[1], -F * s.n[2]); } // curved wings pitch nose-down
      if (s.level && !s.tail && vf > 0) { mainCL += grip * attached * s.area; mainA += s.area * s.AR; }
      this.dragN += q * s.area * CD;
    }
    this.wash = mainA ? 2 * mainCL / (Math.PI * mainA) : 0; // the wing pushes air down onto the tail
    for (const n of this.noses) { const a = airAt(n.at), along = a[0] * n.dir[0] + a[2] * n.dir[2]; if (along > 0) { const k = -0.5 * rho * n.A * 2 * lift * along; apply(n.at, n.dir[0] ? 0 : k * a[0], k * a[1], n.dir[2] ? 0 : k * a[2]); } }
  }

  /** Sea water: buoyancy, drag against the current, and underwater thrusters. */
  swim(dt, R, toBody, apply, torque) {
    const a = this.env.from * Math.PI / 180, c = this.env.current ?? 0, { p, v, w } = this, up = [R[6], R[7], R[8]], rel = toBody([v[0] + Math.sin(a) * c, v[1] + Math.cos(a) * c, v[2]]); let wet = 0, all = 0;
    const under = (r, h) => clamp((SEA_LEVEL - (p[2] + R[6] * r[0] + R[7] * r[1] + R[8] * r[2])) / h + 0.5, 0, 1), cap = this.mass / dt * 0.02;
    for (const q of this.wet) {
      if (q.hidden) continue;
      const long = q.type === 'tube' || q.type === 'foam' ? 5 : 1, axis = q.size[0] > q.size[2] ? 0 : 2; // long floats are sampled along their length, so they trim level
      for (let i = 0; i < long; i++) {
        const r = [...q.r]; r[axis] += ((i + 0.5) / long - 0.5) * q.size[axis];
        const h = Math.max(0.01, Math.abs(R[6]) * q.size[0] / (axis === 0 ? long : 1) + Math.abs(R[7]) * q.size[1] + Math.abs(R[8]) * q.size[2] / (axis === 2 ? long : 1)), f = under(r, h); all += q.vol ?? 0; if (!f) continue;
        if (q.vol) { const B = SEAWATER * G * q.vol / long * f; wet += q.vol * f; apply(r, B * up[0], B * up[1], B * up[2]); }
        if (q.cda) { const u = [rel[0] + w[1] * r[2] - w[2] * r[1], rel[1] + w[2] * r[0] - w[0] * r[2], rel[2] + w[0] * r[1] - w[1] * r[0]], s = Math.hypot(...u), k = q.cda.map((A) => -Math.min(0.5 * SEAWATER * A * f / long * s, cap)); apply(r, k[0] * u[0], k[1] * u[1], k[2] * u[2]); }
      }
    }
    for (const s of this.surfaces) { const f = under(s.at, 0.02 + s.thick); if (f) { const u = [rel[0] + w[1] * s.at[2] - w[2] * s.at[1], rel[1] + w[2] * s.at[0] - w[0] * s.at[2], rel[2] + w[0] * s.at[1] - w[1] * s.at[0]], n = u[0] * s.n[0] + u[1] * s.n[1] + u[2] * s.n[2], k = -Math.min(0.5 * SEAWATER * s.area * 2 * f * Math.hypot(...u), cap) * n; apply(s.at, k * s.n[0], k * s.n[1], k * s.n[2]); } }
    this.water = all ? wet / all : 0;
    if (this.flown && !this.landed && this.water && !this.afloat) { const s = Math.abs(v[2]); this.landed = { speed: s, x: p[0], y: p[1] }; if (s > 8) this.crash(`Hit the sea at ${Math.hypot(...v).toFixed(1)} m/s and broke up`); else this.event('info', `Splashed down at ${s.toFixed(1)} m/s`); }
    this.thrusters.forEach((h) => { // measured full thrust at 16 V: 5.25 kgf forward, 4.1 kgf reverse
      const d = this.flat ? 0 : this.duty[h.index], T = d * Math.abs(d) * (d > 0 ? 5.25 : 4.1) * G * (Math.min(this.volts, 20) / 16) ** 1.3 * under(h.r, 0.08); apply(h.r, T * h.dir[0], T * h.dir[1], T * h.dir[2]);
    });
    if (this.water) for (let i = 0; i < 3; i++) torque[i] -= w[i] * Math.min(this.I[i] * 3, this.I[i] / dt * 0.1) * this.water; // water dragged round with the craft
  }

  rocketForces(airAt, apply, speed) {
    const { rho, sound } = this.air, A = this.craft.aero, z0 = this.com[2], M = speed / sound, lift = machLift(M);
    const burning = this.push > 0;
    if (speed < 0.05) return;
    // Body: drag along the axis, nose lift, and cross-flow drag when it flies sideways
    const mid = [0, 0, A.mid - z0], a = airAt(mid), across = Math.hypot(a[0], a[1]), axial = -0.5 * rho * A.A * rocketCd(A, Math.abs(a[2]) + 0.1, this.air, burning) * Math.abs(a[2]) * a[2];
    const cross = -0.5 * rho * 1.1 * A.side * across;
    apply(mid, cross * a[0], cross * a[1], axial);
    this.dragN = Math.hypot(axial, cross * across);
    const tip = [0, 0, A.noseCp - z0], n = airAt(tip);
    if (n[2] > 0) { const k = -0.5 * rho * A.A * 2 * lift * n[2]; apply(tip, k * n[0], k * n[1], 0); }
    // Fins one at a time, so spin damping, stall and servo steering all fall out of the geometry
    for (const f of this.fins) {
      const c = airAt(f.at), nx = -Math.sin(f.angle), ny = Math.cos(f.angle), vn = c[0] * nx + c[1] * ny, V = Math.hypot(...c), q = 0.5 * rho * V * V;
      if (V < 0.5) continue;
      let deflect = this.servoPos[f.index] * Math.PI / 180;
      const servo = this.servos.find((s) => s.index === f.index);
      if (servo && deflect) { const hinge = q * f.area * 3 * Math.abs(deflect) * f.chord * 0.12; if (hinge > servo.torque) deflect *= servo.torque / hinge; } // airflow overpowers a weak servo
      const s = vn / V - deflect * Math.sign(c[2]), t = Math.abs(s), slope = f.slope * lift;
      const Cn = t < 0.25 ? slope * t : Math.max(slope * 0.15, 1.1 * f.area / A.A * t * t); // stalls past about 14 degrees
      const N = -Math.sign(s) * q * A.A * Cn;
      apply(f.at, N * nx, N * ny, 0);
    }
  }

  touch(R, toBody, toWorld, apply) {
    const { p, v, w, craft } = this, kn = this.mass * 1000, cn = this.mass * 16;
    for (const { r, ok, rolls } of this.contacts) {
      const o = toWorld(r), x = p[0] + o[0], y = p[1] + o[1], z = p[2] + o[2], land = terrain(x, y), wet = land < SEA_LEVEL;
      if (wet && !craft.floats && craft.kind !== 'custom') continue;
      const pen = Math.max(land, SEA_LEVEL * (craft.floats ? 1 : 1e9)) - z;
      if (pen <= 0) continue;
      const vb = toWorld([w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]]), c = [v[0] + vb[0], v[1] + vb[1], v[2] + vb[2]];
      if (craft.kind === 'custom') {
        if (this.flown && !this.landed) {
          const s = Math.abs(v[2]); this.landed = { speed: s, x: p[0] - this.origin[0], y: p[1] - this.origin[1] };
          if (s > craft.safeSpeed * (this.chutes.some((x) => x.out && !x.torn) ? 2.5 : 1)) this.crash(`Hit the ${wet ? 'water' : 'ground'} at ${Math.hypot(...v).toFixed(1)} m/s and broke`); else this.event('info', `${wet ? 'Splashed' : 'Touched'} down at ${s.toFixed(1)} m/s`);
        } else if (v[2] < -craft.safeSpeed * 1.5 && c[2] < -craft.safeSpeed * 1.5) this.crash(`Hit the ground at ${Math.hypot(...v).toFixed(1)} m/s and broke`);
      } else if (this.flown && !this.landed && craft.floats) {
        const s = Math.abs(v[2]), how = wet ? 'Splashed down' : 'Touched down';
        this.landed = { speed: s, x: p[0], y: p[1] };
        if (s > craft.safeSpeed * (wet ? 1.3 : 1)) this.crash(`Hit the ${wet ? 'water' : 'ground'} at ${s.toFixed(1)} m/s and broke up`);
        else this.event('info', `${how} at ${s.toFixed(1)} m/s, ${Math.round(Math.hypot(p[0], p[1]))} m from the pad`);
      } else if (!craft.floats) {
        if (!ok) this.crash('Crashed: a propeller hit the ground');
        else if (this.flown && c[2] > -7 && this.chutes.some((x) => x.out && !x.torn)) this.finish('ended', `Landed under the parachute at ${Math.abs(v[2]).toFixed(1)} m/s`, 3);
        else if (c[2] < -craft.safeSpeed) { this.crash(`Crashed: hit the ground at ${Math.hypot(...v).toFixed(1)} m/s`); }
      }
      const N = Math.max(0, kn * pen - cn * c[2]), vt = Math.hypot(c[0], c[1]), f = vt > 1e-6 ? Math.min(0.6 * N, cn * vt) / vt : 0;
      if (rolls) { const h = Math.hypot(R[0], R[3]) || 1, fx = R[0] / h, fy = R[3] / h, along = c[0] * fx + c[1] * fy, k = f * 0.05 * along, side = f * (c[1] * fx - c[0] * fy); apply(r, ...toBody([-k * fx + side * fy, -k * fy - side * fx, N])); } // wheels roll forwards, grip sideways
      else apply(r, ...toBody([-f * c[0], -f * c[1], N]));
    }
  }

  euler() { const R = this.rot(); return [Math.atan2(R[7], R[8]), Math.asin(clamp(-R[6], -1, 1)), Math.atan2(R[3], R[0])]; }

  /** Noisy, biased, delayed readings: all the sketch ever sees. */
  updateSensors() {
    const s = this.sens, q = this.craft.sensors.q, n = this.rand, b = this.bias;
    const shake = this.rotors.length ? this.rw.reduce((a, r) => a + r, 0) / this.rw.length / 600 : this.push ? 2 : 0; // vibration
    for (let k = 0; k < 3; k++) {
      b.gyro[k] += n.normal() * 2e-6 * q;
      s.gyro[k] = this.w[k] + b.gyro[k] + n.normal() * 0.008 * q * (1 + shake);
      s.accel[k] = this.specific[k] + b.accel[k] + n.normal() * 0.12 * q * (1 + 3 * shake);
    }
    b.baro += -b.baro * LOOP_DT / 60 + n.normal() * 0.004 * q;
    const thin = 1.225 / this.air.rho; // the same pressure error is more metres in thin air
    s.baro = this.height + (b.baro + n.normal() * 0.08 * q) * thin;
    s.pressure = this.air.p + n.normal() * q; if (this.craft.kind === 'custom') { s.pitot = this.airspeed < 2 ? 0 : Math.max(0, this.airspeed + n.normal() * 0.25 * q); s.depth = SEA_LEVEL - this.p[2] + n.normal() * 0.01 * q; } s.temp = this.air.T - 273.15 + n.normal() * 0.1 * q; s.over = (this.envelope?.over ?? 0) / 1000 + n.normal() * 0.01 * q;
    const yaw = this.euler()[2] + b.heading + n.normal() * 0.015 * q;
    s.heading = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    s.volts = this.volts + n.normal() * 0.01; s.amps = this.amps + n.normal() * 0.05;
    if (this.tick % 25 === 0) { // GPS: 10 Hz, one sample late
      if (this.gpsNext) { s.gpsP = this.gpsNext.p; s.gpsV = this.gpsNext.v; s.gpsCount++; }
      b.gps = b.gps.map((g, k) => g * Math.exp(-0.1 / 60) + n.normal() * (k === 2 ? 1 : 0.5) * q * Math.sqrt(1 - Math.exp(-0.2 / 60)));
      const pos = [this.p[0], this.p[1], this.height];
      this.gpsNext = { p: pos.map((c, k) => c + b.gps[k] + n.normal() * 0.04 * q), v: this.v.map((c) => c + n.normal() * 0.07 * q) };
    }
  }

  /** Distance from the job's target; for rockets and free balloons, how far it has drifted from the pad. */
  distance() { const T = this.target; if (this.job.water) return Math.hypot(this.p[0] - T[0], this.p[1] - T[1]); return this.job.radius || this.craft.kind === 'quad' ? Math.hypot(this.p[0] - T[0], this.p[1] - T[1], this.p[2] - T[2]) : Math.hypot(this.p[0], this.p[1]); }

  judge(dt) {
    const j = this.job, h = this.height;
    if (h > 5 && !this.flown) this.flown = true;
    if (h > this.peak) this.peak = h;
    else if (!this.peaked && this.flown && !this.envelope && this.craft.kind !== 'quad' && this.peak - h > 3) { this.peaked = true; this.event('info', `Peak: ${Math.round(this.peak)} m`); }
    if (this.outcome) return;
    if (j.course) {
      if (this.distance() <= j.radius) { this.gate++; this.event('success', `Gate ${this.gate} of ${j.course.length}`); if (this.gate === j.course.length) { this.finish('success', `Finished the course in ${this.t.toFixed(0)} s`, 2); return; } this.target = j.course[this.gate]; }
    }
    if (j.radius && this.distance() > (j.lost ?? 250)) { // no way back: say so now instead of running out the clock
      const wind = Math.hypot(...this.wind.v.slice(0, 2)), speed = Math.hypot(this.v[0], this.v[1]);
      this.away = speed > wind + 2 ? 2 : 1; this.event('fail', `Lost: more than ${j.lost ?? 250} m from the target`); this.finish('failed', 'It flew out of range', 0); return;
    }
    if ((j.radius || j.band) && !j.course && !this.held30) {
      const inside = j.water ? Math.abs(h - j.target[2]) <= j.band : j.radius ? this.distance() <= j.radius : this.envelope && Math.abs(h - j.target[2]) <= j.band;
      if (inside) {
        if (this.holdTime === 0) this.event('info', j.radius ? 'Inside the ring: hold it there' : 'In the band: hold it there');
        this.holdTime += dt;
        if (this.holdTime >= j.hold && !this.held30) {
          this.held30 = true;
          if (!j.landing) { this.event('success', `Job done: held position for ${j.hold} s`); this.finish('success', `Held position for ${j.hold} seconds`, 3); } else this.event('success', 'Held long enough. Cut the balloon loose when ready');
        }
      } else if (this.holdTime > 0) { if (this.holdTime > 1 && !this.held30) this.event('info', `Drifted out after ${this.holdTime.toFixed(1)} s`); this.holdTime = 0; }
      this.bestHold = Math.max(this.bestHold, this.holdTime);
    }
    if (j.stay) {
      if (h > j.floor) this.up = true; else if (this.up) { this.event('fail', `Dropped below ${j.floor} m`); this.finish('failed', `Dropped below ${j.floor} m after ${Math.round(this.t / 60)} minutes`, 1); return; }
      if (this.t >= j.stay) { const gain = (this.soc - j.soc) * 100; if (gain > 0) { this.event('success', 'Job done'); this.finish('success', `Flew ${j.stay / 60} minutes and gained ${gain.toFixed(0)}% charge`, 0); } else this.finish('failed', `Stayed up, but the battery lost ${(-gain).toFixed(0)}% charge`, 0); return; }
    }
    if (this.craft.kind === 'custom' && !j.landing) { // may land and take off again; the flight ends once it has been still for a while
      if (h > 5) this.landed = null;
      this.still = this.landed && Math.hypot(...this.v) < 0.2 ? (this.still ?? 0) + dt : 0;
      if (this.still > 6 && !this.outcome) this.finish(j === JOBS.free ? 'ended' : 'failed', `Peaked at ${Math.round(this.peak)} m and landed at ${this.landed.speed.toFixed(1)} m/s`, 0);
    } else if (this.landed && !this.outcome) {
      const { speed, x, y } = this.landed, drift = Math.hypot(x, y), faults = [];
      if (j.apogee && this.peak < j.apogee) faults.push(`only reached ${Math.round(this.peak)} m of ${j.apogee} m`);
      if (j.band && !this.held30) faults.push(`held height for ${Math.round(this.bestHold)} s of ${j.hold} s`);
      if (j.landing && speed > j.landing) faults.push(`landed at ${speed.toFixed(1)} m/s, over the ${j.landing} m/s limit`);
      if (j.drift && drift > j.drift) faults.push(`landed ${Math.round(drift)} m away, over the ${j.drift} m limit`);
      const sum = `Peaked at ${Math.round(this.peak)} m and landed at ${speed.toFixed(1)} m/s`;
      if (!j.landing) this.finish('ended', sum, 4);
      else if (faults.length) this.finish('failed', `Not quite: ${faults.join(', and ')}`, 4);
      else { this.event('success', 'Job done'); this.finish('success', sum, 4); }
    }
    const limit = j === JOBS.free && (this.craft.kind === 'balloon' || this.envelope) ? 14400 : j.limit;
    if (this.t >= limit && !this.outcome) {
      const text = j.course ? `Out of time: ${this.gate} of ${j.course.length} gates` : j.radius ? `Out of time. Best hold: ${this.bestHold.toFixed(1)} s of ${j.hold} s` : j === JOBS.free ? 'Flight time limit reached' : 'Out of time';
      this.event(j === JOBS.free ? 'info' : 'fail', text); this.finish(j === JOBS.free ? 'ended' : 'failed', text, 0);
    }
  }

  /** Run one 4 ms control period: sensors, sketch, slow parts, then physics. Returns a recorder sample when one is due. */
  control(loop) {
    this.air = airState(this.env, this.p[2]);
    this.wind.update(this.env, this.p[2] - Math.max(terrain(this.p[0], this.p[1]), SEA_LEVEL), LOOP_DT);
    const a = Math.exp(-LOOP_DT * 0.2 * Math.max(this.airspeed, 0.5) / (this.craft.aero?.D ?? 0.25)), b = Math.sqrt(1 - a * a); // eddies shed at a Strouhal number near 0.2
    for (let k = 0; k < 3; k++) this.buffet[k] = a * this.buffet[k] + b * this.wake.normal();
    this.updateSensors();
    if (!this.crashed && !(this.flat && !this.rotors.length)) loop?.();
    this.updateParts(LOOP_DT);
    const sample = this.tick % Math.round(this.craft.sampleDt / LOOP_DT) === 0 ? this.sample() : null;
    this.dt = this.envelope && this.height > 30 && this.craft.kind !== 'custom' ? LOOP_DT : this.craft.physDt; // a drifting balloon needs no fine steps
    for (let k = 0; k < Math.round(LOOP_DT / this.dt); k++) this.step(this.dt);
    this.judge(LOOP_DT);
    this.tick++;
    if (this.t >= this.endAt) this.done = true;
    if (!this.p.every(Number.isFinite)) { this.done = true; this.event('fail', 'The simulation blew up numerically (please report this build)'); }
    return sample;
  }

  sample() {
    const e = this.euler(), s = this.sens, w = this.wind.v, four = (a) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => a[i] ?? 0), env = this.envelope;
    return [this.t, ...this.p, ...this.v, ...this.q, ...e, Math.acos(clamp(this.rot()[8], -1, 1)), ...four(this.duty), ...four(this.thrust), ...w, Math.hypot(...w), s.baro, ...s.gpsP,
      this.volts, this.volts * this.amps, this.soc, this.rotors.length ? Math.max(...this.motorTemp) : 0, this.distance(), this.holdTime, this.job.radius || this.job.band ? this.target[2] : NaN, this.crashed ? 1 : 0,
      this.mass, this.airspeed, this.airspeed / this.air.sound, Math.hypot(...this.specific) / G, this.push, this.dragN, this.air.rho, ...four(this.servoPos),
      ...[0, 1, 2, 3].map((i) => { const c = this.chutes[i]; return c?.out && !this.landed ? (c.torn ? 0.25 : c.open) : 0; }), this.srms.reduce((b, m, i) => b + (m.t0 !== null && !m.spent ? 2 ** i : 0), 0), this.sunW, SEA_LEVEL - this.p[2], env ? env.D ?? 0 : 0, (env?.over ?? 0) / 1000, (env?.airMass ?? 0) * 1000, this.valveCmd * 100, this.pumpCmd * 100, this.wireTemp, ...this.plots];
  }

  plot(name, value) {
    let i = this.plotNames.indexOf(name);
    if (i < 0) { if (this.plotNames.length >= USER_PLOTS) return; i = this.plotNames.push(name) - 1; }
    this.plots[i] = value;
  }
}
