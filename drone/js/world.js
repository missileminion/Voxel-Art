// The island, the air and the weather. World axes: x east, y north, z up; z = 0 is the launch pad.

export const SEA_LEVEL = -2;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Ground height in metres. Shared by the physics and the renderer so they can't disagree. */
export function terrain(x, y) {
  const a = Math.atan2(y, x);
  const coast = 1 + 0.09 * Math.sin(3 * a + 0.6) + 0.05 * Math.sin(5 * a + 2);
  const r = Math.hypot(x, y) / coast;
  const hill = 9 * (1 - smooth(0, 19, Math.hypot(x + 34, y - 26)));
  return hill * (1 - smooth(48, 62, r)) - 8 * smooth(44, 78, r);
}

export const WEATHER_PRESETS = {
  calm: { name: 'Calm', wind: 0, from: 270, gust: 0, temp: 15, elevation: 0 },
  breeze: { name: 'Breeze', wind: 4, from: 250, gust: 0.8, temp: 18, elevation: 0 },
  gusty: { name: 'Gusty', wind: 7, from: 300, gust: 2, temp: 12, elevation: 0 },
  storm: { name: 'Storm', wind: 13, from: 320, gust: 3.5, temp: 8, elevation: 0 },
  mountain: { name: 'High and cold', wind: 5, from: 270, gust: 1.5, temp: -10, elevation: 3500 },
};

// Standard atmosphere layers: base height (m), temperature gradient (K/m)
const LAYERS = [[0, -0.0065], [11000, 0], [20000, 0.001], [32000, 0.0028], [47000, 0]];
const BASE = [[288.15, 101325]];
for (let i = 1; i < LAYERS.length; i++) { const [T, p] = BASE[i - 1], [z, L] = LAYERS[i - 1], dz = LAYERS[i][0] - z; BASE.push(L ? [T + L * dz, p * ((T + L * dz) / T) ** (-0.0341632 / L)] : [T, p * Math.exp(-0.0341632 * dz / T)]); }

/** Pressure, temperature, density, speed of sound and viscosity at a height above the pad.
 *  Pressure follows the standard atmosphere; the ground temperature you choose fades out by the stratosphere. */
export function airState({ temp, elevation }, height) {
  const h = Math.min(Math.max(elevation + height, -500), 55000);
  let i = LAYERS.length - 1; while (i > 0 && h < LAYERS[i][0]) i--;
  const [z, L] = LAYERS[i], [T0, p0] = BASE[i], Ts = T0 + L * (h - z), p = L ? p0 * (Ts / T0) ** (-0.0341632 / L) : p0 * Math.exp(-0.0341632 * (h - z) / T0);
  const site = 288.15 - 0.0065 * elevation, T = Math.max(180, Ts + (temp + 273.15 - site) * Math.max(0, 1 - Math.max(height, 0) / 11000));
  return { p, T, rho: p / (287.05 * T), sound: Math.sqrt(401.87 * T), mu: 1.458e-6 * T ** 1.5 / (T + 110.4) };
}
export const airDensity = (weather, height = 0) => airState(weather, height).rho;

export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  u.normal = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  return u;
}

/** Mean wind: a power law near the ground, then a slow rise to a jet stream near 11 km. Gusts are first-order filtered noise,
 *  slower and larger-scale with height, as real turbulence is. */
export class Wind {
  constructor(rand) { this.rand = rand; this.g = [0, 0, 0]; this.v = [0, 0, 0]; }
  update(env, heightAboveGround, dt) {
    const from = env.from * Math.PI / 180; // compass bearing the wind comes from
    const h = Math.max(heightAboveGround, 0.3), k = (Math.min(h, 1000) / 10) ** 0.14 * (1 + 1.2 * Math.exp(-(((h - 11000) / 5000) ** 2)) * Math.min(1, h / 3000));
    const gk = (Math.min(h, 300) / 10) ** 0.14 * Math.exp(-Math.max(0, h - 2000) / 9000), L = 30 + Math.min(h, 1000) * 0.3, tau = L / Math.max(env.wind, 2);
    const a = Math.exp(-dt / tau), b = Math.sqrt(1 - a * a);
    for (let i = 0; i < 3; i++) this.g[i] = a * this.g[i] + b * this.rand.normal() * env.gust * (i === 2 ? 0.5 : 1);
    const nearGround = Math.min(1, Math.max(heightAboveGround, 0) / 5); // vertical gusts vanish at the ground
    this.v[0] = -Math.sin(from) * env.wind * k + this.g[0] * gk;
    this.v[1] = -Math.cos(from) * env.wind * k + this.g[1] * gk;
    this.v[2] = this.g[2] * nearGround * gk;
    return this.v;
  }
}
