// Rigid-body simulator. Every step it asks each part for its force, sums forces and torques, and integrates.
// Pure logic with no browser APIs, so it runs in a worker and under Node for the tests.
import { terrain, airDensity, Wind, rng, SEA_LEVEL } from './world.js';
import { AVIONICS_W, thrustCurve, powerCurve } from './parts.js';

export const G = 9.80665;
export const PHYS_DT = 0.001;     // 1 kHz physics
export const LOOP_DT = 0.004;     // the sketch's loop() runs at 250 Hz
export const SAMPLE_DT = 0.02;    // the flight recorder stores 50 samples a second
export const USER_PLOTS = 8;

const FIELDS = ['t', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'qw', 'qx', 'qy', 'qz', 'roll', 'pitch', 'yaw',
  'm0', 'm1', 'm2', 'm3', 'T0', 'T1', 'T2', 'T3', 'wx', 'wy', 'wz', 'wind', 'baro', 'gx', 'gy', 'gz',
  'volts', 'watts', 'soc', 'temp', 'dist', 'hold', 'tz', 'crashed',
  ...Array.from({ length: USER_PLOTS }, (_, i) => `u${i}`)];
export const F = Object.fromEntries(FIELDS.map((n, i) => [n, i]));
export const STRIDE = FIELDS.length;

export const JOBS = {
  free: { name: 'Free flight', target: [0, 0, 10], limit: 2700, brief: 'No goal. Pick any weather, launch, and see what your code does.' },
  gusts: {
    name: 'Hold position in gusts', target: [12, 6, 10], radius: 2, hold: 30, limit: 120, weather: 'gusty',
    brief: 'Fly to the orange ring, 10 m up and 13 m from the pad, and stay within 2 m of its centre for 30 seconds without a break. You have 2 minutes. The wind averages 7 m/s with stronger gusts.',
  },
};

const OCV = [[0, 3.2], [0.05, 3.5], [0.1, 3.62], [0.2, 3.71], [0.5, 3.83], [0.8, 4.0], [1, 4.2]];
function cellVoltage(soc) {
  if (soc <= 0) return Math.max(0, 3.2 + soc * 40);
  for (let i = 1; i < OCV.length; i++) if (soc <= OCV[i][0]) { const [a, va] = OCV[i - 1], [b, vb] = OCV[i]; return va + (vb - va) * (soc - a) / (b - a); }
  return 4.2;
}

export class Sim {
  constructor({ craft, weather, job = 'free', seed = 1 }) {
    this.craft = craft; this.env = { ...weather }; this.job = JOBS[job]; this.jobId = job;
    this.t = 0; this.tick = 0;
    this.rotors = craft.parts.filter((p) => p.type === 'rotor');
    this.bodies = craft.parts.filter((p) => p.cda[0] || p.cda[1] || p.cda[2]);
    this.p = [0, 0, -Math.min(...craft.feet.map((f) => f[2]))];
    this.v = [0, 0, 0]; this.q = [1, 0, 0, 0]; this.w = [0, 0, 0];
    this.duty = this.rotors.map(() => 0);
    this.rw = this.rotors.map(() => 0);
    this.thrust = this.rotors.map(() => 0);
    this.motorTemp = this.rotors.map(() => this.env.temp);
    this.motorDead = this.rotors.map(() => false);
    this.soc = 1; this.volts = craft.battery.cells * 4.2; this.amps = 0;
    this.crashed = false; this.done = false; this.endAt = Infinity; this.outcome = null; this.holdTime = 0; this.bestHold = 0;
    this.events = [];
    const rand = this.rand = rng(seed);
    this.wind = new Wind(rng(seed + 77));
    this.specific = [0, 0, G];
    const q = this.craft.sensors.q;
    const n3 = (s) => [rand.normal() * s, rand.normal() * s, rand.normal() * s];
    this.sens = { gyro: [0, 0, 0], accel: [0, 0, G], baro: 0, heading: 0, gpsP: [0, 0, 0], gpsV: [0, 0, 0], gpsCount: 0, volts: this.volts, amps: 0 };
    this.bias = { gyro: n3(0.006 * q), accel: n3(0.08 * q), heading: rand.normal() * 0.03 * q, baro: 0, gps: [0, 0, 0] };
    this.gpsNext = null;
    this.plots = new Float32Array(USER_PLOTS).fill(NaN); this.plotNames = [];
    this.updateSensors();
  }

  event(kind, text) { this.events.push({ t: this.t, kind, text }); }

  rot() {
    const [w, x, y, z] = this.q;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  }

  crash(text) {
    if (this.crashed) return;
    this.crashed = true; this.motorDead.fill(true);
    this.event('crash', text);
    this.finish('failed', text, 3);
  }

  finish(outcome, text, after = 2) {
    if (this.outcome) return;
    this.outcome = { result: outcome, text };
    this.endAt = Math.min(this.endAt, this.t + after);
  }

  battery(dt) {
    // Solve bus voltage together with the motor currents; stepping them separately is unstable at high throttle.
    const b = this.craft.battery, T = this.env.temp;
    const cold = Math.max(0, 20 - T);
    const Rb = b.R * (1 + 0.03 * cold);
    const ocv = b.cells * cellVoltage(this.soc);
    let num = ocv, den = 1;
    this.rotors.forEach((r, i) => { const d = this.duty[i]; if (d > 0 && !this.motorDead[i]) { num += Rb * d * this.rw[i] * r.Kt / r.R; den += Rb * d * d / r.R; } });
    const V = Math.min(num / den, ocv);
    let bus = AVIONICS_W / Math.max(V, 1);
    this.im = this.rotors.map((r, i) => {
      const d = this.duty[i];
      if (d <= 0 || this.motorDead[i]) return 0;
      const I = Math.max(-r.Imax * 0.5, Math.min(r.Imax, (d * V - this.rw[i] * r.Kt) / r.R));
      bus += d * I;
      return I;
    });
    this.amps = Math.max(bus, 0);
    this.volts = Math.max(0, ocv - this.amps * Rb);
    this.soc -= this.amps * dt / (b.ah * 3600 * (1 - 0.007 * cold));
    if (this.volts < b.cells * 2.8 && this.soc < 0.05 && !this.flat) { this.flat = true; this.motorDead.fill(true); this.event('fail', 'Battery empty: motors cut out'); }
  }

  step(dt) {
    const { craft, p, v, w } = this, R = this.rot();
    const ground = terrain(p[0], p[1]);
    const rho = airDensity(this.env, p[2]);
    const wind = this.wind.v;
    const toBody = (a) => [R[0] * a[0] + R[3] * a[1] + R[6] * a[2], R[1] * a[0] + R[4] * a[1] + R[7] * a[2], R[2] * a[0] + R[5] * a[1] + R[8] * a[2]];
    const toWorld = (a) => [R[0] * a[0] + R[1] * a[1] + R[2] * a[2], R[3] * a[0] + R[4] * a[1] + R[5] * a[2], R[6] * a[0] + R[7] * a[1] + R[8] * a[2]];
    const air = toBody([v[0] - wind[0], v[1] - wind[1], v[2] - wind[2]]);
    const force = [0, 0, 0], torque = [0, 0, 0];
    const apply = (r, fx, fy, fz) => {
      force[0] += fx; force[1] += fy; force[2] += fz;
      torque[0] += r[1] * fz - r[2] * fy; torque[1] += r[2] * fx - r[0] * fz; torque[2] += r[0] * fy - r[1] * fx;
    };
    const airAt = (r) => [air[0] + w[1] * r[2] - w[2] * r[1], air[1] + w[2] * r[0] - w[0] * r[2], air[2] + w[0] * r[1] - w[1] * r[0]];

    // Parts with drag area
    for (const b of this.bodies) {
      const a = airAt(b.r), s = -0.5 * rho * Math.hypot(a[0], a[1], a[2]);
      apply(b.r, s * b.cda[0] * a[0], s * b.cda[1] * a[1], s * b.cda[2] * a[2]);
    }

    // Motors and propellers
    this.battery(dt);
    let spinH = 0;
    this.rotors.forEach((r, i) => {
      const a = airAt(r.r), n = Math.max(this.rw[i] / (2 * Math.PI), 0);
      let T = 0, Q = 0;
      if (n > 1) {
        const J = Math.max(-0.4, Math.min(1.3 * r.J0, a[2] / (n * r.D))), x = J / r.J0;
        T = r.Ct0 * thrustCurve(x) * rho * n * n * r.D ** 4;
        Q = r.Cp0 * powerCurve(x) * rho * n * n * r.D ** 5 / (2 * Math.PI);
        // Ground effect (Cheeseman & Bennett), only when level and close to the ground.
        const h = p[2] + R[6] * r.r[0] + R[7] * r.r[1] + R[8] * r.r[2] - ground;
        if (R[8] > 0.8 && h < 2 * r.D) T *= 1 / (1 - Math.min(0.3, (r.D / 8 / Math.max(h, 0.05)) ** 2));
      }
      // Blade flapping and induced drag, lumped as a sideways force proportional to thrust and airspeed.
      // 0.03 s/m puts the total in the 0.24-0.54 1/s measured on a real quadcopter by Faessler et al., arXiv:1712.02402.
      const k = -0.03 * Math.max(T, 0);
      apply(r.r, k * a[0], k * a[1], T);
      const I = this.im[i];
      const em = I * r.Kt;
      const drag = Q + (this.rw[i] > 1 ? r.I0 * r.Kt : 0);
      this.rw[i] = Math.max(0, this.rw[i] + (em - drag) / r.J * dt);
      torque[2] -= r.spin * em;
      spinH += r.spin * r.J * this.rw[i];
      this.thrust[i] = T;
      const cooling = 0.35 + 0.02 * n * r.D; // W/K, rising with the airflow from the prop
      this.motorTemp[i] += (I * I * r.R + (I ? r.I0 * this.volts * 0.5 : 0) - cooling * (this.motorTemp[i] - this.env.temp)) / r.heatCap * dt;
      if (this.motorTemp[i] > 140 && !this.motorDead[i]) { this.motorDead[i] = true; this.event('fail', `Motor ${i} overheated and burned out`); }
    });
    // Gyroscopic torque from the spinning props: -(w x H)
    torque[0] -= w[1] * spinH; torque[1] += w[0] * spinH;

    // Ground contact: feet, and motors when it is not the right way up
    if (p[2] - ground < 1) {
      const kn = craft.mass * 1000, cn = craft.mass * 16;
      const touch = (r, isFoot) => {
        const o = toWorld(r), px = p[0] + o[0], py = p[1] + o[1], pz = p[2] + o[2];
        const pen = terrain(px, py) - pz;
        if (pen <= 0) return;
        const vb = toWorld([w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]]);
        const c = [v[0] + vb[0], v[1] + vb[1], v[2] + vb[2]];
        if (pz < SEA_LEVEL) return;
        if (!isFoot) this.crash('Crashed: a propeller hit the ground');
        else if (c[2] < -3) this.crash(`Crashed: hit the ground at ${Math.hypot(...v).toFixed(1)} m/s`);
        const N = Math.max(0, kn * pen - cn * c[2]), vt = Math.hypot(c[0], c[1]);
        const f = vt > 1e-6 ? Math.min(0.6 * N, cn * vt) / vt : 0;
        apply(r, ...toBody([-f * c[0], -f * c[1], N]));
      };
      for (const f of craft.feet) touch(f, true);
      for (const r of this.rotors) touch(r.r, false);
    }
    if (p[2] < SEA_LEVEL) {
      this.crash('Lost at sea: this craft does not float');
      for (let k = 0; k < 3; k++) force[k] -= craft.mass * 6 * toBody(v)[k];
    }

    // Integrate (semi-implicit Euler at 1 kHz)
    const m = craft.mass, fw = toWorld(force), I = craft.I;
    this.specific = [force[0] / m, force[1] / m, force[2] / m];
    v[0] += fw[0] / m * dt; v[1] += fw[1] / m * dt; v[2] += (fw[2] / m - G) * dt;
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
    const L = [I[0] * w[0], I[1] * w[1], I[2] * w[2]];
    const dw = [(torque[0] - (w[1] * L[2] - w[2] * L[1])) / I[0], (torque[1] - (w[2] * L[0] - w[0] * L[2])) / I[1], (torque[2] - (w[0] * L[1] - w[1] * L[0])) / I[2]];
    for (let k = 0; k < 3; k++) w[k] = Math.max(-200, Math.min(200, w[k] + dw[k] * dt));
    const [qw, qx, qy, qz] = this.q, h = dt / 2;
    const q = [qw - h * (qx * w[0] + qy * w[1] + qz * w[2]), qx + h * (qw * w[0] + qy * w[2] - qz * w[1]),
      qy + h * (qw * w[1] - qx * w[2] + qz * w[0]), qz + h * (qw * w[2] + qx * w[1] - qy * w[0])];
    const s = 1 / Math.hypot(...q);
    this.q = q.map((c) => c * s);
    this.t += dt;
  }

  euler() {
    const R = this.rot();
    return [Math.atan2(R[7], R[8]), Math.asin(Math.max(-1, Math.min(1, -R[6]))), Math.atan2(R[3], R[0])];
  }

  /** Noisy, biased, delayed readings: all the sketch ever sees. */
  updateSensors() {
    const s = this.sens, q = this.craft.sensors.q, n = this.rand, b = this.bias;
    const spin = this.rw.reduce((a, r) => a + r, 0) / this.rw.length / 600; // vibration grows with motor speed
    for (let k = 0; k < 3; k++) {
      b.gyro[k] += n.normal() * 2e-6 * q;
      s.gyro[k] = this.w[k] + b.gyro[k] + n.normal() * 0.008 * q * (1 + spin);
      s.accel[k] = this.specific[k] + b.accel[k] + n.normal() * 0.12 * q * (1 + 3 * spin);
    }
    b.baro += -b.baro * LOOP_DT / 60 + n.normal() * 0.004 * q;
    s.baro = this.p[2] - this.padHeight() + b.baro + n.normal() * 0.08 * q;
    const yaw = this.euler()[2] + b.heading + n.normal() * 0.015 * q;
    s.heading = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    s.volts = this.volts + n.normal() * 0.01; s.amps = this.amps + n.normal() * 0.05;
    if (this.tick % 25 === 0) { // GPS: 10 Hz, one sample late
      if (this.gpsNext) { s.gpsP = this.gpsNext.p; s.gpsV = this.gpsNext.v; s.gpsCount++; }
      const err = [0.5, 0.5, 1].map((a) => a * q);
      b.gps = b.gps.map((g, k) => g * Math.exp(-0.1 / 60) + n.normal() * err[k] * Math.sqrt(1 - Math.exp(-0.2 / 60)));
      const pos = [this.p[0], this.p[1], this.p[2] - this.padHeight()];
      this.gpsNext = { p: pos.map((c, k) => c + b.gps[k] + n.normal() * 0.04 * q), v: this.v.map((c) => c + n.normal() * 0.07 * q) };
    }
  }

  padHeight() { return -Math.min(...this.craft.feet.map((f) => f[2])); }

  /** Distance from the craft to the job's target point. */
  distance() { const T = this.job.target; return Math.hypot(this.p[0] - T[0], this.p[1] - T[1], this.p[2] - T[2]); }

  judge(dt) {
    const j = this.job;
    if (this.outcome) return;
    if (j.radius) {
      if (this.distance() <= j.radius) {
        if (this.holdTime === 0) this.event('info', 'Inside the ring: hold it there');
        this.holdTime += dt;
        if (this.holdTime >= j.hold) { this.event('success', `Job done: held position for ${j.hold} s`); this.finish('success', `Held position for ${j.hold} seconds`, 3); }
      } else if (this.holdTime > 0) { if (this.holdTime > 1) this.event('info', `Drifted out after ${this.holdTime.toFixed(1)} s`); this.holdTime = 0; }
      this.bestHold = Math.max(this.bestHold, this.holdTime);
    }
    if (this.t >= j.limit) {
      const text = j.radius ? `Out of time. Best hold: ${this.bestHold.toFixed(1)} s of ${j.hold} s` : 'Flight time limit reached';
      this.event(j.radius ? 'fail' : 'info', text); this.finish(j.radius ? 'failed' : 'ended', text, 0);
    }
  }

  /** Run one 4 ms control period: sensors, sketch, then physics. Returns a recorder sample every fifth call. */
  control(loop) {
    this.wind.update(this.env, this.p[2] - terrain(this.p[0], this.p[1]), LOOP_DT);
    this.updateSensors();
    if (!this.crashed) loop?.();
    const sample = this.tick % Math.round(SAMPLE_DT / LOOP_DT) === 0 ? this.sample() : null;
    for (let k = 0; k < Math.round(LOOP_DT / PHYS_DT); k++) this.step(PHYS_DT);
    this.judge(LOOP_DT);
    this.tick++;
    if (this.t >= this.endAt) this.done = true;
    if (!this.p.every(Number.isFinite)) { this.done = true; this.event('fail', 'The simulation blew up numerically (please report this build)'); }
    return sample;
  }

  sample() {
    const e = this.euler(), s = this.sens, w = this.wind.v;
    return [this.t, ...this.p, ...this.v, ...this.q, ...e, ...this.duty, ...this.thrust, ...w, Math.hypot(...w), s.baro, ...s.gpsP,
      this.volts, this.volts * this.amps, this.soc, Math.max(...this.motorTemp), this.distance(), this.holdTime, this.job.target[2], this.crashed ? 1 : 0, ...this.plots];
  }

  setMotor(i, value) { if (i >= 0 && i < this.duty.length) this.duty[i] = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0; }

  plot(name, value) {
    let i = this.plotNames.indexOf(name);
    if (i < 0) { if (this.plotNames.length >= USER_PLOTS) return; i = this.plotNames.push(name) - 1; }
    this.plots[i] = value;
  }
}
