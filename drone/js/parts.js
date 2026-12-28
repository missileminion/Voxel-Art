// Parts catalogue, craft assembly and workshop estimates.
// Body axes: x forward, y left, z up. SI units throughout.
//
// Motor, battery and frame numbers are representative of their class, not one manufacturer's datasheet.
// Propeller data is measured where `test` is set: UIUC Propeller Data Site, m-selig.ae.illinois.edu/props (volumes 1 and 2),
// static CT and CP near hover speed and the advance ratio J0 where thrust reaches zero.

const INCH = 0.0254;
const RPM = Math.PI / 30;

export const CATALOG = {
  frame: [
    { id: 'f5', name: 'Compact 220', note: 'Up to 6" props', arm: 0.11, mass: 0.12 },
    { id: 'f10', name: 'Standard 450', note: 'Up to 11" props', arm: 0.225, mass: 0.28 },
    { id: 'f15', name: 'Heavy 660', note: 'Up to 17" props', arm: 0.33, mass: 0.52 },
  ],
  motor: [
    { id: 'm2300', name: '2207 · 2300 Kv', note: 'Fast, for small props', mass: 0.032, kv: 2300, R: 0.05, I0: 1.2, Imax: 35, radius: 0.014, height: 0.02 },
    { id: 'm920', name: '2213 · 920 Kv', note: 'All-rounder', mass: 0.055, kv: 920, R: 0.12, I0: 0.5, Imax: 20, radius: 0.014, height: 0.026 },
    { id: 'm370', name: '4010 · 370 Kv', note: 'Slow and strong, for big props', mass: 0.105, kv: 370, R: 0.16, I0: 0.4, Imax: 22, radius: 0.023, height: 0.022 },
  ],
  prop: [
    { id: 'p5', name: '5 × 4.9', D: 5, pitch: 4.92, mass: 0.004, test: { Ct0: 0.135, Cp0: 0.104, J0: 0.91 } },
    { id: 'p8', name: '8 × 4', D: 8, pitch: 4, mass: 0.008, test: { Ct0: 0.0955, Cp0: 0.04, J0: 0.67 } },
    { id: 'p10', name: '10 × 4.7', D: 10, pitch: 4.7, mass: 0.012, test: { Ct0: 0.118, Cp0: 0.0475, J0: 0.655 } },
    { id: 'p15', name: '15 × 5', D: 15, pitch: 5, mass: 0.026 },
  ].map((p) => ({ ...p, note: `${p.D}" across`, D: p.D * INCH, pitch: p.pitch * INCH })),
  battery: [
    { id: 'b4s15', name: '4S 1500 mAh', cells: 4, ah: 1.5, mass: 0.18, R: 0.014, size: [0.075, 0.035, 0.032] },
    { id: 'b3s50', name: '3S 5000 mAh', cells: 3, ah: 5, mass: 0.38, R: 0.011, size: [0.14, 0.045, 0.026] },
    { id: 'b4s50', name: '4S 5000 mAh', cells: 4, ah: 5, mass: 0.5, R: 0.014, size: [0.14, 0.045, 0.034] },
    { id: 'b6s80', name: '6S 8000 mAh', cells: 6, ah: 8, mass: 1.15, R: 0.014, size: [0.17, 0.065, 0.055] },
  ].map((b) => ({ ...b, note: `${Math.round(b.cells * 3.7 * b.ah)} Wh` })),
  sensors: [
    { id: 's1', name: 'Hobby grade', note: 'Noisy, cheap', mass: 0.03, q: 1 },
    { id: 's2', name: 'Survey grade', note: 'About 3× cleaner', mass: 0.075, q: 0.33 },
  ],
};

export const SLOTS = [
  ['frame', 'Frame'], ['motor', 'Motors (4)'], ['prop', 'Propellers (4)'], ['battery', 'Battery'], ['sensors', 'Sensors'],
];

export const DEFAULT_BUILD = { frame: 'f10', motor: 'm920', prop: 'p10', battery: 'b4s50', sensors: 's1', batteryX: 0 };

export const part = (slot, id) => CATALOG[slot].find((p) => p.id === id) ?? CATALOG[slot][0];

/** Static thrust/power coefficients (T = Ct rho n^2 D^4, P = Cp rho n^3 D^5).
 *  Without test data, falls back to an estimate from pitch ratio for thin two-blade props: Cp follows from Ct at a hover figure of merit of 0.6. */
export function propCoefficients(prop) {
  if (prop.test) return prop.test;
  const pr = prop.pitch / prop.D;
  const Ct0 = 0.06 + 0.1 * Math.min(pr, 0.7);
  const Cp0 = (Ct0 ** 1.5 * Math.sqrt(2 / Math.PI)) / 0.6;
  return { Ct0, Cp0, J0: 1.1 * pr + 0.13 }; // J0: advance ratio of zero thrust
}

const boxInertia = (m, [a, b, c]) => [m * (b * b + c * c) / 12, m * (a * a + c * c) / 12, m * (a * a + b * b) / 12];

/** Turn a build (chosen part ids) into a flat list of parts at positions, then total mass, balance and inertia.
 *  The simulator only ever sees this list, so other vehicle types can supply their own. */
export function assemble(build) {
  const frame = part('frame', build.frame), motor = part('motor', build.motor), prop = part('prop', build.prop);
  const battery = part('battery', build.battery), sensors = part('sensors', build.sensors);
  const c = frame.arm * Math.SQRT1_2;
  const legH = 0.09 + frame.arm * 0.25;
  const parts = [];
  const add = (type, mass, pos, size, cda = [0, 0, 0], extra = {}) => parts.push({ type, mass, pos, size, cda, ...extra });

  add('hub', frame.mass * 0.45, [0, 0, 0], [0.11, 0.08, 0.03], [0.0035, 0.0045, 0.009]);
  add('computer', 0.06, [0, 0, 0.025], [0.05, 0.05, 0.015]);
  add('sensors', sensors.mass, [-0.02, 0, 0.055], [0.04, 0.04, 0.015], [0.0006, 0.0006, 0.0015]);
  const bs = battery.size;
  add('battery', battery.mass, [build.batteryX || 0, 0, -0.02 - bs[2] / 2], bs, [bs[1] * bs[2], bs[0] * bs[2], bs[0] * bs[1] * 0.5]);

  // 0 front-left, 1 front-right, 2 rear-left, 3 rear-right. spin +1 is counter-clockwise from above.
  const corners = [[1, 1, -1], [1, -1, 1], [-1, 1, 1], [-1, -1, -1]];
  const Kt = 1 / (motor.kv * RPM);
  const co = propCoefficients(prop);
  corners.forEach(([sx, sy, spin], i) => {
    const m = [sx * c, sy * c, 0.012];
    add('arm', frame.mass * 0.1375, [m[0] / 2, m[1] / 2, 0], [c, c, 0.016], [c * 0.014, c * 0.014, frame.arm * 0.018]);
    add('motor', motor.mass, m, [motor.radius * 2, motor.radius * 2, motor.height], [0.0008, 0.0008, 0.0005]);
    add('rotor', prop.mass, [m[0], m[1], m[2] + motor.height / 2 + 0.008], [prop.D * 0.7, prop.D * 0.7, 0.004], [0, 0, 0], {
      index: i, spin, D: prop.D, ...co, Kt, R: motor.R, I0: motor.I0, Imax: motor.Imax,
      J: prop.mass * prop.D ** 2 / 12 + motor.mass * 0.5 * motor.radius ** 2 * 0.8, heatCap: motor.mass * 500,
    });
    add('leg', 0.015, [m[0] * 0.62, m[1] * 0.62, -legH / 2], [0.01, 0.01, legH], [0.0008, 0.0008, 0]);
  });

  const mass = parts.reduce((s, p) => s + p.mass, 0);
  const com = [0, 1, 2].map((k) => parts.reduce((s, p) => s + p.mass * p.pos[k], 0) / mass);
  // Products of inertia are negligible here: every craft is left/right symmetric and nearly flat.
  const I = [0, 0, 0];
  for (const p of parts) {
    const r = p.pos.map((v, k) => v - com[k]);
    p.r = r;
    const b = boxInertia(p.mass, p.size);
    I[0] += b[0] + p.mass * (r[1] ** 2 + r[2] ** 2);
    I[1] += b[1] + p.mass * (r[0] ** 2 + r[2] ** 2);
    I[2] += b[2] + p.mass * (r[0] ** 2 + r[1] ** 2);
  }
  const feet = corners.map(([sx, sy]) => [sx * c * 0.62 - com[0], sy * c * 0.62 - com[1], -legH - com[2]]);
  const span = 2 * c;
  const problems = [];
  if (prop.D * 1.04 > span) problems.push(`${prop.name} propellers would hit each other on the ${frame.name} frame.`);
  return { build: { ...build }, parts, mass, com, I, feet, legH, battery, sensors, frame, motor, prop, problems };
}

/** How thrust and power change with x = J/J0, as fractions of their static values. Shape matched to the 10 x 4.7 tunnel data. */
export const thrustCurve = (x) => (1 - x) * (1 + 0.45 * x);
export const powerCurve = (x) => (x > 0 ? Math.max(0.1, 1 - 0.6 * x * x) : 1 - 0.2 * x);

/** Steady state of one motor+prop at a given voltage, standing air. */
export function motorSteady(rotor, volts, rho) {
  let lo = 0, hi = volts / rotor.Kt;
  for (let k = 0; k < 50; k++) {
    const w = (lo + hi) / 2;
    const n = w / (2 * Math.PI);
    const Q = rotor.Cp0 * rho * n * n * rotor.D ** 5 / (2 * Math.PI);
    const I = Math.min((volts - w * rotor.Kt) / rotor.R, rotor.Imax);
    if ((I - rotor.I0) * rotor.Kt > Q) lo = w; else hi = w;
  }
  const n = lo / (2 * Math.PI);
  return { w: lo, T: rotor.Ct0 * rho * n * n * rotor.D ** 4, I: Math.min((volts - lo * rotor.Kt) / rotor.R, rotor.Imax) };
}

export const AVIONICS_W = 4;

/** Back-of-envelope numbers for the workshop panel, from the same model the simulator uses. */
export function estimate(craft, rho = 1.225) {
  const rotors = craft.parts.filter((p) => p.type === 'rotor');
  const r = rotors[0];
  const T = craft.mass * 9.80665 / rotors.length;
  const n = Math.sqrt(T / (r.Ct0 * rho * r.D ** 4)), w = 2 * Math.PI * n;
  const Q = r.Cp0 * rho * n * n * r.D ** 5 / (2 * Math.PI);
  const I = Q / r.Kt + r.I0, V = I * r.R + w * r.Kt;
  const power = rotors.length * V * I + AVIONICS_W;
  const vNom = craft.battery.cells * 3.8;
  const vb = vNom - (power / vNom) * craft.battery.R;
  const hover = V / vb;
  // Full throttle, with battery sag.
  let vFull = craft.battery.cells * 4.1, full;
  for (let k = 0; k < 30; k++) {
    full = motorSteady(r, vFull, rho);
    vFull += 0.4 * (craft.battery.cells * 4.1 - full.I * rotors.length * craft.battery.R - vFull);
  }
  const twr = full.T / T;
  const wh = craft.battery.cells * 3.7 * craft.battery.ah;
  const canFly = twr > 1.05 && hover < 0.97 && I < r.Imax;
  return { mass: craft.mass, hover: Math.min(hover, 1), power, twr, wh, minutes: canFly ? 0.8 * wh / power * 60 : 0, canFly, comX: craft.com[0], rpm: w / RPM };
}
