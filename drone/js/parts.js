// Craft assembly: chosen parts -> a flat list of masses at positions, then total mass, balance and inertia. Also the workshop estimates.
// Body axes: x forward, y left, z up. A rocket stands on the pad with its nose along +z.
import { part, ESP32 } from './catalog.js';
import { airState } from './world.js';
import { assembleCustom, estimateCustom } from './custom.js';

const G = 9.80665, RPM = Math.PI / 30;
export const R_GAS = 8.314462, M_AIR = 0.0289652;
export const AVIONICS_W = ESP32.watts + 1; // the ESP32 plus sensors, GPS and regulator losses
/** Sockets, wiring, and the MOSFET drivers that let an ESP32 pin switch a motor, valve or igniter. */
const CARRIER = 0.04;

// ---- Mass properties
/** Moments of inertia of one part about its own centre. size is [x, y, z] or, for round shapes, [diameter, diameter, height]. */
export function ownInertia(p) {
  if (p.axis && p.axis !== 'up' && p.axis !== 'down' && p.shape !== 'box') { // a round part lying down: work it out upright, then turn it
    const k = p.axis === 'left' || p.axis === 'right' ? 1 : 0, s = [...p.size]; [s[k], s[2]] = [s[2], s[k]];
    const I = ownInertia({ mass: p.mass, size: s, shape: p.shape }); [I[k], I[2]] = [I[2], I[k]]; return I;
  }
  const { mass: m, size: [a, b, c], shape } = p;
  const r = a / 2;
  if (shape === 'tube') return [m * (r * r / 2 + c * c / 12), m * (r * r / 2 + c * c / 12), m * r * r]; // thin wall
  if (shape === 'rod') return [m * (r * r / 4 + c * c / 12), m * (r * r / 4 + c * c / 12), m * r * r / 2]; // solid cylinder
  if (shape === 'cone') return [m * (r * r / 4 + c * c / 18), m * (r * r / 4 + c * c / 18), m * r * r / 2]; // hollow cone, about its centre of mass
  if (shape === 'sphere') return Array(3).fill(m * r * r * 0.4);
  return [m * (b * b + c * c) / 12, m * (a * a + c * c) / 12, m * (a * a + b * b) / 12];
}

/** Total mass, centre of mass, moments of inertia I and products P [xy, xz, yz]. Sets r (position from the centre of mass) on every part.
 *  Tethered parts (a balloon) add mass but swing freely, so they don't add inertia.  */
export function massProperties(parts) {
  const rigid = parts.filter((p) => !p.tethered), m = rigid.reduce((s, p) => s + p.mass, 0);
  const com = [0, 1, 2].map((k) => rigid.reduce((s, p) => s + p.mass * p.pos[k], 0) / m), I = [0, 0, 0], P = [0, 0, 0];
  for (const p of parts) p.r = p.pos.map((v, k) => v - com[k]);
  for (const p of rigid) {
    const [x, y, z] = p.r, o = ownInertia(p);
    I[0] += o[0] + p.mass * (y * y + z * z); I[1] += o[1] + p.mass * (x * x + z * z); I[2] += o[2] + p.mass * (x * x + y * y);
    P[0] += p.mass * x * y; P[1] += p.mass * x * z; P[2] += p.mass * y * z;
  }
  return { mass: parts.reduce((s, p) => s + p.mass, 0), rigidMass: m, com, I, P };
}

// ---- Propellers
/** Static thrust/power coefficients (T = Ct rho n^2 D^4, P = Cp rho n^3 D^5).
 *  Without test data, falls back to an estimate from pitch ratio for two-blade props: Cp follows from Ct at a hover figure of merit of 0.6. */
export function propCoefficients(prop) {
  if (prop.test) return { Ct0: prop.test.Ct0, Cp0: prop.test.Cp0, J0: prop.test.J0 };
  const pr = prop.pitch / prop.D, Ct0 = 0.06 + 0.1 * Math.min(pr, 0.7);
  return { Ct0, Cp0: (Ct0 ** 1.5 * Math.sqrt(2 / Math.PI)) / 0.6, J0: 1.1 * pr + 0.13 };
}
/** How thrust and power change with x = J/J0, as fractions of their static values. Shape matched to the 10 x 4.7 tunnel data. */
export const thrustCurve = (x) => (1 - x) * (1 + 0.45 * x);
export const powerCurve = (x) => (x > 0 ? Math.max(0.1, 1 - 0.6 * x * x) : 1 - 0.2 * x);

/** Steady state of one motor+prop at a given voltage, standing air. */
export function motorSteady(rotor, volts, rho) {
  let lo = 0, hi = volts / rotor.Kt;
  for (let k = 0; k < 50; k++) {
    const w = (lo + hi) / 2, n = w / (2 * Math.PI);
    const Q = rotor.Cp0 * rho * n * n * rotor.D ** 5 / (2 * Math.PI), I = Math.min((volts - w * rotor.Kt) / rotor.R, rotor.Imax);
    if ((I - rotor.I0) * rotor.Kt > Q) lo = w; else hi = w;
  }
  const n = lo / (2 * Math.PI);
  return { w: lo, T: rotor.Ct0 * rho * n * n * rotor.D ** 4, I: Math.min((volts - lo * rotor.Kt) / rotor.R, rotor.Imax) };
}

// ---- Rocket aerodynamics shared by the simulator and the estimates
export const curveAt = (curve, t) => { for (let i = 1; i < curve.length; i++) if (t < curve[i][0]) { const [a, x] = curve[i - 1], [b, y] = curve[i]; return x + (y - x) * (t - a) / (b - a); } return 0; };
/** Lift-curve correction for Mach number (Prandtl-Glauert / Ackeret, capped through the transonic range). */
export const machLift = (M) => Math.min(1.67, 1 / Math.sqrt(Math.max(0.01, Math.abs(1 - M * M))));
/** Zero-lift drag coefficient on the body cross-section: laminar or turbulent skin friction by Reynolds number, base drag, transonic rise. */
export function rocketCd(aero, V, air, burning) {
  const M = V / air.sound, Re = Math.max(1e4, air.rho * V * aero.length / air.mu);
  const cf = (Re < 5e5 ? 1.328 / Math.sqrt(Re) : 0.455 / Math.log10(Re) ** 2.58 - 1700 / Re) / (1 + 0.144 * M * M) ** 0.65;
  const base = (M < 1 ? 0.12 + 0.13 * M * M : 0.25 / M) * (burning ? 0.4 : 1);
  const rise = M < 0.8 ? 0 : M < 1.1 ? ((M - 0.8) / 0.3) ** 2 : 1 / Math.sqrt(M / 1.1);
  return cf * aero.wetted / aero.A * 1.1 + base + aero.noseCd + aero.finCd + 0.03 + rise * 0.35 * aero.wave;
}
/** Ejection charge pressure in a closed bay, ideal gas (R = 22.16 ft lbf/lb R and 3307 R for black powder). */
export const chargePressure = (grams, volume) => grams / 1000 * 119.2 * 1837 / volume;

// ---- Assembly
export function assemble(kind, build) {
  const craft = kind === 'custom' ? assembleCustom(build) : { quad: assembleQuad, rocket: assembleRocket, balloon: assembleBalloon }[kind](build, (slot) => part(kind, slot, build[slot]));
  const mp = massProperties(craft.parts);
  return Object.assign(craft, mp, { kind, build: { ...build } });
}

const adder = (parts) => (type, mass, pos, size, shape = 'box', extra = {}) => { const p = { type, mass, pos, size, shape, ...extra }; parts.push(p); return p; };

function assembleQuad(build, get) {
  const frame = get('frame'), motor = get('motor'), prop = get('prop'), battery = get('battery'), sensors = get('sensors'), rescue = get('rescue');
  const c = frame.arm * Math.SQRT1_2, legH = 0.09 + frame.arm * 0.25, parts = [], add = adder(parts);
  add('hub', frame.mass * 0.45, [0, 0, 0], [0.11, 0.08, 0.03], 'box', { slot: 'frame', cda: [0.0035, 0.0045, 0.009] });
  add('computer', ESP32.mass, [0, 0, 0.03], ESP32.size, 'box', { slot: 'esp32' });
  add('carrier', CARRIER, [0, 0, 0.02], [0.06, 0.05, 0.006], 'box', { slot: 'esp32' });
  add('sensors', sensors.mass, [-0.02, 0, 0.055], [0.04, 0.04, 0.015], 'rod', { slot: 'sensors', cda: [0.0006, 0.0006, 0.0015] });
  const bs = battery.size;
  add('battery', battery.mass, [build.batteryX || 0, 0, -0.02 - bs[2] / 2], bs, 'box', { slot: 'battery', cda: [bs[1] * bs[2], bs[0] * bs[2], bs[0] * bs[1] * 0.5] });
  // 0 front-left, 1 front-right, 2 rear-left, 3 rear-right. spin +1 is counter-clockwise from above.
  const corners = [[1, 1, -1], [1, -1, 1], [-1, 1, 1], [-1, -1, -1]], Kt = 1 / (motor.kv * RPM), co = propCoefficients(prop), contacts = [];
  corners.forEach(([sx, sy, spin], i) => {
    const m = [sx * c, sy * c, 0.012];
    add('arm', frame.mass * 0.1375, [m[0] / 2, m[1] / 2, 0], [c, c, 0.016], 'box', { slot: 'frame', cda: [c * 0.014, c * 0.014, frame.arm * 0.018] });
    add('motor', motor.mass, m, [motor.radius * 2, motor.radius * 2, motor.height], 'rod', { slot: 'motor', cda: [0.0008, 0.0008, 0.0005] });
    const hub = [m[0], m[1], m[2] + motor.height / 2 + 0.008];
    add('rotor', prop.mass, hub, [prop.D * 0.7, prop.D * 0.7, 0.004], 'rod', {
      slot: 'prop', index: i, spin, D: prop.D, ...co, Kt, R: motor.R, I0: motor.I0, Imax: motor.Imax,
      J: prop.mass * prop.D ** 2 / 12 + motor.mass * 0.5 * motor.radius ** 2 * 0.8, heatCap: motor.mass * 500,
    });
    add('leg', 0.015, [m[0] * 0.62, m[1] * 0.62, -legH / 2], [0.01, 0.01, legH], 'rod', { slot: 'frame', cda: [0.0008, 0.0008, 0] });
    contacts.push({ pos: [m[0] * 0.62, m[1] * 0.62, -legH], ok: true }, { pos: hub, ok: false });
  });
  if (!rescue.none) {
    add('chute', rescue.mass, [0, 0, 0.09], [0.06, 0.06, 0.05], 'rod', { slot: 'rescue', channel: 0, D: rescue.D, Cd: rescue.Cd, strength: rescue.strength, line: rescue.D * 1.2 });
    add('charge', 0.005, [0, 0, 0.07], [0.02, 0.02, 0.01], 'rod', { slot: 'rescue', channel: 0, grams: 0.3, volume: 0.0003 });
  }
  const problems = prop.D * 1.04 > 2 * c ? [`${prop.name} propellers would hit each other on the ${frame.name} frame.`] : [];
  return { parts, contacts, battery, sensors, problems, safeSpeed: 3, floats: false, viewSize: frame.arm + prop.D / 2, sampleDt: 0.02, physDt: 0.001 };
}

function assembleRocket(build, get) {
  const nose = get('nose'), body = get('body'), fins = get('fins'), srm = get('srm'), battery = get('battery'), sensors = get('sensors'), servo = get('finServo');
  const L = build.length, D = body.od, r = D / 2, A = Math.PI * r * r, parts = [], add = adder(parts), problems = [];
  const Ln = nose.ratio * D, tip = L + Ln, noseMass = 0.05 + Math.PI * r * Math.hypot(r, Ln) * 2.6; // about 2.5 mm of plastic
  if (srm.dia > body.bore - 0.002) problems.push(`The ${srm.name} is ${(srm.dia * 1000).toFixed(0)} mm wide and does not fit inside the ${body.name} tube.`);
  if (srm.len > L * 0.62) problems.push(`The ${srm.name} is ${(srm.len * 100).toFixed(0)} cm long. Make the body at least ${(srm.len / 0.62).toFixed(2)} m.`);
  add('nose', noseMass, [0, 0, L + Ln / 3], [D, D, Ln], 'cone', { slot: 'nose', shapeName: nose.shape });
  if (build.ballast > 0) add('ballast', +build.ballast, [0, 0, L + Ln * 0.35], [D * 0.5, D * 0.5, 0.04], 'rod', { slot: 'nose' });
  add('tube', body.kgm * L * 1.18, [0, 0, L / 2], [D, D, L], 'tube', { slot: 'body' }); // 18% extra for couplers, rings and glue
  const root = fins.root * D, tipC = fins.tip * D, span = fins.span * D, sweep = fins.sweep * D, area = (root + tipC) / 2 * span, thick = 0.0024 + D * 0.008;
  const midLine = Math.hypot(span, sweep + (tipC - root) / 2);
  // Barrowman: normal-force slope of the whole set, shared between fins (each fin sees cos^2 of the angle, which sums to n/2)
  const setSlope = (1 + r / (span + r)) * 4 * fins.n * (span / D) ** 2 / (1 + Math.sqrt(1 + (2 * midLine / (root + tipC)) ** 2));
  const xf = sweep / 3 * (root + 2 * tipC) / (root + tipC) + (root + tipC - root * tipC / (root + tipC)) / 6; // aerodynamic centre behind the root leading edge
  const finZ = 0.01 + root;
  for (let i = 0; i < fins.n; i++) {
    const a = 2 * Math.PI * i / fins.n, e = [Math.cos(a), Math.sin(a)], rho = r + span * 0.4;
    add('fin', area * thick * 1850, [e[0] * rho, e[1] * rho, finZ - root * 0.55], [thick, span, root], 'box', { slot: 'fins', index: i, angle: a, slope: setSlope / (fins.n / 2), area, cp: [e[0] * rho, e[1] * rho, finZ - xf], root, tipC, span, sweep, thick, foot: finZ, chord: (root + tipC) / 2 });
    if (!servo.none) add('servo', servo.mass, [e[0] * r * 0.6, e[1] * r * 0.6, finZ - root * 0.4], [0.012, 0.023, 0.025], 'box', { slot: 'finServo', index: i, torque: servo.torque, rate: servo.rate, watts: servo.watts });
  }
  add('srm', srm.mass, [0, 0, srm.len / 2], [srm.dia, srm.dia, srm.len], 'rod', { slot: 'srm', ign: -1, dir: [0, 0, 1], curve: srm.curve, impulse: srm.impulse, dry: srm.mass - srm.propellant, propellant: srm.propellant, name: srm.name });
  const bay = L - srm.len, zAv = srm.len + bay * 0.5, bayL = Math.max(0.05, bay * 0.35), vol = Math.PI * body.bore ** 2 / 4 * bayL;
  add('computer', ESP32.mass, [0.008, 0, zAv], [0.012, 0.028, 0.055], 'box', { slot: 'esp32' });
  add('carrier', CARRIER + 0.06, [0, 0, zAv], [0.006, body.bore * 0.7, 0.12], 'box', { slot: 'esp32' }); // on a plywood sled
  add('sensors', sensors.mass, [0, 0, zAv + 0.03], [0.03, 0.03, 0.02], 'box', { slot: 'sensors' });
  add('battery', battery.mass, [0, 0, zAv - 0.03], [battery.size[1], battery.size[2], battery.size[0]], 'box', { slot: 'battery' });
  [['drogue', 'charge0', srm.len + bay * 0.2], ['main', 'charge1', srm.len + bay * 0.82]].forEach(([c, q, z], channel) => {
    const ch = get(c), gr = get(q);
    add('chute', ch.mass, [0, 0, z], [body.bore * 0.8, body.bore * 0.8, bayL * 0.6], 'rod', { slot: c, channel, D: ch.D, Cd: ch.Cd, strength: ch.strength, line: ch.D * 1.4 + (channel ? 1 : 2.5), attach: [0, 0, channel ? L : zAv] });
    add('charge', gr.mass, [0, 0, z + (channel ? -0.3 : 0.3) * bayL], [0.015, 0.015, 0.03], 'rod', { slot: q, channel, grams: gr.grams, volume: vol });
  });
  const aero = { A, D, length: tip, wetted: Math.PI * D * (L + Ln * 0.67) + 2 * area * fins.n, noseCd: nose.cd, finCd: fins.n * 0.012, wave: nose.wave, side: D * (L + Ln * 0.6), mid: (L + Ln * 0.6) / 2, noseCp: tip - nose.cp * Ln };
  const setCp = finZ - xf, cp = (2 * aero.noseCp + setSlope * setCp) / (2 + setSlope);
  const contacts = [0, 1, 2, 3].map((i) => ({ pos: [r * Math.cos(i * Math.PI / 2), r * Math.sin(i * Math.PI / 2), 0], ok: true }));
  contacts.push({ pos: [0, 0, tip], ok: true }, { pos: [r, 0, L * 0.7], ok: true }, { pos: [-r, 0, L * 0.7], ok: true }, { pos: [0, r, L * 0.7], ok: true }, { pos: [0, -r, L * 0.7], ok: true });
  return { parts, contacts, aero, cp, battery, sensors, servo, srm, problems, rail: { length: 2.4, tilt: (build.rail || 0) * Math.PI / 180 }, safeSpeed: 9, floats: true, viewSize: tip * 0.62, sampleDt: 0.02, physDt: 0.001 };
}

function assembleBalloon(build, get) {
  const env = get('envelope'), gas = get('gas'), box = get('box'), ch = get('main'), battery = get('battery'), sensors = get('sensors'), wire = get('burnwire'), valve = get('valve'), pump = get('pump');
  const parts = [], add = adder(parts), problems = [], [bx, by, bz] = box.size;
  add('box', box.mass, [0, 0, 0], box.size, 'box', { slot: 'box', cda: [by * bz * 1.05, bx * bz * 1.05, bx * by * 1.05] });
  add('computer', ESP32.mass, [0.02, 0, -bz * 0.12], ESP32.size, 'box', { slot: 'esp32' });
  add('carrier', CARRIER, [0.02, 0, -bz * 0.18], [0.06, 0.05, 0.006], 'box', { slot: 'esp32' });
  add('sensors', sensors.mass, [-0.02, 0, bz * 0.2], [0.04, 0.04, 0.015], 'box', { slot: 'sensors' });
  add('battery', battery.mass, [0, 0, -bz * 0.32], battery.size, 'box', { slot: 'battery' });
  if (!pump.none) add('pump', pump.mass, [0, by * 0.2, -bz * 0.05], [0.06, 0.03, 0.04], 'box', { slot: 'pump', flow: pump.flow, head: pump.head, watts: pump.watts });
  if (!valve.none) add('valve', valve.mass, [0, -by * 0.2, bz * 0.1], [0.025, 0.025, 0.04], 'rod', { slot: 'valve', orifice: valve.orifice, watts: valve.watts });
  if (!wire.none) add('burnwire', wire.mass, [0, 0, bz / 2 + 0.01], [0.03, 0.01, 0.01], 'box', { slot: 'burnwire', ohms: wire.ohms, d: wire.d, len: wire.len });
  add('chute', ch.mass, [0, 0, bz / 2 + 0.05], [0.1, 0.1, 0.06], 'rod', { slot: 'main', channel: 0, auto: true, D: ch.D, Cd: ch.Cd, strength: ch.strength, line: ch.D * 1.3, attach: [0, 0, bz / 2] });
  const payload = parts.reduce((s, p) => s + p.mass, 0) + env.mass, air = airState({ temp: 15, elevation: 0 }, 0);
  const lift = payload * (1 + build.fill), rhoGas = air.p * gas.M / (R_GAS * air.T), V0 = lift / (air.rho - rhoGas), gasMass = V0 * rhoGas;
  const vMax = Math.PI / 6 * (env.kind === 'latex' ? env.burst : env.D) ** 3;
  if (V0 > vMax * 0.98) problems.push(env.kind === 'latex' ? 'That much gas would burst this balloon on the ground.' : 'This envelope is too small to lift that much. Use a bigger one, a lighter payload or less free lift.');
  add('envelope', env.mass + gasMass, [0, 0, bz / 2 + 4], [2, 2, 2], 'sphere', { slot: 'envelope', tethered: true, film: env.mass, gasMass, airMass: 0, M: gas.M, kind: env.kind, vMax, limit: env.limit ?? Infinity, attach: [0, 0, bz / 2], mass0V: V0 });
  const contacts = [[1, 1], [1, -1], [-1, 1], [-1, -1]].flatMap(([x, y]) => [-1, 1].map((z) => ({ pos: [x * bx / 2, y * by / 2, z * bz / 2], ok: true })));
  return { parts, contacts, battery, sensors, problems, payload, safeSpeed: 8, floats: true, hold: 2, viewSize: 3.1, sampleDt: 0.2, physDt: 0.004 };
}

/** Lifting volume and pressure state of an envelope in given air. */
export function envelopeState(e, air) {
  const free = (e.gasMass / e.M + e.airMass / M_AIR) * R_GAS * air.T / air.p, V = Math.min(free, e.vMax);
  return { V, over: free > e.vMax ? air.p * (free / e.vMax - 1) : 0, D: Math.cbrt(6 * V / Math.PI), full: free / e.vMax };
}
/** Sphere drag, falling through the laminar-to-turbulent "drag crisis". */
export const sphereCd = (Re) => 0.47 - 0.24 / (1 + Math.exp(-(Re - 3.4e5) / 5e4));

// ---- Workshop estimates, from the same formulas the simulator uses
export function estimate(craft, weather) {
  const air = airState(weather, 0);
  return { quad: estimateQuad, rocket: estimateRocket, balloon: estimateBalloon, custom: estimateCustom }[craft.kind](craft, air, weather);
}

function estimateQuad(craft, { rho }) {
  const rotors = craft.parts.filter((p) => p.type === 'rotor'), r = rotors[0], T = craft.mass * G / 4;
  const n = Math.sqrt(T / (r.Ct0 * rho * r.D ** 4)), w = 2 * Math.PI * n, Q = r.Cp0 * rho * n * n * r.D ** 5 / (2 * Math.PI);
  const I = Q / r.Kt + r.I0, V = I * r.R + w * r.Kt, power = 4 * V * I + AVIONICS_W, vNom = craft.battery.cells * 3.8;
  const hover = V / (vNom - (power / vNom) * craft.battery.R);
  let vFull = craft.battery.cells * 4.1, full; // full throttle, with battery sag
  for (let k = 0; k < 30; k++) { full = motorSteady(r, vFull, rho); vFull += 0.4 * (craft.battery.cells * 4.1 - full.I * 4 * craft.battery.R - vFull); }
  const twr = full.T / T, wh = craft.battery.cells * 3.7 * craft.battery.ah, canFly = twr > 1.05 && hover < 0.97 && I < r.Imax, minutes = canFly ? 0.8 * wh / power * 60 : 0, mm = Math.round(craft.com[0] * 1000);
  return {
    mass: craft.mass, hover: Math.min(hover, 1), power, twr, wh, minutes, canFly,
    warn: !canFly ? 'This build cannot lift itself in this air.' : twr < 1.6 ? 'Very little spare lift: it will struggle to climb and steer in wind.' : '',
    stats: [['Weight', `${craft.mass.toFixed(2)} kg`], ['Hover throttle', canFly ? `${Math.round(hover * 100)}%` : '–'], ['Lift / weight', `${twr.toFixed(1)}×`], ['Hover power', canFly ? `${Math.round(power)} W` : '–'], ['Hover time', canFly ? `${Math.round(minutes)} min` : '–'], ['Balance', Math.abs(mm) < 2 ? 'centred' : `${Math.abs(mm)} mm ${mm > 0 ? 'nose' : 'tail'}-heavy`]],
  };
}

function estimateRocket(craft, air0, weather) {
  const m = craft.parts.find((p) => p.type === 'srm'), chutes = craft.parts.filter((p) => p.type === 'chute'), stability = (craft.com[2] - craft.cp) / craft.aero.D;
  let v = 0, h = 0, t = 0, used = 0, railV = 0, vMax = 0, mach = 0;
  while (t < 120) { // straight up, no wind
    const F = curveAt(m.curve, t), air = airState(weather, h), mass = craft.mass - m.propellant * Math.min(1, used / m.impulse), dt = 0.01;
    const a = F / mass - G - Math.sign(v) * 0.5 * air.rho * v * v * rocketCd(craft.aero, Math.abs(v) + 0.1, air, F > 0) * craft.aero.A / mass;
    used += F * dt; v = h <= 0 && a < 0 && v <= 0 ? 0 : v + a * dt; h += v * dt; t += dt;
    if (!railV && h > craft.rail.length) railV = v;
    vMax = Math.max(vMax, v); mach = Math.max(mach, v / air.sound);
    if (v < 0 || (t > 3 && h <= 0)) break;
  }
  const end = craft.mass - m.propellant, landing = Math.sqrt(2 * end * G / (air0.rho * chutes.reduce((s, c) => s + c.Cd * Math.PI * c.D ** 2 / 4, 0))), twr = Math.max(...m.curve.map((p) => p[1])) / (craft.mass * G);
  const weak = craft.parts.filter((p) => p.type === 'charge').map((c) => ({ c, kPa: chargePressure(c.grams, c.volume) / 1000 })), bad = weak.find(({ kPa }) => kPa < 55 || kPa > 415);
  const warn = h < 5 ? 'This motor is too weak to lift the rocket.' : stability < 1 ? 'Unstable: the centre of pressure is too far forward. Use bigger fins, a longer body or nose weight.' : railV < 14 ? 'It leaves the rail slowly, so wind can tip it over. Use a motor with a harder kick.'
    : bad ? `The ${bad.c.channel ? 'main' : 'drogue'} charge makes ${Math.round(bad.kPa)} kPa: ${bad.kPa < 55 ? 'too little to push the parachute out (aim for 70 to 200)' : 'enough to wreck the parachute (aim for 70 to 200)'}.` : landing > 7 ? 'It will land hard. Use a bigger main parachute.' : '';
  return { hover: 0, canFly: h > 5, apogee: h, stability, railV, landing, warn, pressures: weak.map((x) => x.kPa),
    stats: [['Weight', `${craft.mass.toFixed(2)} kg`], ['Peak altitude', `${Math.round(h)} m`], ['Top speed', mach > 0.9 ? `Mach ${mach.toFixed(2)}` : `${Math.round(vMax)} m/s`], ['Stability', `${stability.toFixed(1)} cal`], ['Rail exit', `${Math.round(railV)} m/s`], ['Peak thrust / weight', `${twr.toFixed(1)}×`], ['Landing speed', `${landing.toFixed(1)} m/s`], ['Charge pressure', weak.map((x) => Math.round(x.kPa)).join(' / ') + ' kPa'], ['Certification', `Level ${craft.srm.level}`]] };
}

function estimateBalloon(craft, air0, weather) {
  const e = craft.parts.find((p) => p.type === 'envelope'), ch = craft.parts.find((p) => p.type === 'chute'), w = craft.parts.find((p) => p.type === 'burnwire'), hang = craft.mass - e.mass;
  const s0 = envelopeState(e, air0), free = s0.V * air0.rho - craft.mass, ascent = free > 0 ? Math.sqrt(2 * free * G / (air0.rho * 0.3 * Math.PI * s0.D ** 2 / 4)) : 0;
  let top = 0, how = 'float';
  for (let h = 0; h < 45000; h += 25) { const air = airState(weather, h), s = envelopeState(e, air); if (s.V * air.rho < craft.mass) break; if (s.full >= 1 && (e.kind === 'latex' || s.over > e.limit)) { how = 'burst'; break; } top = h; }
  const landing = Math.sqrt(2 * hang * G / (air0.rho * ch.Cd * Math.PI * ch.D ** 2 / 4)), V = craft.battery.cells * 3.8, heat = w ? V * V / w.ohms : 0, wireT = w ? 15 + heat / (Math.PI * w.d * w.len * 300) : 0;
  const warn = free <= 0 ? 'Not enough gas to lift off.' : e.kind === 'latex' && craft.parts.some((p) => p.type === 'pump') ? 'The air pump does nothing useful in a stretchy latex balloon: it only adds ballast in a fixed-size superpressure envelope.' : wireT > 1400 ? 'The burn wire will melt before it cuts the line. Use a longer or thinner wire, or fewer battery cells.' : w && wireT < 280 ? 'The burn wire will not get hot enough to cut the line.' : landing > 7 ? 'It will land hard. Use a bigger parachute.' : '';
  return { hover: 0, canFly: free > 0, top, how, ascent, landing, wireT, warn,
    stats: [['All-up weight', `${craft.mass.toFixed(2)} kg`], [how === 'burst' ? 'Bursts at' : 'Floats at', top > 9999 ? `${(top / 1000).toFixed(1)} km` : `${Math.round(top)} m`], ['Climb rate', `${ascent.toFixed(1)} m/s`], ['Gas at launch', `${s0.V.toFixed(1)} m³`], ['Hanging weight', `${hang.toFixed(2)} kg`], ['Landing speed', `${landing.toFixed(1)} m/s`]] };
}
