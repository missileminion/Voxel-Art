// The parts database. SI units unless a name says otherwise.
// `est: true` marks a figure that is typical for its class rather than taken from a datasheet or test.
// Sources: motors thrustcurve.org; propellers UIUC Propeller Data Site; latex balloons kaymont.com (Totex) product pages;
// airframe tubes locprecision.com; nichrome Remington Industries Ni80 data sheet; pumps Evelta, Diann Bao and Kamoer data sheets;
// valves Parker and Kuhnke data sheets; servos published SG90 / MG90S / MG996R / DS3218 specifications.
import MOTORS from '../data/motors.js';
import PROPS from '../data/props.js';

const INCH = 0.0254, FT = 0.3048;
const g = (m) => (m < 1 ? `${+(m * 1000).toFixed(m < 0.01 ? 1 : 0)} g` : `${m.toFixed(2)} kg`);
const NONE = (note) => ({ id: 'none', name: 'None', note, mass: 0, none: true });

// ---- Shared
const sensors = [
  { id: 's0', name: 'Bare chip', note: 'Very noisy', mass: 0.012, q: 1.8, est: true },
  { id: 's1', name: 'Hobby grade', note: 'Noisy, cheap', mass: 0.03, q: 1, est: true },
  { id: 's2', name: 'Survey grade', note: 'About 3× cleaner', mass: 0.075, q: 0.33, est: true },
];
const lipo = (cells, mah, mass, R, size) => ({ id: `b${cells}s${mah}`, name: `${cells}S ${mah} mAh`, note: `${(cells * 3.7 * mah / 1000).toFixed(mah < 1000 ? 1 : 0)} Wh`, cells, ah: mah / 1000, mass, R, size, est: true });
const smallBattery = [lipo(2, 300, 0.02, 0.09, [0.04, 0.02, 0.012]), lipo(2, 850, 0.052, 0.045, [0.055, 0.03, 0.015]), lipo(3, 850, 0.075, 0.06, [0.055, 0.03, 0.022]), lipo(3, 2200, 0.185, 0.025, [0.105, 0.034, 0.025]), lipo(4, 5000, 0.5, 0.014, [0.14, 0.045, 0.034])];

// Flat sheets Cd 0.75, domed canopies 1.5 (referenced to canopy area). Weight and strength are typical of ripstop nylon.
const chute = (inch, dome) => {
  const D = inch * INCH, A = Math.PI * D * D / 4;
  return { id: `c${inch}${dome ? 'd' : 'f'}`, name: `${inch}" ${dome ? 'domed' : 'flat'}`, D, Cd: dome ? 1.5 : 0.75, mass: 0.006 + A * (dome ? 0.11 : 0.075), strength: (dome ? 900 : 450) * Math.sqrt(inch / 24), note: `Cd ${dome ? 1.5 : 0.75}`, est: true };
};
const chutes = [chute(12, 0), chute(18, 0), chute(24, 0), chute(36, 0), chute(48, 0), chute(18, 1), chute(24, 1), chute(36, 1), chute(48, 1), chute(60, 1), chute(72, 1), chute(96, 1), chute(120, 1)];
const servo = (id, name, mass, kgcm, s60) => ({ id, name, mass, torque: kgcm * 0.0980665, rate: 60 / s60, watts: kgcm * 0.6, note: `${kgcm} kg·cm, ${s60} s/60°` });
// The one and only flight computer.
export const ESP32 = { id: 'esp32', name: 'ESP32 dev board', note: 'Flight computer', mass: 0.01, watts: 0.5, size: [0.055, 0.028, 0.012], est: true };
const servos = [servo('sg90', 'SG90', 0.009, 1.2, 0.12), servo('mg90s', 'MG90S', 0.0134, 2.2, 0.08), servo('mg996r', 'MG996R', 0.055, 9.4, 0.17), { ...servo('ds3218', 'DS3218', 0.06, 20, 0.14), est: true }];

// ---- Quadcopter
const frame = [['f5', 'Compact 220', 0.11, 0.12, 6], ['f8', 'Mid 330', 0.165, 0.19, 8], ['f10', 'Standard 450', 0.225, 0.28, 11], ['f12', 'Wide 550', 0.275, 0.4, 14], ['f15', 'Heavy 660', 0.33, 0.52, 17]]
  .map(([id, name, arm, mass, max]) => ({ id, name, arm, mass, note: `Up to ${max}" props`, est: true }));
const em = (id, name, kv, mass, R, I0, Imax, radius, height, note) => ({ id, name: `${name} · ${kv} Kv`, kv, mass, R, I0, Imax, radius, height, note, est: true });
const emotor = [
  em('m2300', '2207', 2300, 0.032, 0.05, 1.2, 35, 0.014, 0.02, 'Fast, for 5" props'), em('m1700', '2207', 1700, 0.033, 0.085, 0.9, 32, 0.014, 0.02, '5" props on 6S'),
  em('m1300', '2806', 1300, 0.047, 0.065, 0.9, 35, 0.017, 0.02, '7 to 8" props'), em('m920', '2213', 920, 0.055, 0.12, 0.5, 20, 0.014, 0.026, 'All-rounder, 8 to 10"'),
  em('m700', '2814', 700, 0.108, 0.075, 0.6, 30, 0.018, 0.032, '10 to 11" props'), em('m580', '3508', 580, 0.082, 0.11, 0.5, 22, 0.021, 0.024, '11" props'), em('m370', '4010', 370, 0.105, 0.16, 0.4, 22, 0.023, 0.022, 'For 15" props')];
const prop = [...PROPS.map((p) => ({ id: p.id, name: `${p.D} × ${p.pitch}`, maker: p.maker, D: p.D * INCH, pitch: p.pitch * INCH, mass: 0.012 * (p.D / 10) ** 2.2, test: p, note: p.maker })),
  { id: 'p15', name: '15 × 5', D: 15 * INCH, pitch: 5 * INCH, mass: 0.026, note: 'Generic', est: true }];
const battery = [lipo(4, 1500, 0.18, 0.014, [0.075, 0.035, 0.032]), lipo(6, 1300, 0.21, 0.021, [0.075, 0.036, 0.048]), lipo(3, 2200, 0.185, 0.02, [0.105, 0.034, 0.025]), lipo(4, 3300, 0.34, 0.016, [0.135, 0.043, 0.027]),
  lipo(3, 5000, 0.38, 0.011, [0.14, 0.045, 0.026]), lipo(4, 5000, 0.5, 0.014, [0.14, 0.045, 0.034]), lipo(6, 5000, 0.74, 0.018, [0.14, 0.047, 0.05]), lipo(4, 10000, 0.94, 0.009, [0.165, 0.064, 0.042]), lipo(6, 8000, 1.15, 0.014, [0.17, 0.065, 0.055])];
const rescue = [NONE('No parachute'), ...chutes.filter((c) => c.D > 0.4 && c.D < 1.9)];

// ---- Rocket. Tube weights per metre come from the listed length and weight where the maker gives them.
const tube = (id, name, od, id_, kgm, est) => ({ id, name, od, bore: id_, kgm, mass: kgm, est, note: `${(od * 1000).toFixed(0)} mm outside, ${(id_ * 1000).toFixed(0)} mm inside, ${Math.round(kgm * 1000)} g/m`, hideMass: true });
const body = [tube('t38', '1.5" cardboard', 0.0417, 0.0391, 0.15, true), tube('t54', '2.1" Quantum', 0.0579, 0.0547, 0.332), tube('t66', '2.6" Quantum', 0.0681, 0.065, 0.35), tube('t75', '3" Quantum', 0.0799, 0.0763, 0.471), tube('t98', '3.9" Quantum', 0.1024, 0.0991, 0.558), tube('t137', '5.5" cardboard', 0.1407, 0.1367, 0.67)];
// cp: centre of pressure from the tip as a fraction of length (Barrowman). wave: relative strength of the transonic drag rise.
const nose = [['n_ogive4', 'Ogive 4:1', 4, 0.466, 0.7, 0], ['n_ogive5', 'Ogive 5:1', 5, 0.466, 0.6, 0], ['n_cone3', 'Cone 3:1', 3, 0.666, 1, 0.03], ['n_cone5', 'Cone 5:1', 5, 0.666, 0.8, 0.01], ['n_vk5', 'Von Kármán 5:1', 5, 0.5, 0.45, 0], ['n_para3', 'Parabolic 3:1', 3, 0.5, 0.75, 0], ['n_ell2', 'Elliptical 2:1', 2, 0.333, 1.2, 0.02], ['n_blunt', 'Hemisphere', 0.5, 0.35, 2, 0.12]]
  .map(([id, name, ratio, cp, wave, cd]) => ({ id, name, ratio, cp, wave, cd, shape: id.split('_')[1].replace(/\d/, ''), mass: 0, hideMass: true, note: 'Plastic', est: true }));
// Sizes in body diameters: root chord, tip chord, span, sweep of the leading edge.
const fins = [['trap3', 'Trapezoid ×3', 3, 1.9, 0.9, 1.05, 0.8], ['trap4', 'Trapezoid ×4', 4, 1.8, 0.8, 0.95, 0.8], ['clip3', 'Clipped delta ×3', 3, 2.2, 0.8, 1.05, 1.4], ['clip4', 'Clipped delta ×4', 4, 2, 0.7, 0.9, 1.3], ['swept3', 'Swept ×3', 3, 1.6, 1, 1.15, 1.5], ['delta4', 'Delta ×4', 4, 2.2, 0.05, 1.1, 2.1], ['big3', 'Large ×3', 3, 2.6, 1.3, 1.45, 1.1], ['small4', 'Small ×4', 4, 1.2, 0.6, 0.6, 0.5]]
  .map(([id, name, n, root, tip, span, sweep]) => ({ id, name, n, root, tip, span, sweep, note: 'Fibreglass', mass: 0, hideMass: true, est: true }));
const CERT = { H: 1, I: 1, J: 2, K: 2, L: 2 };
const srm = MOTORS.map(([id, maker, name, cls, dia, len, impulse, avg, burn, total, propellant, single, mix, s]) => ({
  id, maker, name, cls, level: CERT[cls], dia: dia / 1000, len: len / 1000, impulse, avg, burn, mass: total / 1000, propellant: propellant / 1000, single: !!single,
  curve: s.reduce((a, v, i) => (i % 2 ? (a[a.length - 1].push(v), a) : (a.push([v]), a)), []), note: `${dia} mm · ${impulse} N·s · ${avg} N avg · ${burn} s${mix ? ` · ${mix}` : ''}`,
}));
const charge = [0.3, 0.5, 0.8, 1, 1.5, 2, 3, 4, 6].map((x) => ({ id: `q${x}`, name: `${x} g`, grams: x, mass: x / 1000 + 0.004, note: 'Black powder', hideMass: true }));
const finServo = [NONE('Fixed fins'), ...servos];

// ---- Balloon
const latex = [[150, 8.2], [200, 9.8], [350, 13.5], [600, 19.8], [1000, 25.8], [1200, 28.3], [1500, 31], [2000, 34.6], [3000, 42.7], [4000, 50.59]]
  .map(([gr, ft]) => ({ id: `l${gr}`, name: `Latex ${gr} g`, kind: 'latex', mass: gr / 1000, burst: ft * FT, note: `Bursts at ${(ft * FT).toFixed(1)} m across`, hideMass: true }));
const superp = [[1.2, 0.38, 25], [1.7, 0.9, 20], [2.4, 2, 16]].map(([D, mass, kPa]) => ({ id: `sp${D}`, name: `Superpressure ${D} m`, kind: 'super', D, mass, limit: kPa * 1000, note: `Fixed size, holds ${kPa} kPa`, est: true }));
const envelope = [...latex, ...superp];
const gas = [{ id: 'he', name: 'Helium', M: 4.0026e-3, mass: 0, note: 'Safe', hideMass: true }, { id: 'h2', name: 'Hydrogen', M: 2.016e-3, mass: 0, note: 'About 8% more lift, flammable', hideMass: true }];
const box = [{ id: 'x1', name: 'Foam box, small', size: [0.15, 0.15, 0.12], mass: 0.06, note: '15 cm', est: true }, { id: 'x2', name: 'Foam box, large', size: [0.25, 0.25, 0.2], mass: 0.18, note: '25 cm', est: true }, { id: 'x3', name: 'Box + camera', size: [0.2, 0.2, 0.18], mass: 0.33, note: '20 cm', est: true }];
// Nichrome 80, ohms per foot from Remington's table (28, 30, 32 AWG) and resistivity for 36 AWG.
const wire = (awg, d, ohmFt, cm) => ({ id: `w${awg}_${cm}`, name: `${awg} AWG, ${cm} cm`, d, len: cm / 100, ohms: ohmFt / FT * cm / 100, mass: 0.004, note: `${(ohmFt / FT * cm / 100).toFixed(1)} Ω nichrome`, hideMass: true });
const burnwire = [NONE('Rides until it bursts'), wire(28, 0.00032, 4.0942, 15), wire(30, 0.000254, 6.5, 10), wire(32, 0.000203, 10.156, 10), wire(36, 0.000127, 26, 10), wire(36, 0.000127, 26, 15), wire(30, 0.000254, 6.5, 3)];
const vent = (id, name, mm, mass, watts, est) => ({ id, name, orifice: mm / 1000, mass, watts, est, note: `${mm} mm orifice, ${watts} W` });
const valve = [NONE('Sealed'), vent('v075', 'Parker X-Valve', 0.75, 0.0045, 1), vent('v1', 'Kuhnke 64.027', 1, 0.02, 4.6, true), vent('v3', 'Solenoid 1/8"', 3, 0.06, 4.8, true), vent('v10', 'Solenoid 3/8"', 10, 0.18, 8, true), vent('v25', 'Vent valve', 25, 0.12, 3, true)];
const airpump = (id, name, lpm, kPa, watts, mass, est) => ({ id, name, flow: lpm / 60000, head: kPa * 1000, watts, mass, est, note: `${lpm} L/min, ${kPa} kPa, ${watts} W` });
const pump = [NONE('No ballast air'), airpump('klvp1', 'Kamoer KLVP1', 1.2, 80, 2.5, 0.065), airpump('am5', 'Diann Bao AM5', 6.5, 45, 3.6, 0.22), airpump('bd04', 'Evelta 559-BD-04A11L', 11, 250, 7.2, 0.305), airpump('blow', 'Twin-head pump', 40, 40, 30, 0.42, true)];

export const KINDS = {
  quad: {
    name: 'Quadcopter', slots: [['frame', 'Frame'], ['motor', 'Motors (4)'], ['prop', 'Propellers (4)'], ['battery', 'Battery'], ['sensors', 'Sensors'], ['rescue', 'Rescue parachute']],
    sliders: [['batteryX', 'Battery position', -0.06, 0.06, 0.002, (v) => (v ? `${Math.abs(Math.round(v * 1000))} mm ${v > 0 ? 'forward' : 'back'}` : 'centred')]],
    parts: { frame, motor: emotor, prop, battery, sensors, rescue },
    start: { frame: 'f10', motor: 'm920', prop: 'apcsf_10x4.7', battery: 'b4s5000', sensors: 's1', rescue: 'none', batteryX: 0 },
  },
  rocket: {
    name: 'Rocket', slots: [['nose', 'Nose cone'], ['body', 'Body tube'], ['fins', 'Fins'], ['srm', 'Solid motor'], ['drogue', 'Drogue parachute (channel 0)'], ['charge0', 'Drogue ejection charge'], ['main', 'Main parachute (channel 1)'], ['charge1', 'Main ejection charge'], ['finServo', 'Fin servos'], ['battery', 'Battery'], ['sensors', 'Sensors']],
    sliders: [['length', 'Body length', 0.7, 2.8, 0.05, (v) => `${(+v).toFixed(2)} m`], ['ballast', 'Nose weight', 0, 1, 0.02, (v) => `${Math.round(v * 1000)} g`], ['rail', 'Rail tilt into the wind', 0, 15, 1, (v) => `${v}°`]],
    parts: { nose, body, fins, srm, drogue: chutes, charge0: charge, main: chutes, charge1: charge, finServo, battery: smallBattery, sensors },
    start: { nose: 'n_ogive4', body: 't75', fins: 'trap3', srm: 'AeroTech-I161W', drogue: 'c18f', charge0: 'q0.8', main: 'c48d', charge1: 'q1', finServo: 'none', battery: 'b2s850', sensors: 's1', length: 1.5, ballast: 0, rail: 3 },
  },
  balloon: {
    name: 'Weather balloon', slots: [['envelope', 'Balloon'], ['gas', 'Lifting gas'], ['box', 'Payload box'], ['main', 'Parachute'], ['burnwire', 'Nichrome burn wire'], ['valve', 'Solenoid valve'], ['pump', 'Air pump'], ['battery', 'Battery'], ['sensors', 'Sensors']],
    sliders: [['fill', 'Free lift at launch', 0.05, 1.5, 0.05, (v) => `${Math.round(v * 100)}% of total weight`]],
    parts: { envelope, gas, box, main: chutes, burnwire, valve, pump, battery: smallBattery, sensors },
    start: { envelope: 'sp1.7', gas: 'he', box: 'x1', main: 'c48d', burnwire: 'w36_15', valve: 'v10', pump: 'blow', battery: 'b3s2200', sensors: 's1', fill: 0.15 },
  },
};
export const count = Object.values(KINDS).reduce((n, k) => n + Object.values(k.parts).reduce((a, l) => a + l.filter((p) => !p.none).length, 0), 0);
export const part = (kind, slot, id) => KINDS[kind].parts[slot].find((p) => p.id === id) ?? KINDS[kind].parts[slot].find((p) => p.id === KINDS[kind].start[slot]);
export const partNote = (p) => [p.note, !p.hideMass && !p.none && g(p.mass)].filter(Boolean).join(' · ');

/** Raw lists for the free-form builder. */
export const LISTS = { sensors, battery: [...new Map([...smallBattery, ...battery].map((b) => [b.id, b])).values()].sort((a, b) => a.cells * a.ah - b.cells * b.ah), chutes, servos, emotor, prop, body, nose, srm, charge, envelope, gas, box, burnwire: burnwire.filter((p) => !p.none), valve: valve.filter((p) => !p.none), pump: pump.filter((p) => !p.none) };
