// The island and the craft. World (x east, y north, z up) maps to three.js (x, z, -y).
import * as THREE from '../../app/js/vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { terrain, SEA_LEVEL, rng } from './world.js';
import { F } from './sim.js';

const C = { sky: 0xbfe3ec, haze: 0xe3f1f0, sea: 0x2f8fa3, grass: 0x86b46a, grass2: 0x74a45f, sand: 0xe8d9a8, rock: 0x9aa39b, pad: 0x4b5a60, white: 0xf7f8f4,
  orange: 0xf2602b, dark: 0x263338, carbon: 0x37444a, metal: 0xaeb9bc, battery: 0x2f6fd0, green: 0x2c9c6a, trunk: 0x7b5a3e, leaf: 0x4f8a52 };
const flat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0, ...o });
const V = (x, y, z) => new THREE.Vector3(x, z, -y);
const mesh = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.copy(V(x, y, z)); m.castShadow = true; m.receiveShadow = true; return m; };

export class View {
  constructor(el) {
    this.el = el;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    el.append(r.domElement);
    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(C.sky); s.fog = new THREE.Fog(C.haze, 120, 900);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 3000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 0.5, maxDistance: 220, maxPolarAngle: Math.PI * 0.55, enablePan: false });
    s.add(new THREE.HemisphereLight(0xe6f6ff, 0x9c9a78, 1.5));
    const sun = this.sun = new THREE.DirectionalLight(0xfff1d6, 2.6);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    s.add(sun, sun.target);
    this.island(); this.sea(); this.windMarks(); this.targetRing();
    this.craft = new THREE.Group(); s.add(this.craft);
    this.arrows = new THREE.Group(); s.add(this.arrows);
    this.trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: C.orange, transparent: true, opacity: 0.8 }));
    this.trail.frustumCulled = false; s.add(this.trail);
    this.showArrows = true;
    this.last = new THREE.Vector3();
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.el;
    if (!w || !h) return;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  island() {
    const g = new THREE.PlaneGeometry(180, 180, 90, 90).toNonIndexed();
    const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
    const rand = rng(4);
    const jitter = (x, y) => { const s = Math.sin(x * 12.99 + y * 78.23) * 43758.5; return (s - Math.floor(s)) - 0.5; };
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i);
      if (Math.hypot(x, y) > 6) { const a = jitter(x, y), b = jitter(y, x); x += a; y += b; }
      p.setXYZ(i, x, terrain(x, y), -y);
    }
    for (let i = 0; i < p.count; i += 3) {
      const h = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
      c.set(h < -0.9 ? C.sand : h > 6.4 ? C.rock : rand() > 0.5 ? C.grass : C.grass2).offsetHSL(0, 0, (rand() - 0.5) * 0.025);
      for (let k = 0; k < 3; k++) c.toArray(col, (i + k) * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
    const land = new THREE.Mesh(g, flat(0xffffff, { vertexColors: true })); land.receiveShadow = true;
    this.scene.add(land);

    // Trees, rocks and a workshop, all clear of the flying area
    const place = (n, lo, hi, make) => { for (let i = 0; i < n; i++) { const a = rand() * 6.283, d = lo + rand() * (hi - lo), x = Math.cos(a) * d, y = Math.sin(a) * d; if ((x < -10 && Math.abs(y) < 14) || terrain(x, y) < -0.6) continue; const o = make(); o.position.copy(V(x, y, terrain(x, y))); o.rotation.y = rand() * 6; o.scale.setScalar(0.7 + rand() * 0.7); this.scene.add(o); } };
    place(46, 26, 50, () => { const t = new THREE.Group(); t.add(mesh(new THREE.CylinderGeometry(0.12, 0.2, 1.4, 5), flat(C.trunk), 0, 0, 0.6), mesh(new THREE.ConeGeometry(1.2, 2.2, 6), flat(C.leaf), 0, 0, 2.1), mesh(new THREE.ConeGeometry(0.85, 1.8, 6), flat(C.leaf), 0, 0, 3.2)); return t; });
    place(26, 22, 54, () => { const m = mesh(new THREE.DodecahedronGeometry(0.6), flat(C.rock), 0, 0, 0); m.scale.y = 0.6; const o = new THREE.Group(); o.add(m); return o; });
    const shed = new THREE.Group();
    shed.add(mesh(new THREE.BoxGeometry(5, 2.6, 7), flat(C.white), 0, 0, 1.3), mesh(new THREE.BoxGeometry(0.1, 2, 3.4), flat(C.dark), 2.5, 0, 1.0));
    const roof = mesh(new THREE.CylinderGeometry(3.1, 3.1, 7.6, 3, 1), flat(C.orange), 0, 0, 3.0); roof.rotation.x = Math.PI / 2; roof.scale.set(1.05, 1, 0.5); shed.add(roof);
    shed.position.copy(V(-15, 0, 0)); this.scene.add(shed);

    const pad = mesh(new THREE.CylinderGeometry(1.6, 1.7, 0.04, 32), flat(C.pad), 0, 0, -0.015); pad.castShadow = false;
    const line = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.35, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: C.white })); line.position.y = 0.008;
    const nose = new THREE.Mesh(new THREE.CircleGeometry(0.14, 3).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: C.orange })); nose.position.set(1.05, 0.009, 0);
    this.scene.add(pad, line, nose);

    // Windsock: swings downwind and lifts with wind speed
    const pole = mesh(new THREE.CylinderGeometry(0.04, 0.05, 4, 6), flat(C.white), -4, 5, 2);
    this.sock = new THREE.Group(); this.sock.position.copy(V(-4, 5, 3.9)); this.sockParts = [];
    let parent = this.sock;
    for (let i = 0; i < 4; i++) {
      const j = new THREE.Group(); j.position.x = i ? 0.38 : 0;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.2 - i * 0.03, 0.23 - i * 0.03, 0.38, 8, 1, true).rotateZ(-Math.PI / 2), flat(i % 2 ? C.white : C.orange, { side: THREE.DoubleSide })); seg.position.x = 0.19; seg.castShadow = true;
      j.add(seg); parent.add(j); parent = j; this.sockParts.push(j);
    }
    this.scene.add(pole, this.sock);
  }

  sea() {
    const g = this.seaGeo = new THREE.PlaneGeometry(500, 500, 70, 70).rotateX(-Math.PI / 2);
    this.seaBase = g.attributes.position.array.slice();
    const m = new THREE.Mesh(g, flat(C.sea, { roughness: 0.45 })); m.position.y = SEA_LEVEL; m.receiveShadow = true;
    const far = new THREE.Mesh(new THREE.RingGeometry(240, 2800, 64).rotateX(-Math.PI / 2), flat(C.sea, { roughness: 0.45 })); far.position.y = SEA_LEVEL - 1.1;
    this.scene.add(m, far);
  }

  windMarks() {
    const n = this.nWind = 90, rand = rng(9);
    this.motes = Array.from({ length: n }, () => [(rand() - 0.5) * 40, (rand() - 0.5) * 40, rand() * 18]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    this.moteLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 })); this.moteLines.frustumCulled = false;
    this.scene.add(this.moteLines);
  }

  targetRing() {
    const t = this.target = new THREE.Group();
    this.ringMat = new THREE.MeshBasicMaterial({ color: C.orange });
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64).rotateX(Math.PI / 2), this.ringMat);
    this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: C.orange, transparent: true, opacity: 0.1, depthWrite: false }));
    this.mast = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineDashedMaterial({ color: C.orange, dashSize: 0.02, gapSize: 0.02 }));
    this.mast.computeLineDistances();
    t.add(this.ring, this.ball, this.mast); this.scene.add(t);
  }

  setJob(job) {
    this.target.visible = !!job.radius;
    this.target.position.copy(V(...job.target));
    if (job.radius) { this.ring.scale.setScalar(job.radius); this.ball.scale.setScalar(job.radius); this.mast.scale.y = job.target[2]; }
  }

  /** Rebuild the craft model from its part list. Slots in `changed` drop into place. */
  setCraft(craft, changed = []) {
    this.craft.clear(); this.props = []; this.drops = [];
    this.data = craft;
    const slotOf = { hub: 'frame', arm: 'frame', leg: 'frame', computer: 'frame', motor: 'motor', rotor: 'prop', battery: 'battery', sensors: 'sensors' };
    const [cx, cy, cz] = craft.com;
    for (const p of craft.parts) {
      const g = new THREE.Group(), [x, y, z] = p.pos, [a, b, h] = p.size;
      if (p.type === 'hub') {
        g.add(mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.004, 8), flat(C.carbon), 0, 0, 0.013), mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.004, 8), flat(C.carbon), 0, 0, -0.013));
        for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.026, 6), flat(C.orange), sx * 0.035, sy * 0.03, 0));
        g.add(mesh(new THREE.ConeGeometry(0.014, 0.035, 3).rotateZ(-Math.PI / 2), flat(C.orange), 0.066, 0, 0)); // nose marker
      } else if (p.type === 'computer') g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(C.green)), mesh(new THREE.BoxGeometry(0.016, 0.004, 0.016), flat(C.dark), 0, 0, h / 2 + 0.002));
      else if (p.type === 'sensors') {
        const good = craft.sensors.q < 0.5;
        g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.03, 6), flat(C.dark), 0, 0, -0.018), mesh(new THREE.CylinderGeometry(good ? 0.03 : 0.022, good ? 0.033 : 0.024, h, 10), flat(good ? C.white : C.dark)), mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.002, 8), flat(C.orange), 0, 0, h / 2 + 0.001));
      } else if (p.type === 'battery') {
        g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(C.battery)), mesh(new THREE.BoxGeometry(a * 0.55, h * 0.6, b + 0.002), flat(C.white)));
        for (const k of [-0.3, 0.3]) g.add(mesh(new THREE.BoxGeometry(0.012, h + 0.004, b + 0.005), flat(C.dark), a * k));
      } else if (p.type === 'arm') {
        const len = Math.hypot(x, y) * 2 - 0.04, m = mesh(new THREE.BoxGeometry(len, 0.014, 0.018), flat(x > 0 ? C.orange : C.carbon), 0, 0, 0);
        g.add(m); g.rotation.y = Math.atan2(y, x); g.userData.shift = 0.02;
      } else if (p.type === 'motor') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h * 0.6, 12), flat(C.metal), 0, 0, h * 0.15), mesh(new THREE.CylinderGeometry(a / 2 * 0.85, a / 2, h * 0.35, 12), flat(C.dark), 0, 0, -h * 0.33));
      else if (p.type === 'leg') g.add(mesh(new THREE.CylinderGeometry(0.005, 0.005, h, 6), flat(C.carbon)), mesh(new THREE.SphereGeometry(0.009, 6, 4), flat(C.dark), 0, 0, -h / 2 + 0.004));
      else if (p.type === 'rotor') {
        const blades = new THREE.Group(), R = p.D / 2;
        for (const s of [1, -1]) {
          const sh = new THREE.Shape(); sh.moveTo(0.004, -R * 0.05); sh.quadraticCurveTo(R * 0.35, -R * 0.16, R * 0.98, -R * 0.05); sh.lineTo(R, R * 0.02); sh.quadraticCurveTo(R * 0.4, R * 0.09, 0.004, R * 0.05);
          const bl = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.0015, bevelEnabled: false }).rotateX(-Math.PI / 2 + 0.16 * p.spin), flat(C.white, { side: THREE.DoubleSide }));
          bl.rotation.y = s > 0 ? 0 : Math.PI; if (p.spin < 0) bl.scale.z = -1; bl.castShadow = true; blades.add(bl);
        }
        const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: C.white, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
        g.add(blades, disc, mesh(new THREE.ConeGeometry(0.007, 0.014, 8), flat(C.orange), 0, 0, 0.007));
        this.props[p.index] = { blades, disc, p, group: g };
      }
      g.position.copy(V(x - cx, y - cy, z - cz));
      g.traverse((o) => { o.userData.slot = slotOf[p.type]; });
      if (changed.includes(slotOf[p.type])) this.drops.push({ g, y: g.position.y, t: 0, delay: (p.index ?? 0) * 0.05 });
      this.craft.add(g);
    }
    this.arrows.clear();
    this.thrustArrows = craft.parts.filter((p) => p.type === 'rotor').map(() => this.arrow(C.orange));
    this.windArrow = this.arrow(0x2467b5);
    this.arrows.visible = false;
    this.rest = -Math.min(...craft.feet.map((f) => f[2]));
    // Balance marker: where the weight sits, seen from below and above
    this.balance = new THREE.Mesh(new THREE.OctahedronGeometry(0.012), new THREE.MeshBasicMaterial({ color: 0xec2f5b, depthTest: false })); this.balance.renderOrder = 9; this.craft.add(this.balance);
  }

  arrow(color) {
    const g = new THREE.Group(), m = new THREE.MeshBasicMaterial({ color });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1, 6).translate(0, 0.5, 0), m), head = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.06, 8).translate(0, 0.03, 0), m);
    g.add(shaft, head); g.set = (len) => { g.visible = len > 0.02; shaft.scale.y = Math.max(len, 0.001); head.position.y = len; };
    this.arrows.add(g); return g;
  }

  frameCraft() {
    const s = this.data.frame.arm + this.data.prop.D / 2;
    this.camera.position.set(s * 2.1, this.rest + s * 1.5, s * 2.5); this.controls.target.set(0, this.rest, 0); this.last.set(0, this.rest, 0);
  }
  frameFlight() { this.camera.position.set(-2.9, 1.7, 2.7); this.controls.target.copy(this.last.set(0, this.rest, 0)); }

  /** Which slot was clicked, if any. */
  pick(ev) {
    const b = this.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((ev.clientX - b.left) / b.width * 2 - 1, 1 - (ev.clientY - b.top) / b.height * 2), this.camera);
    return ray.intersectObjects(this.craft.children, true).find((h) => h.object.userData.slot)?.object.userData.slot;
  }

  /** s: an interpolated recorder row, or null while building. trail: rows up to the playhead. */
  render(s, dt, wind, trail) {
    const t = performance.now() / 1000;
    const pos = s ? V(s[F.x], s[F.y], s[F.z]) : new THREE.Vector3(0, this.rest, 0);
    this.craft.position.copy(pos);
    if (s) this.craft.quaternion.set(s[F.qx], s[F.qz], -s[F.qy], s[F.qw]).normalize(); else this.craft.quaternion.identity();
    this.balance.visible = !s;

    for (const d of this.drops) { d.t += dt; const k = Math.min(1, Math.max(0, (d.t - d.delay) / 0.32)); d.g.position.y = d.y + 0.22 * (1 - k) ** 3; }
    this.drops = this.drops.filter((d) => d.t < 1);

    const crashed = s && s[F.crashed] > 0.5;
    this.props.forEach(({ blades, disc, p, group }, i) => {
      const T = s ? Math.max(0, s[F.T0 + i]) : 0, rate = Math.sqrt(T * 60); // for looks only; true speed would strobe
      blades.rotation.y += p.spin * Math.min(rate * 3, 38) * dt;
      disc.material.opacity = Math.min(0.32, rate / 40); blades.visible = !crashed; group.visible = !crashed || i % 2 === 0;
    });

    this.arrows.visible = !!s && this.showArrows && !crashed;
    if (this.arrows.visible) {
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.craft.quaternion);
      this.thrustArrows.forEach((a, i) => { const q = this.props[i].group; a.position.copy(q.position).applyQuaternion(this.craft.quaternion).add(pos); a.quaternion.copy(this.craft.quaternion); a.set(Math.max(0, s[F.T0 + i]) / (this.data.mass * 9.81) * 1.6); });
      const w = V(s[F.wx], s[F.wy], s[F.wz]), sp = w.length();
      this.windArrow.position.copy(pos).addScaledVector(up, 0.75).addScaledVector(w, -0.05); this.windArrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), sp > 0.01 ? w.divideScalar(sp) : new THREE.Vector3(0, 1, 0)); this.windArrow.set(sp * 0.1);
    }

    const held = s && s[F.hold] > 0;
    this.ringMat.color.set(held ? C.green : C.orange); this.ball.material.color.copy(this.ringMat.color);

    if (trail && trail.length > 1) { this.trail.geometry.dispose(); this.trail.geometry = new THREE.BufferGeometry().setFromPoints(trail.map((r) => V(r[0], r[1], r[2]))); }
    this.trail.visible = !!(trail && trail.length > 1);

    // Wind: streaks drift around the craft, the sock and sea follow
    const W = s ? [s[F.wx], s[F.wy], s[F.wz]] : wind, speed = Math.hypot(...W), a = this.moteLines.geometry.attributes.position;
    this.moteLines.visible = speed > 0.5 && !!s;
    this.motes.forEach((m, i) => {
      for (let k = 0; k < 2; k++) { m[k] += W[k] * dt; const c = k ? -pos.z : pos.x; if (m[k] - c > 20) m[k] -= 40; else if (m[k] - c < -20) m[k] += 40; }
      const p = V(...m), q = V(m[0] - W[0] * 0.09, m[1] - W[1] * 0.09, m[2]); a.setXYZ(i * 2, p.x, p.y, p.z); a.setXYZ(i * 2 + 1, q.x, q.y, q.z);
    });
    a.needsUpdate = true;
    this.sock.rotation.y = Math.atan2(W[1], W[0]);
    const droop = -1.25 * Math.exp(-speed / 4);
    this.sockParts.forEach((j, i) => { j.rotation.z = (i ? droop * 0.12 : droop) + Math.sin(t * (4 + speed) - i) * 0.02 * Math.min(speed, 6); });
    if (!this.still) {
      const p = this.seaGeo.attributes.position, h = 0.08 + Math.min(speed, 14) * 0.028;
      for (let i = 0; i < p.count; i++) { const x = this.seaBase[i * 3], z = this.seaBase[i * 3 + 2]; p.setY(i, h * (Math.sin(x * 0.21 + t * 0.9) + Math.sin(z * 0.27 + x * 0.1 - t * 0.7))); }
      p.needsUpdate = true;
    }

    // Camera rides along with the craft, keeping whatever angle you dragged it to
    const move = pos.clone().sub(this.last); this.last.copy(pos);
    this.camera.position.add(move); this.controls.target.add(move);
    this.controls.update();
    const floor = Math.max(terrain(this.camera.position.x, -this.camera.position.z), SEA_LEVEL) + 0.15;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
    const span = s ? 14 : 2; if (this.sun.shadow.camera.right !== span) { Object.assign(this.sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 120 }); this.sun.shadow.camera.updateProjectionMatrix(); this.sun.shadow.normalBias = span * 0.002; }
    const gy = Math.max(terrain(pos.x, -pos.z), SEA_LEVEL);
    this.sun.target.position.set(pos.x, gy, pos.z); this.sun.position.set(pos.x + 22, gy + 50, pos.z + 18);
    this.renderer.render(this.scene, this.camera);
  }
}
