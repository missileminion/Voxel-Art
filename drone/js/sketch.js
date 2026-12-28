// Loads a compiled sketch and wires its imports to the simulator.
const ENOSYS = 52;

export class Sketch {
  static async create(bytes, sim, hoverThrottle, print) {
    const s = new Sketch();
    s.sim = sim; s.line = '';
    const text = (ptr, len) => new TextDecoder().decode(new Uint8Array(s.memory.buffer, ptr, Math.min(len, 4096)));
    const read = [
      () => sim.sens.gyro[0], () => sim.sens.gyro[1], () => sim.sens.gyro[2],
      () => sim.sens.accel[0], () => sim.sens.accel[1], () => sim.sens.accel[2],
      () => sim.sens.baro, () => sim.sens.heading,
      () => sim.sens.gpsP[0], () => sim.sens.gpsP[1], () => sim.sens.gpsP[2],
      () => sim.sens.gpsV[0], () => sim.sens.gpsV[1], () => sim.sens.gpsV[2], () => sim.sens.gpsCount,
      () => sim.sens.volts, () => sim.sens.amps, () => sim.t, () => hoverThrottle, () => sim.mass,
      () => sim.target[0], () => sim.target[1], () => sim.target[2],
      () => sim.sens.pressure, () => sim.sens.temp, () => sim.sens.over, () => sim.sens.pitot, () => sim.sens.depth, () => sim.gate, () => sim.soc,
    ];
    const env = {
      sense: (id) => read[id]?.() ?? 0,
      motor: (i, v) => sim.setMotor(i, v),
      actuate: (kind, i, v) => sim.actuate(kind, i, v),
      plot: (p, n, v) => sim.plot(text(p, n), v),
      print: (p, n) => print(text(p, n)),
    };
    // Just enough of WASI for printf/cout; everything else reports "not supported".
    const view = () => new DataView(s.memory.buffer);
    const wasi = new Proxy({
      fd_write(fd, iovs, count, out) {
        const d = view(); let n = 0;
        for (let i = 0; i < count; i++) {
          const ptr = d.getUint32(iovs + i * 8, true), len = d.getUint32(iovs + i * 8 + 4, true);
          s.line += text(ptr, len); n += len;
        }
        const lines = s.line.split('\n'); s.line = lines.pop();
        lines.forEach(print);
        d.setUint32(out, n, true);
        return 0;
      },
      fd_fdstat_get(fd, ptr) { if (fd > 2) return 8; const d = view(); for (let i = 0; i < 24; i++) d.setUint8(ptr + i, 0); d.setUint8(ptr, 2); d.setUint8(ptr + 8, 0x40); return 0; },
      clock_time_get(id, prec, ptr) { view().setBigUint64(ptr, BigInt(Math.round(sim.t * 1e9)), true); return 0; },
      environ_sizes_get(a, b) { view().setUint32(a, 0, true); view().setUint32(b, 0, true); return 0; },
      environ_get: () => 0,
      proc_exit() { throw new Error('the sketch called exit() or abort()'); },
    }, { get: (o, k) => o[k] ?? (() => ENOSYS) });
    const module = await WebAssembly.compile(bytes);
    const imports = { env, wasi_snapshot_preview1: {} };
    for (const i of WebAssembly.Module.imports(module)) if (i.module === 'wasi_snapshot_preview1') imports.wasi_snapshot_preview1[i.name] = wasi[i.name];
    const { exports } = await WebAssembly.instantiate(module, imports);
    s.memory = exports.memory;
    s.start = () => { exports._initialize?.(); exports.sketch_setup(); };
    s.loop = exports.sketch_loop;
    return s;
  }
}
