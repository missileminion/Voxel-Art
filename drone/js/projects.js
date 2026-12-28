// Complete example projects for the free-form builder: a design, the code that flies it, and a job it completes. The tests fly every one.
const I = (t, x, y, z, o = {}) => ({ t, x, y, z, ...o });
const wing = (x, z, span, chord, o = {}) => I('surface', x, 0.03, z, { span, chord, ang: 4, along: 'forward', foil: 'curved', inc: 2, sweep: 0, servo: 'none', ch: 0, mir: 1, ch2: 0, ...o });

export const PROJECTS = {
  plane: { name: 'Autopilot plane', job: 'gates', note: 'Thrown by hand, then flies itself through the gates.', design: { launch: 'throw', speed: 12, items: [
    I('esp32', 0.05, 0, 0.03), I('sensors', -0.02, 0, 0.03, { id: 's1' }), I('battery', 0.22, 0, 0, { id: 'b3s2200' }), I('beam', -0.12, 0, 0, { len: 0.9, dir: 'forward' }),
    I('motor', 0.36, 0, 0, { id: 'm920', prop: 'apcsf_10x4.7', dir: 'forward', spin: -1, ch: 0 }),
    wing(-0.06, 0.05, 0.65, 0.2, { servo: 'sg90', ch: 0, ch2: 1 }), wing(-0.52, 0.02, 0.22, 0.13, { foil: 'flat', ang: 0, inc: -1, servo: 'sg90', ch: 2, ch2: 2 }),
    I('surface', -0.52, 0, 0.02, { span: 0.2, chord: 0.14, ang: 90, along: 'forward', foil: 'flat', inc: 0, sweep: 0.04, servo: 'sg90', ch: 3 })] } },
  solar: { name: 'Solar glider', job: 'sun', note: '3 m wings covered in solar cells. Circles on sunlight.', design: { launch: 'throw', speed: 9, items: [
    I('esp32', 0.08, 0, 0.03), I('sensors', 0, 0, 0.03, { id: 's1' }), I('battery', 0.4, 0, 0, { id: 'b3s5000' }), I('beam', -0.25, 0, 0, { len: 1.5, dir: 'forward' }),
    I('motor', 0.51, 0, 0, { id: 'm920', prop: 'apcsf_11x4.7', dir: 'forward', spin: -1, ch: 0 }),
    wing(-0.16, 0.05, 1.5, 0.27, { servo: 'mg90s', ch: 0, ch2: 1 }), I('solar', -0.16, 0.72, 0.09, { n: 20, chord: 2, mir: 1 }), wing(-0.9, 0.02, 0.4, 0.18, { foil: 'flat', ang: 0, inc: -1, servo: 'mg90s', ch: 2, ch2: 2 }),
    I('surface', -0.9, 0, 0.02, { span: 0.32, chord: 0.18, ang: 90, along: 'forward', foil: 'flat', inc: 0, sweep: 0.04, servo: 'mg90s', ch: 3 })] } },
  hex: { name: 'Six-motor copter', job: 'gusts', note: 'Custom motor mixing for six propellers, with a rescue parachute.', design: { launch: 'pad', items: [
    I('esp32', 0, 0, 0.03), I('sensors', 0, 0, 0.06, { id: 's1' }), I('battery', 0, 0, -0.03, { id: 'b4s5000' }), I('box', 0, 0, 0, { id: 'x1' }), I('beam', 0, 0, 0, { len: 0.6, dir: 'left' }),
    I('beam', 0.13, 0, 0, { len: 0.52, dir: 'left' }), I('beam', -0.13, 0, 0, { len: 0.52, dir: 'left' }), I('beam', 0, 0.3, 0, { len: 0.3, dir: 'forward', mir: 1 }),
    I('motor', 0.28, 0.17, 0.02, { id: 'm920', prop: 'apcsf_10x4.7', dir: 'up', spin: 1, ch: 0, mir: 1, ch2: 1 }), I('motor', 0, 0.33, 0.02, { id: 'm920', prop: 'apcsf_10x4.7', dir: 'up', spin: -1, ch: 2, mir: 1, ch2: 3 }), I('motor', -0.28, 0.17, 0.02, { id: 'm920', prop: 'apcsf_10x4.7', dir: 'up', spin: 1, ch: 4, mir: 1, ch2: 5 }),
    I('leg', 0.13, 0.2, 0, { len: 0.16, mir: 1 }), I('leg', -0.13, 0.2, 0, { len: 0.16, mir: 1 }), I('chute', 0, 0, 0.1, { id: 'c72d', grams: 1.2, ch: 0 })] } },
  cluster: { name: 'Three-motor cluster rocket', job: 'dual', note: 'Three motors at once, four fins, two parachutes.', design: { launch: 'rail', tilt: 3, items: [
    I('esp32', 0, 0, 0.95), I('sensors', 0, 0, 1.0, { id: 's1' }), I('battery', 0, 0, 0.88, { id: 'b2s850' }), I('tube', 0, 0, 0.75, { id: 't98', len: 1.5, dir: 'up' }), I('weight', 0, 0, 1.1, { kg: 1.5 }), I('nose', 0, 0, 1.5, { id: 'n_ogive4', d: 0.1024, dir: 'up' }),
    I('srm', 0.022, 0, 0.12, { id: 'AeroTech-H128W', dir: 'up' }), I('srm', -0.011, 0.02, 0.12, { id: 'AeroTech-H128W', dir: 'up', mir: 1 }),
    ...[0, 90, 180, -90].map((ang) => I('surface', 0.051 * Math.round(Math.cos(ang * Math.PI / 180)), 0.051 * Math.round(Math.sin(ang * Math.PI / 180)), 0.09, { span: 0.11, chord: 0.16, ang, along: 'up', foil: 'flat', inc: 0, sweep: 0.05, servo: 'none', ch: 0 })),
    I('chute', 0, 0, 0.7, { id: 'c12f', grams: 0.4, ch: 0 }), I('chute', 0, 0, 1.3, { id: 'c72d', grams: 1, ch: 1 })] } },
  dropglider: { name: 'Balloon-dropped glider', job: 'free', note: 'Rides a balloon to 500 m, burns the line, then glides home to the pad.', design: { launch: 'release', items: [
    I('esp32', 0.12, 0, 0.02), I('sensors', 0.05, 0, 0.02, { id: 's1' }), I('battery', 0.2, 0, 0, { id: 'b3s850' }), I('beam', -0.1, 0, 0, { len: 0.9, dir: 'forward' }), I('weight', 0.33, 0, 0, { kg: 0.15 }),
    wing(-0.04, 0.04, 0.7, 0.18, { servo: 'sg90', ch: 0, ch2: 1 }), wing(-0.5, 0.02, 0.22, 0.12, { foil: 'flat', ang: 0, inc: -1, servo: 'sg90', ch: 2, ch2: 2 }),
    I('surface', -0.5, 0, 0.02, { span: 0.18, chord: 0.13, ang: 90, along: 'forward', foil: 'flat', inc: 0, sweep: 0.03, servo: 'sg90', ch: 3 }),
    I('envelope', -0.45, 0, 0.02, { id: 'l600', gas: 'he', fill: 1.5 }), I('burnwire', -0.45, 0, 0.02, { id: 'w36_15' })] } },
  boat: { name: 'Survey catamaran', job: 'harbour', note: 'Two foam hulls and two thrusters, steered by running one harder.', design: { launch: 'water', items: [
    I('foam', 0, 0.22, 0, { len: 0.9, w: 0.1, h: 0.12, mir: 1 }), I('beam', 0.2, 0, 0.07, { len: 0.5, dir: 'left' }), I('beam', -0.2, 0, 0.07, { len: 0.5, dir: 'left' }), I('box', 0, 0, 0.13, { id: 'x1' }),
    I('esp32', 0.02, 0, 0.13), I('sensors', -0.03, 0, 0.15, { id: 's1' }), I('battery', 0, 0, 0.1, { id: 'b4s5000' }), I('thruster', -0.32, 0.22, -0.12, { dir: 'forward', ch: 0, mir: 1, ch2: 1 }), I('solar', 0, 0, 0.2, { n: 4, chord: 2 })] } },
  sub: { name: 'Ballast submarine', job: 'dive', note: 'Sinks and rises by pumping sea water in and out of a tank.', design: { launch: 'water', items: [
    I('tube', 0, 0, 0, { id: 't98', len: 0.7, dir: 'forward', sealed: 1 }), I('nose', 0.35, 0, 0, { id: 'n_ell2', d: 0.1024, dir: 'forward' }), I('esp32', 0.12, 0, 0.01), I('sensors', 0.2, 0, 0, { id: 's1' }), I('battery', -0.05, 0, -0.02, { id: 'b4s5000' }),
    I('tank', 0, 0, 0.0, { litres: 0.6, full: 0.2 }), I('weight', 0, 0, -0.05, { kg: 3.71 }), I('thruster', -0.3, 0.1, 0, { dir: 'forward', ch: 0, mir: 1, ch2: 1 }),
    I('surface', -0.3, 0.05, 0, { span: 0.1, chord: 0.1, ang: 0, along: 'forward', foil: 'flat', inc: 0, sweep: 0, servo: 'none', ch: 0, mir: 1 }), I('surface', -0.3, 0, 0.05, { span: 0.1, chord: 0.1, ang: 90, along: 'forward', foil: 'flat', inc: 0, sweep: 0, servo: 'none', ch: 0 })] } },
};
