// Rigid-body simulator. Every step it asks each part for its force, sums forces and torques, and integrates.
// Quadcopters, rockets and balloons all run through this same loop; only their part lists differ.
// Pure logic with no browser APIs, so it runs in a worker and under Node for the tests.
import { terrain, airState, Wind, rng, SEA_LEVEL } from './world.js';
import { AVIONICS_W, thrustCurve, powerCurve, massProperties, curveAt, machLift, rocketCd, chargePressure, envelopeState, sphereCd, R_GAS, M_AIR } from './parts.js';

export const G = 9.80665;
export const LOOP_DT = 0.004;     // the sketch's loop() runs at 250 Hz
export const USER_PLOTS = 8;
const CUT_TEMP = 260;             // C, where a nylon line lets go

const FIELDS = ['t', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'qw', 'qx', 'qy', 'qz', 'roll', 'pitch', 'yaw', 'tilt',
  'm0', 'm1', 'm2', 'm3', 'T0', 'T1', 'T2', 'T3', 'wx', 'wy', 'wz', 'wind', 'baro', 'gx', 'gy', 'gz',
  'volts', 'watts', 'soc', 'temp', 'dist', 'hold', 'tz', 'crashed',
  'mass', 'airspeed', 'mach', 'accel', 'push', 'drag', 'rho', 's0', 's1', 's2', 's3', 'chute0', 'chute1', 'balloon', 'over', 'ballast', 'valve', 'pump', 'wire',
  ...Array.from({ length: USER_PLOTS }, (_, i) => `u${i}`)];
export const F = Object.fromEntries(FIELDS.map((n, i) => [n, i]));
export const STRIDE = FIELDS.length;

export const JOBS = {
  free: { name: 'Free flight', target: [0, 0, 10], limit: 2700, brief: 'No goal. Pick any weather, launch, and see what your code does.' },
  gusts: {
    kind: 'quad', name: 'Hold position in gusts', target: [12, 6, 10], radius: 2, hold: 30, limit: 120, weather: 'gusty',
    brief: 'Fly to the orange ring, 10 m up and 13 m from the pad, and stay within 2 m of its centre for 30 seconds without a break. You have 2 minutes. The wind averages 7 m/s with stronger gusts.',
  },
  dual: {
    kind: 'rocket', name: 'Dual deploy', target: [0, 0, 0], limit: 600, weather: 'breeze', apogee: 300, landing: 8, drift: 400,
    brief: 'Climb past 300 m. Fire the drogue near the peak and the main low down, so the rocket lands slower than 8 m/s and within 400 m of the pad. The motor lights by itself after 2 seconds.',
  },
  float: {
    kind: 'balloon', name: 'Float, then cut away', target: [0, 0, 2500], band: 50, hold: 120, limit: 5400, weather: 'breeze', landing: 8,
    brief: 'Hold 2500 m, give or take 50 m, for 2 minutes using the pump and valve. Then heat the burn wire to cut the balloon loose and parachute down slower than 8 m/s. Speed up time: the climb takes a while.',
  },
};

const OCV = [[0, 3.2], [0.05, 3.5], [0.1, 3.62], [0.2, 3.71], [0.5, 3.83], [0.8, 4.0], [1, 4.2]];
function cellVoltage(soc) {
  if (soc <= 0) return Math.max(0, 3.2 + soc * 40);
  for (let i = 1; i < OCV.length; i++) if (soc <= OCV[i][0]) { const [a, va] = OCV[i - 1], [b, vb] = OCV[i]; return va + (vb - va) * (soc - a) / (b - a); }
  return 4.2;
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class Sim {
  constructor({ craft, weather, job = 'free', seed = 1 }) {
    craft = this.craft = structuredClone(craft); // parts change mass in flight
    this.env = { ...weather }; this.job = JOBS[job]; this.jobId = job; this.dt = craft.physDt;
    this.t = 0; this.tick = 0; this.parts = craft.parts;
    const of = (type) => this.parts.filter((p) => p.type === type);
    this.rotors = of('rotor'); this.bodies = this.parts.filter((p) => p.cda); this.fins = of('fin'); this.servos = of('servo'); this.chutes = of('chute'); this.charges = of('charge');
    [this.srm] = of('srm'); [this.envelope] = of('envelope'); [this.wire] = of('burnwire'); [this.valve] = of('valve'); [this.pump] = of('pump');
    this.mass = craft.mass; this.com = craft.com; this.I = craft.I;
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

    this.duty = this.rotors.map(() => 0); this.rw = this.rotors.map(() => 0); this.im = this.rotors.map(() => 0); this.thrust = this.rotors.map(() => 0);
    this.motorTemp = this.rotors.map(() => this.env.temp); this.motorDead = this.rotors.map(() => false);
    this.servoCmd = [0, 0, 0, 0]; this.servoPos = [0, 0, 0, 0]; this.valveCmd = 0; this.pumpCmd = 0; this.wireOn = false; this.wireTemp = this.env.temp; this.cutTime = 0;
    for (const c of this.chutes) Object.assign(c, { open: 0, out: false, torn: false });
    for (const c of this.charges) c.fired = false;
    this.impulse = 0; this.push = 0; this.dragN = 0; this.buffet = [0, 0, 0];
    this.soc = 1; this.volts = craft.battery.cells * 4.2; this.amps = 0;
    this.crashed = false; this.done = false; this.endAt = Infinity; this.outcome = null; this.holdTime = 0; this.bestHold = 0; this.peak = 0; this.flown = false; this.landed = null;
    this.events = []; this.noted = new Set(); this.ran = false; this.away = 0;
    const rand = this.rand = rng(seed);
    this.wind = new Wind(rng(seed + 77)); this.wake = rng(seed + 990);
    this.misalign = [(this.wake() - 0.5) * 0.006, (this.wake() - 0.5) * 0.006]; // no real motor pushes perfectly straight
    this.air = airState(this.env, 0); this.airspeed = 0; this.gload = 1;
    this.specific = this.rot().slice(6).map((c) => c * G);
    const q = craft.sensors.q, n3 = (s) => [rand.normal() * s, rand.normal() * s, rand.normal() * s];
    this.sens = { gyro: [0, 0, 0], accel: [0, 0, G], baro: 0, heading: 0, gpsP: [0, 0, 0], gpsV: [0, 0, 0], gpsCount: 0, volts: this.volts, amps: 0, pressure: this.air.p, temp: this.env.temp, over: 0 };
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

  /** Recompute mass, balance and inertia after a part gained or lost mass. The body itself doesn't jump when the balance point moves. */
  reweigh() {
    const old = this.com, m = massProperties(this.parts), R = this.rot(), d = m.com.map((c, k) => c - old[k]);
    for (let k = 0; k < 3; k++) this.p[k] += R[k * 3] * d[0] + R[k * 3 + 1] * d[1] + R[k * 3 + 2] * d[2];
    this.mass = m.mass; this.com = m.com; this.I = m.I; this.placeContacts();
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
  setMotor(i, value) { if (!this.rotors.length) { if (value) this.missing('motors (quadcopter code?)'); return; } this.ran = true; if (i >= 0 && i < this.duty.length) this.duty[i] = Number.isFinite(value) ? clamp(value, 0, 1) : 0; }
  /** kind 0: fire pyro channel, 1: servo angle in degrees, 2: valve 0..1, 3: pump 0..1, 4: burn wire on/off */
  actuate(kind, index, value) {
    if (!Number.isFinite(value)) return;
    const has = [this.charges.some((c) => c.channel === index), this.servos.length, this.valve, this.pump, this.wire][kind];
    if (!has) { if (value) this.missing([`ejection charge ${index}`, 'fin servos', 'a valve', 'a pump', 'a burn wire'][kind]); return; }
    if (kind === 0) this.fire(index);
    else if (kind === 1 && index >= 0 && index < 4) this.servoCmd[index] = clamp(value, -15, 15);
    else if (kind === 2) this.valveCmd = clamp(value, 0, 1);
    else if (kind === 3) this.pumpCmd = clamp(value, 0, 1);
    else if (kind === 4) this.wireOn = value > 0;
  }
  fire(channel) {
    const q = this.charges.find((c) => c.channel === channel);
    if (!q || q.fired || this.volts < 3) return;
    q.fired = true; q.mass = 0.004;
    const c = this.chutes.find((x) => x.channel === channel), kPa = chargePressure(q.grams, q.volume) / 1000, name = this.craft.kind === 'rocket' ? (channel ? 'Main' : 'Drogue') : 'Rescue';
    if (kPa < 55) this.event('fail', `${name} charge fired but ${Math.round(kPa)} kPa was too little: the parachute is stuck inside`);
    else { c.out = true; if (kPa > 415) c.torn = true; this.event(c.torn ? 'fail' : 'info', c.torn ? `${name} charge was far too big (${Math.round(kPa)} kPa) and burned the parachute` : `${name} parachute out at ${Math.round(this.height)} m, ${Math.round(this.airspeed)} m/s`); }
    this.stale = true;
  }

  // ---- Electrical: motors, servos, valve, pump and burn wire share one battery
  battery(dt) {
    const b = this.craft.battery, cold = Math.max(0, 20 - this.env.temp), Rb = b.R * (1 + 0.03 * cold), ocv = b.cells * cellVoltage(this.soc);
    // Solve bus voltage together with the motor currents; stepping them separately is unstable at high throttle.
    let num = ocv, den = 1;
    this.rotors.forEach((r, i) => { const d = this.duty[i]; if (d > 0 && !this.motorDead[i]) { num += Rb * d * this.rw[i] * r.Kt / r.R; den += Rb * d * d / r.R; } });
    const heating = this.wireOn && this.wire && !this.wire.gone; if (heating) den += Rb / this.wire.ohms;
    const V = Math.min(num / den, ocv);
    let watts = AVIONICS_W;
    if (this.valve) watts += this.valveCmd * this.valve.watts;
    if (this.pump) watts += this.pumpCmd * this.pump.watts;
    this.servos.forEach((s) => { watts += 0.05 + (Math.abs(this.servoCmd[s.index] - this.servoPos[s.index]) > 0.3 ? s.watts : 0); });
    let bus = watts / Math.max(V, 1);
    this.rotors.forEach((r, i) => {
      const d = this.duty[i];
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
    this.amps = Math.max(bus, 0); this.volts = Math.max(0, ocv - this.amps * Rb);
    this.soc -= this.amps * dt / (b.ah * 3600 * (1 - 0.007 * cold));
    if (this.soc < 0.05 && this.volts < b.cells * 2.8 && !this.flat) { this.flat = true; this.motorDead.fill(true); this.event('fail', this.rotors.length ? 'Battery empty: motors cut out' : 'Battery empty: the flight computer is off'); }
  }

  /** The balloon is gone (cut or burst). The parachute above the payload fills by itself. */
  release(text, kind = 'info') {
    this.event(kind, text); this.parts = this.parts.filter((p) => p !== this.envelope); this.envelope = null; this.craft.parts = this.parts;
    for (const c of this.chutes) c.out = true;
    this.stale = true;
  }

  // ---- Slow part changes, once per control period
  updateParts(dt) {
    if (this.srm && this.t >= 2 && this.impulse < this.srm.impulse) {
      if (!this.lit) { this.lit = true; this.event('info', `Ignition: ${this.srm.name}`); }
      this.srm.mass = this.srm.dry + this.srm.propellant * (1 - this.impulse / this.srm.impulse); this.stale = true;
      if (this.t - 2 > this.srm.curve.at(-1)[0]) { this.impulse = this.srm.impulse; this.srm.mass = this.srm.dry; this.event('info', `Burnout at ${Math.round(this.height)} m, ${Math.round(Math.hypot(...this.v))} m/s`); }
    }
    this.servos.forEach((s) => { const i = s.index; this.servoPos[i] += clamp(this.servoCmd[i] - this.servoPos[i], -s.rate * dt, s.rate * dt); });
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
    for (const b of this.bodies) {
      const a = airAt(b.r), s = -0.5 * rho * Math.hypot(a[0], a[1], a[2]);
      apply(b.r, s * b.cda[0] * a[0], s * b.cda[1] * a[1], s * b.cda[2] * a[2]);
    }
    this.dragN = Math.hypot(...force);

    let spinH = 0;
    if (this.rotors.length) spinH = this.spinRotors(dt, R, airAt, apply, torque, ground);
    if (this.craft.aero) this.rocketForces(airAt, apply, speed);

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

    if (p[2] - ground < 4) this.touch(R, toBody, toWorld, apply);
    if (p[2] < SEA_LEVEL && !this.craft.floats) {
      this.crash('Lost at sea: this craft does not float');
      const b = toBody(v); for (let k = 0; k < 3; k++) force[k] -= this.mass * 6 * b[k];
    }

    // Gyroscopic torque from spinning props: -(w x H)
    torque[0] -= w[1] * spinH; torque[1] += w[0] * spinH;

    // Integrate (semi-implicit Euler)
    const m = this.mass, fw = toWorld(force), I = this.I;
    const acc = [fw[0] / carried, fw[1] / carried, (fw[2] - m * G) / carried];
    for (let k = 0; k < 3; k++) { v[k] += acc[k] * dt; p[k] += v[k] * dt; }
    this.specific = toBody([acc[0], acc[1], acc[2] + G]);
    const L = [I[0] * w[0], I[1] * w[1], I[2] * w[2]];
    const dw = [(torque[0] - (w[1] * L[2] - w[2] * L[1])) / I[0], (torque[1] - (w[2] * L[0] - w[0] * L[2])) / I[1], (torque[2] - (w[0] * L[1] - w[1] * L[0])) / I[2]];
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
      if (this.t > 2 && this.srm && this.impulse >= this.srm.impulse) { this.event('fail', 'The motor could not lift the rocket'); this.finish('failed', 'The motor could not lift the rocket', 1); }
    }
    this.specific = [R[6] * G, R[7] * G, R[8] * G + a];
    this.t += dt;
  }

  spinRotors(dt, R, airAt, apply, torque, ground) {
    const { rho } = this.air; let spinH = 0;
    this.rotors.forEach((r, i) => {
      const a = airAt(r.r), n = Math.max(this.rw[i] / (2 * Math.PI), 0);
      let T = 0, Q = 0;
      if (n > 1) {
        const x = clamp(a[2] / (n * r.D), -0.4, 1.3 * r.J0) / r.J0;
        T = r.Ct0 * thrustCurve(x) * rho * n * n * r.D ** 4;
        Q = r.Cp0 * powerCurve(x) * rho * n * n * r.D ** 5 / (2 * Math.PI);
        // Ground effect (Cheeseman & Bennett), only when level and close to the ground.
        const h = this.p[2] + R[6] * r.r[0] + R[7] * r.r[1] + R[8] * r.r[2] - ground;
        if (R[8] > 0.8 && h < 2 * r.D) T *= 1 / (1 - Math.min(0.3, (r.D / 8 / Math.max(h, 0.05)) ** 2));
      }
      // Blade flapping and induced drag, lumped as a sideways force proportional to thrust and airspeed.
      // 0.03 s/m puts the total in the 0.24-0.54 1/s measured on a real quadcopter by Faessler et al., arXiv:1712.02402.
      const k = -0.03 * Math.max(T, 0), I = this.im[i], push = I * r.Kt;
      apply(r.r, k * a[0], k * a[1], T);
      this.rw[i] = Math.max(0, this.rw[i] + (push - Q - (this.rw[i] > 1 ? r.I0 * r.Kt : 0)) / r.J * dt);
      torque[2] -= r.spin * push; spinH += r.spin * r.J * this.rw[i]; this.thrust[i] = T;
      const cooling = 0.35 + 0.02 * n * r.D; // W/K, rising with the airflow from the prop
      this.motorTemp[i] += (I * I * r.R + (I ? r.I0 * this.volts * 0.5 : 0) - cooling * (this.motorTemp[i] - this.env.temp)) / r.heatCap * dt;
      if (this.motorTemp[i] > 140 && !this.motorDead[i]) { this.motorDead[i] = true; this.event('fail', `Motor ${i} overheated and burned out`); }
    });
    return spinH;
  }

  rocketForces(airAt, apply, speed) {
    const { rho, sound } = this.air, A = this.craft.aero, z0 = this.com[2], M = speed / sound, lift = machLift(M);
    const burning = this.lit && this.impulse < this.srm.impulse;
    this.push = burning ? curveAt(this.srm.curve, this.t - 2) : 0; this.impulse += this.push * this.dt;
    if (this.push) apply([0, 0, -z0], this.push * this.misalign[0], this.push * this.misalign[1], this.push);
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
    for (const { r, ok } of this.contacts) {
      const o = toWorld(r), x = p[0] + o[0], y = p[1] + o[1], z = p[2] + o[2], land = terrain(x, y), wet = land < SEA_LEVEL;
      if (wet && !craft.floats) continue;
      const pen = Math.max(land, SEA_LEVEL * (craft.floats ? 1 : 1e9)) - z;
      if (pen <= 0) continue;
      const vb = toWorld([w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]]), c = [v[0] + vb[0], v[1] + vb[1], v[2] + vb[2]];
      if (this.flown && !this.landed && craft.floats) {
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
      apply(r, ...toBody([-f * c[0], -f * c[1], N]));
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
    s.pressure = this.air.p + n.normal() * q; s.temp = this.air.T - 273.15 + n.normal() * 0.1 * q; s.over = (this.envelope?.over ?? 0) / 1000 + n.normal() * 0.01 * q;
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
  distance() { const T = this.job.target; return this.job.radius || this.craft.kind === 'quad' ? Math.hypot(this.p[0] - T[0], this.p[1] - T[1], this.p[2] - T[2]) : Math.hypot(this.p[0], this.p[1]); }

  judge(dt) {
    const j = this.job, h = this.height;
    if (h > 5 && !this.flown) this.flown = true;
    if (h > this.peak) this.peak = h;
    else if (!this.peaked && this.flown && !this.envelope && this.craft.kind !== 'quad' && this.peak - h > 3) { this.peaked = true; this.event('info', `Peak: ${Math.round(this.peak)} m`); }
    if (this.outcome) return;
    if (j.radius && this.distance() > 250) { // no way back: say so now instead of running out the clock
      const wind = Math.hypot(...this.wind.v.slice(0, 2)), speed = Math.hypot(this.v[0], this.v[1]);
      this.away = speed > wind + 2 ? 2 : 1; this.event('fail', 'Lost: more than 250 m from the ring'); this.finish('failed', 'It flew out of range', 0); return;
    }
    if ((j.radius || j.band) && !this.held30) {
      const inside = j.radius ? this.distance() <= j.radius : this.envelope && Math.abs(h - j.target[2]) <= j.band;
      if (inside) {
        if (this.holdTime === 0) this.event('info', j.radius ? 'Inside the ring: hold it there' : 'In the band: hold it there');
        this.holdTime += dt;
        if (this.holdTime >= j.hold && !this.held30) {
          this.held30 = true;
          if (j.radius) { this.event('success', `Job done: held position for ${j.hold} s`); this.finish('success', `Held position for ${j.hold} seconds`, 3); } else this.event('success', 'Held long enough. Cut the balloon loose when ready');
        }
      } else if (this.holdTime > 0) { if (this.holdTime > 1 && !this.held30) this.event('info', `Drifted out after ${this.holdTime.toFixed(1)} s`); this.holdTime = 0; }
      this.bestHold = Math.max(this.bestHold, this.holdTime);
    }
    if (this.landed && !this.outcome) {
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
    const limit = j === JOBS.free && this.craft.kind === 'balloon' ? 14400 : j.limit;
    if (this.t >= limit && !this.outcome) {
      const text = j.radius ? `Out of time. Best hold: ${this.bestHold.toFixed(1)} s of ${j.hold} s` : j === JOBS.free ? 'Flight time limit reached' : 'Out of time';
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
    this.dt = this.envelope && this.height > 30 ? LOOP_DT : this.craft.physDt; // a drifting balloon needs no fine steps
    for (let k = 0; k < Math.round(LOOP_DT / this.dt); k++) this.step(this.dt);
    this.judge(LOOP_DT);
    this.tick++;
    if (this.t >= this.endAt) this.done = true;
    if (!this.p.every(Number.isFinite)) { this.done = true; this.event('fail', 'The simulation blew up numerically (please report this build)'); }
    return sample;
  }

  sample() {
    const e = this.euler(), s = this.sens, w = this.wind.v, four = (a) => [0, 1, 2, 3].map((i) => a[i] ?? 0), env = this.envelope;
    return [this.t, ...this.p, ...this.v, ...this.q, ...e, Math.acos(clamp(this.rot()[8], -1, 1)), ...four(this.duty), ...four(this.thrust), ...w, Math.hypot(...w), s.baro, ...s.gpsP,
      this.volts, this.volts * this.amps, this.soc, this.rotors.length ? Math.max(...this.motorTemp) : 0, this.distance(), this.holdTime, this.job.radius || this.job.band ? this.job.target[2] : NaN, this.crashed ? 1 : 0,
      this.mass, this.airspeed, this.airspeed / this.air.sound, Math.hypot(...this.specific) / G, this.push, this.dragN, this.air.rho, ...four(this.servoPos),
      ...[0, 1].map((i) => { const c = this.chutes[i]; return c?.out && !this.landed ? (c.torn ? 0.25 : c.open) : 0; }), env ? env.D ?? 0 : 0, (env?.over ?? 0) / 1000, (env?.airMass ?? 0) * 1000, this.valveCmd * 100, this.pumpCmd * 100, this.wireTemp, ...this.plots];
  }

  plot(name, value) {
    let i = this.plotNames.indexOf(name);
    if (i < 0) { if (this.plotNames.length >= USER_PLOTS) return; i = this.plotNames.push(name) - 1; }
    this.plots[i] = value;
  }
}
