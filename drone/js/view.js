// The island and the craft. World (x east, y north, z up) maps to three.js (x, z, -y).
import * as THREE from '../../app/js/vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { terrain, SEA_LEVEL, rng } from './world.js';
import { F } from './sim.js';
import { orient } from './custom.js';

const C = { sky: 0x1b2c3d, haze: 0x2b4252, space: 0x020408, sea: 0x17485a, grass: 0x4c7049, grass2: 0x426441, sand: 0xa2946e, rock: 0x6d767a, pad: 0x2c373c, white: 0xf2f3ee,
  orange: 0xf2703a, dark: 0x2a363b, carbon: 0x4a5960, metal: 0xaeb9bc, battery: 0x3a7be0, green: 0x35b57c, trunk: 0x55422f, leaf: 0x2f5a41 };
const flat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0, ...o });
const V = (x, y, z) => new THREE.Vector3(x, z, -y);
const mesh = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.copy(V(x, y, z)); m.castShadow = true; m.receiveShadow = true; return m; };

export class View {
  constructor(el) {
    this.el = el;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    el.append(r.domElement);
    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(C.sky); s.fog = new THREE.Fog(C.haze, 90, 800);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 600000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 0.5, maxDistance: 400, maxPolarAngle: Math.PI * 0.55, enablePan: false });
    s.add(new THREE.HemisphereLight(0x9fc4e6, 0x4a5148, 1.7)); // dusk: blue sky light, low warm sun
    const sun = this.sun = new THREE.DirectionalLight(0xffc793, 3);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    s.add(sun, sun.target);
    this.island(); this.sea(); this.windMarks(); this.targetRing();
    this.craft = new THREE.Group(); this.extras = new THREE.Group(); s.add(this.craft, this.extras);
    this.puffs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), flat(0xc9ced0, { transparent: true, opacity: 0.6 }), 600); this.puffs.frustumCulled = false; this.puffs.count = 0; s.add(this.puffs);
    this.night();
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
    this.seaPatch = m;
    const far = this.seaFar = new THREE.Mesh(new THREE.CircleGeometry(400000, 96).rotateX(-Math.PI / 2), flat(C.sea, { roughness: 0.45 })); far.position.y = SEA_LEVEL - 1.4;
    this.scene.add(m, far);
  }

  windMarks() {
    const n = this.nWind = 90, rand = rng(9);
    this.motes = Array.from({ length: n }, () => [(rand() - 0.5) * 40, (rand() - 0.5) * 40, rand() * 18]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    this.moteLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xcfe2ee, transparent: true, opacity: 0.4 })); this.moteLines.frustumCulled = false;
    this.scene.add(this.moteLines);
  }

  targetRing() {
    const t = this.target = new THREE.Group();
    this.ringMat = new THREE.MeshBasicMaterial({ color: C.orange });
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64).rotateX(Math.PI / 2), this.ringMat);
    this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: C.orange, transparent: true, opacity: 0.1, depthWrite: false }));
    this.mast = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineDashedMaterial({ color: C.orange, dashSize: 0.02, gapSize: 0.02 }));
    this.mast.computeLineDistances();
    t.add(this.ring, this.ball, this.mast); this.course = new THREE.Group(); this.scene.add(t, this.course);
  }

  setJob(job) {
    this.course.clear(); this.gateMats = [];
    (job.course ?? []).forEach((c, i) => { // numbered gates: green once passed, orange for the next one
      const m = new THREE.MeshBasicMaterial({ color: C.metal }), g = new THREE.Group(), R = job.radius; this.gateMats.push(m);
      g.add(new THREE.Mesh(new THREE.TorusGeometry(R, job.water ? 0.12 : 0.3, 8, 48).rotateX(Math.PI / 2), m)); if (job.water) g.add(new THREE.Mesh(new THREE.ConeGeometry(0.6, 2, 10).translate(0, 1, 0), m)); else g.add(new THREE.Mesh(new THREE.TorusGeometry(R, 0.3, 8, 48).rotateY(i % 2 ? 0 : Math.PI / 2), m));
      g.position.copy(V(c[0], c[1], job.water ? SEA_LEVEL + 0.1 : c[2])); this.course.add(g);
    });
    this.setGate(0);
    this.target.visible = !!job.radius && !job.course;
    this.target.position.copy(V(...job.target));
    if (job.radius) { this.ring.scale.setScalar(job.radius); this.ball.scale.setScalar(job.radius); this.mast.scale.y = job.target[2]; }
  }

  setGate(n) { this.gateMats.forEach((m, i) => m.color.set(i < n ? C.green : i === n ? C.orange : 0x6d7f86)); }

  /** Rebuild the craft model from its part list. Slots in `changed` drop into place. */
  setCraft(craft, changed = [], { xray = false, selected = null } = {}) {
    const own = craft.kind === 'custom'; this.xray = xray; this.flaps = []; this.flames = [];
    this.craft.clear(); this.props = []; this.drops = []; this.finMeshes = []; this.data = craft;
    const [cx, cy, cz] = craft.com, balloon = craft.kind === 'balloon', by = craft.build;
    for (const p of craft.parts) {
      const g = new THREE.Group(), [x, y, z] = p.pos, [a, b, h] = p.size;
      if (own) this.customModel(p, g, craft, xray); else this.model(p, g, craft, by);
      if (!g.children.length) continue;
      if (p.type === 'arm') g.rotation.y = Math.atan2(y, x);
      if (own) { const o = p.type === 'nose' ? p.pos.map((v, k) => v - p.dir[k] * p.h / 3) : p.pos; g.position.copy(V(o[0] - cx, o[1] - cy, o[2] - cz)); } else if (p.type === 'nose') g.position.copy(V(0, 0, z - h / 3 - cz)); else g.position.copy(V(x - cx, y - cy, z - cz));
      g.traverse((o) => { o.userData.slot = p.slot; o.userData.twin = p.twin; o.userData.shell = xray && p.type === 'tube'; });
      if (changed.includes(p.slot)) this.drops.push({ g, y: g.position.y, t: 0, delay: (p.index ?? 0) * 0.05 });
      this.craft.add(g);
    }
    const size = this.size = craft.viewSize;
    for (const o of [...this.arrows.children]) this.arrows.remove(o);
    this.thrustArrows = craft.parts.filter((p) => p.type === 'rotor').map(() => this.arrow(C.orange));
    this.windArrow = this.arrow(0x5aa9f5);
    this.arrows.visible = false;
    const low = -Math.min(...craft.contacts.map((c) => c.pos[2])); if (!this.dragging) this.lift = low; // height of the design's origin while building
    this.rest = low + cz; this.home = own ? V(cx, cy, cz + this.lift) : null;
    // Balance marker: where the weight sits. Rockets also get a centre of pressure marker, which must sit below it.
    const dot = (color, at) => { const m = new THREE.Mesh(new THREE.OctahedronGeometry(Math.max(0.012, size * 0.025)), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true })); m.renderOrder = 9; m.position.y = at; this.craft.add(m); return m; };
    this.markers = balloon ? [] : [dot(0xff4d7a, 0)]; if (craft.cp != null) this.markers.push(dot(0x5aa9f5, craft.cp - cz)); if (craft.np != null) { const m = dot(0x5aa9f5, 0); m.position.x = craft.np - cx; this.markers.push(m); }
    if (own) this.select(selected);

    // Things that appear in flight: parachutes, balloon, flame
    this.extras.clear();
    this.canopies = craft.parts.filter((p) => p.type === 'chute').map((c, i) => this.canopy(c, i));
    this.ball3d = null;
    if (balloon || (own && craft.parts.some((p) => p.type === 'envelope'))) {
      const e = craft.parts.find((p) => p.type === 'envelope'), m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 3), flat(e.kind === 'latex' ? 0xf3efe6 : 0xb9d6e8, { roughness: 0.4, side: THREE.DoubleSide })); m.castShadow = true;
      const neck = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.16, 8).rotateX(Math.PI), m.material); neck.position.y = -0.53; m.add(neck);
      this.ball3d = { m, line: this.string(0xc8d0cf), at: own ? V(e.attach[0] - cx, e.attach[1] - cy, e.attach[2] - cz) : new THREE.Vector3(0, craft.parts.find((p) => p.type === 'box').size[2] / 2 - cz, 0) }; this.extras.add(m, this.ball3d.line);
    }
    if (craft.kind === 'rocket') {
      const D = craft.aero.D; this.flame = new THREE.Group();
      this.flame.add(new THREE.Mesh(new THREE.ConeGeometry(D * 0.32, 1, 10).rotateX(Math.PI).translate(0, -0.5, 0), new THREE.MeshBasicMaterial({ color: 0xffa640, transparent: true, opacity: 0.85 })), new THREE.Mesh(new THREE.ConeGeometry(D * 0.17, 0.6, 8).rotateX(Math.PI).translate(0, -0.3, 0), new THREE.MeshBasicMaterial({ color: 0xfff3c9 })));
      this.flame.position.y = -cz; this.craft.add(this.flame);
      // Launch rail, tilted into the wind with the rocket
      const H = craft.rail.length + 0.6; this.railMesh = new THREE.Group();
      this.railMesh.add(mesh(new THREE.BoxGeometry(0.03, H, 0.03), flat(C.metal), -D / 2 - 0.03, 0, H / 2), mesh(new THREE.BoxGeometry(0.5, 0.03, 0.05), flat(C.dark), 0, 0, 0.02), mesh(new THREE.BoxGeometry(0.05, 0.03, 0.5), flat(C.dark), 0, 0, 0.02)); this.extras.add(this.railMesh);
    } else this.flame = this.railMesh = null;
    if (own) {
      craft.parts.filter((p) => p.type === 'srm').forEach((p, i) => {
        const f = new THREE.Group(), D = p.dia, at = p.pos.map((v, k) => v - p.dir[k] * p.len / 2);
        f.add(new THREE.Mesh(new THREE.ConeGeometry(D * 0.6, 1, 10).rotateX(Math.PI).translate(0, -0.5, 0), new THREE.MeshBasicMaterial({ color: 0xffa640, transparent: true, opacity: 0.85 }))); this.turn(f, p.axis); f.position.copy(V(at[0] - cx, at[1] - cy, at[2] - cz)); f.visible = false; this.craft.add(f); this.flames.push({ f, D });
      });
      if (craft.rail) { const H = craft.rail.length + 0.6, x = Math.min(...craft.contacts.map((c) => c.pos[0])) - cx - 0.04; this.ownRail = new THREE.Group(); this.ownRail.add(mesh(new THREE.BoxGeometry(0.03, H, 0.03), flat(C.metal), x, 0, H / 2)); this.extras.add(this.ownRail); } else this.ownRail = null;
      this.railTilt = null;
    }
  }

  string(color) { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color })); l.frustumCulled = false; l.set = (a, b) => { const p = l.geometry.attributes.position; p.setXYZ(0, a.x, a.y, a.z); p.setXYZ(1, b.x, b.y, b.z); p.needsUpdate = true; }; return l; }

  /** Parachute: striped canopy on lines, unit diameter, opening upwards. */
  canopy(c, i) {
    const g = new THREE.Group(), n = 12, tones = i ? [C.orange, C.white] : [0x3d8fe0, C.white];
    for (let k = 0; k < n; k++) { const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 2, 5, k * 2 * Math.PI / n, 2 * Math.PI / n, 0, Math.PI * 0.42), flat(tones[k % 2], { side: THREE.DoubleSide })); m.castShadow = true; g.add(m); }
    const pts = []; for (let k = 0; k < n; k++) { const a = k * 2 * Math.PI / n, r = 0.5 * Math.sin(Math.PI * 0.42); pts.push(new THREE.Vector3(Math.cos(a) * r, 0.5 * Math.cos(Math.PI * 0.42), Math.sin(a) * r), new THREE.Vector3(0, -0.95, 0)); }
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xc8d0cf }))); g.visible = false;
    const line = this.string(0xc8d0cf); line.visible = false; this.extras.add(g, line);
    return { g, line, c };
  }

  /** Models are built upright, then turned the way the part points. */
  turn(g, axis) { if (axis === 'forward') g.rotation.z = -Math.PI / 2; else if (axis === 'back') g.rotation.z = Math.PI / 2; else if (axis === 'down') g.rotation.x = Math.PI; else if (axis === 'left') g.rotation.x = -Math.PI / 2; else if (axis === 'right') g.rotation.x = Math.PI / 2; }

  /** Free-form craft: every part is drawn at its true size. */
  customModel(p, g, craft, xray) {
    const [a, b, h] = p.axis ? orient(p.axis, p.size) : p.size, block = (color, o) => g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(color, o)));
    if (p.type === 'motor' || p.type === 'rotor' || p.type === 'nose' || p.type === 'leg') this.model({ ...p, size: [a, b, h] }, g, craft, {});
    else if (p.type === 'tube') { const m = (c) => flat(c, { flatShading: false, transparent: xray, opacity: xray ? 0.35 : 1, depthWrite: !xray }); g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h, 24, 1, !p.sealed), Object.assign(m(p.sealed ? 0xe9c23b : C.white), { side: THREE.DoubleSide }))); if (!p.sealed) g.add(mesh(new THREE.CylinderGeometry(a / 2 + 0.0006, a / 2 + 0.0006, h * 0.05, 24, 1, true), m(C.orange), 0, 0, h * 0.2)); }
    else if (p.type === 'surface') this.panel(p, g);
    else if (p.type === 'beam') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h, 8), flat(C.carbon)));
    else if (p.type === 'srm') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h, 16), flat(C.dark)), mesh(new THREE.CylinderGeometry(a * 0.2, a * 0.35, a * 0.4, 12), flat(C.metal), 0, 0, -h / 2 - a * 0.15));
    else if (p.type === 'thruster') { g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h * 0.45, 20, 1, true), flat(C.dark, { side: THREE.DoubleSide })), mesh(new THREE.CylinderGeometry(0.018, 0.012, h, 10), flat(0x3d8fe0))); for (let i = 0; i < 3; i++) { const m = mesh(new THREE.BoxGeometry(a * 0.46, 0.003, 0.018), flat(C.white)); m.geometry.translate(a * 0.23, 0, 0); m.rotation.y = i * 2.094; g.add(m); } }
    else if (p.type === 'foam') block(C.white); else if (p.type === 'box') { block(0xf0efe8); g.add(mesh(new THREE.BoxGeometry(a + 0.004, h * 0.16, b + 0.004), flat(C.orange))); }
    else if (p.type === 'battery') { block(C.battery); g.add(mesh(new THREE.BoxGeometry(a * 0.55, h * 0.6, b + 0.002), flat(C.white))); }
    else if (p.type === 'solar') { block(0x16264f); const nx = Math.round(a / 0.127), ny = Math.round(b / 0.127), pts = []; for (let i = 0; i <= nx; i++) pts.push(new THREE.Vector3(-a / 2 + i * a / nx, h, -b / 2), new THREE.Vector3(-a / 2 + i * a / nx, h, b / 2)); for (let i = 0; i <= ny; i++) pts.push(new THREE.Vector3(-a / 2, h, -b / 2 + i * b / ny), new THREE.Vector3(a / 2, h, -b / 2 + i * b / ny)); g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x9fb2d8 }))); }
    else if (p.type === 'wheel') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, b, 18).rotateX(Math.PI / 2), flat(C.dark)), mesh(new THREE.CylinderGeometry(a * 0.25, a * 0.25, b * 1.05, 12).rotateX(Math.PI / 2), flat(C.metal)));
    else if (p.type === 'tank') g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(0x2f8fb5, { transparent: true, opacity: 0.75 })));
    else if (p.type === 'burnwire') g.add(mesh(new THREE.TorusGeometry(0.02, 0.0025, 5, 14), flat(C.orange)));
    else if (p.type === 'chute' || p.type === 'valve') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h, 12), flat(p.type === 'chute' ? C.orange : C.metal)));
    else if (p.type !== 'envelope' && p.type !== 'charge') block({ carrier: C.green, computer: 0x1d2326, sensors: C.white, servo: 0x3d62b0, ballast: 0x7a6a4a, pump: C.dark }[p.type] ?? C.metal);
    this.turn(g, p.axis);
  }

  /** A wing panel: four corners, a little thickness, and a hinged flap if it has a servo. */
  panel(p, g) {
    const at = (f, e, n) => p.root.map((v, k) => v + p.f[k] * f + p.e[k] * e + p.n[k] * n - p.pos[k]), c = p.chord, hinge = p.index < 0 ? -c / 2 : -c / 4;
    const cross = [p.f[1] * p.e[2] - p.f[2] * p.e[1], p.f[2] * p.e[0] - p.f[0] * p.e[2], p.f[0] * p.e[1] - p.f[1] * p.e[0]], hand = cross.reduce((s, v, k) => s + v * p.n[k], 0);
    const slab = (f0, f1, color, origin = [0, 0, 0]) => {
      const t = p.thick / 2, q = [[f0, 0], [f1, 0], [f1 - p.sweep, p.span], [f0 - p.sweep, p.span]], v = [...q.map(([f, e]) => at(f, e, t)), ...q.map(([f, e]) => at(f, e, -t))].map((x) => V(...x.map((y, k) => y - origin[k])));
      const geo = new THREE.BufferGeometry().setFromPoints([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0].map((_, i, all) => v[all[hand > 0 ? i : i - (i % 3) + [0, 2, 1][i % 3]]])); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, flat(color, { side: THREE.DoubleSide })); m.castShadow = m.receiveShadow = true; return m;
    };
    g.add(slab(hinge, c / 2, p.f[2] ? C.orange : C.white));
    if (p.index >= 0) {
      const o = at(hinge, 0, 0), pivot = new THREE.Group(), sign = hand > 0 ? -1 : 1;
      pivot.add(slab(-c / 2, hinge - c * 0.01, C.orange, o)); pivot.position.copy(V(...o)); g.add(pivot);
      this.flaps.push({ pivot, axis: V(...at(hinge, p.span, 0).map((v, k) => v - o[k])).normalize(), sign, index: p.index });
    }
  }

  /** Outline the selected part. */
  select(slot) {
    if (this.outline) { this.outline.removeFromParent(); this.outline.geometry.dispose(); this.outline = null; }
    const box = new THREE.Box3(), pose = [this.craft.position.clone(), this.craft.quaternion.clone()]; this.craft.position.set(0, 0, 0); this.craft.quaternion.identity(); this.craft.updateMatrixWorld(true);
    const mine = slot ? this.craft.children.filter((g) => g.userData.slot === slot) : [];
    mine.forEach((g) => box.expandByObject(g)); this.craft.position.copy(pose[0]); this.craft.quaternion.copy(pose[1]); this.craft.updateMatrixWorld(true);
    if (box.isEmpty()) return;
    this.outline = new THREE.Box3Helper(box.expandByScalar(0.006), 0xffd166); this.outline.material.depthTest = false; this.outline.renderOrder = 10; this.craft.add(this.outline);
  }

  /** Start moving the part under the pointer. Moves along the two axes you see best. */
  grab(ev, slot) {
    const hit = this.hits(ev).find((h) => h.object.userData.slot === slot); if (!hit) return null;
    const look = new THREE.Vector3(); this.camera.getWorldDirection(look); const [x, y, z] = [look.x, look.y, look.z].map(Math.abs), n = new THREE.Vector3(+(x >= y && x >= z), +(y > x && y >= z), +(z > x && z > y));
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point), from = hit.point.clone(); this.dragging = true;
    return { twin: !!hit.object.userData.twin, move: (e) => { const p = this.ray(e).ray.intersectPlane(plane, new THREE.Vector3()); if (!p) return null; p.sub(from); return [p.x, -p.z, p.y]; }, end: () => { this.dragging = false; } };
  }

  /** The shape of one part, centred on its own position. */
  model(p, g, craft, build) {
    const [x, y] = p.pos, [a, b, h] = p.size;
    if (p.type === 'hub') {
      g.add(mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.004, 8), flat(C.carbon), 0, 0, 0.013), mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.004, 8), flat(C.carbon), 0, 0, -0.013));
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.026, 6), flat(C.orange), sx * 0.035, sy * 0.03, 0));
      g.add(mesh(new THREE.ConeGeometry(0.014, 0.035, 3).rotateZ(-Math.PI / 2), flat(C.orange), 0.066, 0, 0)); // nose marker
    } else if (p.type === 'carrier' && craft.kind === 'quad') g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(C.green)));
    else if (p.type === 'computer' && craft.kind === 'quad') g.add(mesh(new THREE.BoxGeometry(a, 0.003, b), flat(0x1d2326)), mesh(new THREE.BoxGeometry(0.026, 0.004, 0.018), flat(C.metal, { metalness: 0.4, roughness: 0.4 }), 0.006, 0, 0.0035), mesh(new THREE.BoxGeometry(0.008, 0.004, 0.009), flat(C.metal), -a / 2 + 0.004, 0, 0.003)); // ESP32: shielded module and USB port
    else if (p.type === 'sensors' && craft.kind === 'quad') {
      const good = craft.sensors.q < 0.5;
      g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.03, 6), flat(C.dark), 0, 0, -0.018), mesh(new THREE.CylinderGeometry(good ? 0.03 : 0.022, good ? 0.033 : 0.024, h, 10), flat(good ? C.white : C.dark)), mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.002, 8), flat(C.orange), 0, 0, h / 2 + 0.001));
    } else if (p.type === 'battery' && craft.kind === 'quad') {
      g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(C.battery)), mesh(new THREE.BoxGeometry(a * 0.55, h * 0.6, b + 0.002), flat(C.white)));
      for (const k of [-0.3, 0.3]) g.add(mesh(new THREE.BoxGeometry(0.012, h + 0.004, b + 0.005), flat(C.dark), a * k));
    } else if (p.type === 'arm') g.add(mesh(new THREE.BoxGeometry(Math.hypot(x, y) * 2 - 0.04, 0.014, 0.018), flat(x > 0 ? C.orange : C.carbon)));
    else if (p.type === 'motor') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h * 0.6, 12), flat(C.metal), 0, 0, h * 0.15), mesh(new THREE.CylinderGeometry(a / 2 * 0.85, a / 2, h * 0.35, 12), flat(C.dark), 0, 0, -h * 0.33));
    else if (p.type === 'leg') g.add(mesh(new THREE.CylinderGeometry(0.005, 0.005, h, 6), flat(C.carbon)), mesh(new THREE.SphereGeometry(0.009, 6, 4), flat(C.dark), 0, 0, -h / 2 + 0.004));
    else if (p.type === 'chute' && craft.kind === 'quad') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, h, 10), flat(C.orange)));
    else if (p.type === 'rotor') {
      const blades = new THREE.Group(), R = p.D / 2;
      for (const s of [1, -1]) {
        const sh = new THREE.Shape(); sh.moveTo(0.004, -R * 0.05); sh.quadraticCurveTo(R * 0.35, -R * 0.16, R * 0.98, -R * 0.05); sh.lineTo(R, R * 0.02); sh.quadraticCurveTo(R * 0.4, R * 0.09, 0.004, R * 0.05);
        const bl = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.0015, bevelEnabled: false }).rotateX(-Math.PI / 2 + 0.16 * p.spin), flat(C.white, { side: THREE.DoubleSide }));
        bl.rotation.y = s > 0 ? 0 : Math.PI; if (p.spin < 0) bl.scale.z = -1; bl.castShadow = true; blades.add(bl);
      }
      const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: C.white, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
      g.add(blades, disc, mesh(new THREE.ConeGeometry(0.007, 0.014, 8), flat(C.orange), 0, 0, 0.007));
      this.props.push({ blades, disc, p, group: g });
    } else if (p.type === 'tube') {
      const band = (z0, len, color) => g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, len, 24), flat(color, { flatShading: false }), 0, 0, z0 + len / 2 - h / 2));
      band(0, h * 0.62, C.white); band(h * 0.62, h * 0.05, C.orange); band(h * 0.67, h * 0.33, C.white);
    } else if (p.type === 'nose') {
      const R = a / 2, r = { cone: (t) => t, ogive: (t) => { const k = (R * R + h * h) / (2 * R); return (Math.sqrt(k * k - (h * (1 - t)) ** 2) + R - k) / R; }, vk: (t) => Math.sqrt((Math.acos(1 - 2 * t) - Math.sin(2 * Math.acos(1 - 2 * t)) / 2) / Math.PI), para: (t) => 2 * t - t * t, ell: (t) => Math.sqrt(2 * t - t * t), blunt: (t) => Math.sqrt(2 * t - t * t) }[p.shapeName];
      const pts = []; for (let i = 0; i <= 20; i++) pts.push(new THREE.Vector2(Math.max(0, r(i / 20)) * R, h * (1 - i / 20)));
      const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 24), flat(C.orange, { flatShading: false, side: THREE.DoubleSide })); m.castShadow = true; g.add(m);
    } else if (p.type === 'fin') {
      const s = new THREE.Shape(), r0 = craft.aero.D / 2 - 0.002, off = Math.hypot(x, y); // x outward, y up
      s.moveTo(r0, 0); s.lineTo(r0, -p.root); s.lineTo(r0 + p.span, -p.sweep - p.tipC); s.lineTo(r0 + p.span, -p.sweep); s.closePath();
      const pivot = new THREE.Group(), m = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: p.thick, bevelEnabled: false }).translate(-off, p.foot - p.pos[2], -p.thick / 2), flat(p.index ? C.carbon : C.orange, { side: THREE.DoubleSide })); m.castShadow = true;
      pivot.add(m); g.add(pivot); g.rotation.y = p.angle; this.finMeshes[p.index] = pivot;
    } else if (p.type === 'srm') g.add(mesh(new THREE.CylinderGeometry(a / 2, a / 2, 0.03, 16), flat(C.dark), 0, 0, -h / 2 - 0.004));
    else if (p.type === 'box') {
      g.add(mesh(new THREE.BoxGeometry(a, h, b), flat(0xf0efe8)), mesh(new THREE.BoxGeometry(a + 0.004, h * 0.16, b + 0.004), flat(C.orange)), mesh(new THREE.CylinderGeometry(0.0015, 0.0015, 0.14, 5), flat(C.dark), a * 0.35, 0, -h / 2 - 0.07));
      if (build.box === 'x3') g.add(mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 14).rotateZ(Math.PI / 2), flat(C.dark), a / 2 + 0.01, 0, -h * 0.2));
    } else if (craft.kind === 'balloon' && p.type === 'valve') g.add(mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.05, 10).rotateX(Math.PI / 2), flat(C.metal), 0, -craft.parts[0].size[1] * 0.32, 0));
    else if (craft.kind === 'balloon' && p.type === 'burnwire') g.add(mesh(new THREE.TorusGeometry(0.02, 0.0025, 5, 14), flat(C.orange), 0, 0, 0.02));
  }

  night() {
    const r = rng(31), n = 900, p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const a = r() * 6.283, y = r() * 0.98 + 0.02, q = Math.sqrt(1 - y * y); p.set([Math.cos(a) * q * 3e5, y * 3e5, Math.sin(a) * q * 3e5], i * 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.35, fog: false })); this.stars.frustumCulled = false; this.scene.add(this.stars);
  }

  /** Parachutes, balloon, flame, smoke, moving fins, and the sky thinning out with height. */
  inFlight(s, pos, wind, smoke, dt) {
    const up = new THREE.Vector3(0, 1, 0), q = this.craft.quaternion, body = (v) => v.clone().applyQuaternion(q).add(pos), com = this.data.com;
    const flow = s ? V(s[F.wx] - s[F.vx], s[F.wy] - s[F.vy], s[F.wz] - s[F.vz]) : new THREE.Vector3(); // where drag points
    this.canopies.forEach(({ g, line, c }, i) => {
      const open = s ? s[F.chute0 + i] : 0; g.visible = line.visible = open > 0.02; if (!g.visible) return;
      const dir = flow.clone().normalize(), D = c.D * 0.75 * Math.max(0.15, open), o = c.attach ?? c.pos, at = body(V(o[0] - com[0], o[1] - com[1], o[2] - com[2]));
      g.scale.set(D, D * (1.5 - open * 0.5), D); g.quaternion.setFromUnitVectors(up, dir); g.position.copy(at).addScaledVector(dir, c.line + D * 0.95); line.set(at, at.clone().addScaledVector(dir, c.line));
    });
    if (this.ball3d) {
      const e = this.data.parts.find((p) => p.type === 'envelope'), D = s ? s[F.balloon] : Math.cbrt(6 * e.mass0V / Math.PI), { m, line, at: tie } = this.ball3d; m.visible = line.visible = D > 0.05;
      if (m.visible) { const at = body(tie), dir = up.clone().addScaledVector(s ? flow : V(...wind).multiplyScalar(0.4), 0.06).normalize(), L = 2; m.scale.setScalar(D); m.quaternion.setFromUnitVectors(up, dir); m.position.copy(at).addScaledVector(dir, L + D * 0.61); line.set(at, at.clone().addScaledVector(dir, L)); }
    }
    if (this.flame) {
      const on = s && s[F.push] > 1; this.flame.visible = !!on; if (on) { const D = this.data.aero.D; this.flame.scale.set(1, D * 5 * (0.9 + Math.random() * 0.25) * Math.min(1.6, 0.5 + s[F.push] / 400), 1); }
      if (s && !this.railTilt) this.railTilt = q.clone(); // the first pose seen in a flight is on the rail
      const tilt = s ? this.railTilt : new THREE.Quaternion(); this.railMesh.quaternion.copy(tilt); this.railMesh.position.set(0, 0, 0);
      this.finMeshes.forEach((m, i) => { m.rotation.x = s ? -s[F.s0 + i] * Math.PI / 180 : 0; });
    }
    this.flames.forEach(({ f, D }, i) => { f.visible = !!s && (Math.round(s[F.lit]) >> i & 1) === 1; if (f.visible) f.scale.set(1, D * 7 * (0.9 + Math.random() * 0.25), 1); });
    this.flaps.forEach(({ pivot, axis, sign, index }) => pivot.quaternion.setFromAxisAngle(axis, s ? sign * s[F.s0 + index] * Math.PI / 180 : 0));
    if (this.ownRail) { if (s && !this.railTilt) this.railTilt = q.clone(); this.ownRail.quaternion.copy(s ? this.railTilt : new THREE.Quaternion()); this.ownRail.position.set(s ? 0 : com[0], 0, 0); }
    const o = new THREE.Object3D(); this.puffs.count = Math.min(600, smoke.length);
    for (let i = 0; i < this.puffs.count; i++) { const [x, y, z, age] = smoke[i]; o.position.copy(V(x, y, z)); o.scale.setScalar(this.size * (0.1 + age * 0.45)); o.rotation.set(i, i * 2, 0); o.updateMatrix(); this.puffs.setMatrixAt(i, o.matrix); }
    this.puffs.instanceMatrix.needsUpdate = true;

    const h = Math.max(0, pos.y), k = 1 - Math.exp(-h / 14000), fog = this.scene.fog;
    this.scene.background.set(C.sky).lerp(new THREE.Color(C.space), k); fog.color.set(C.haze).lerp(new THREE.Color(C.space), k * 0.7); fog.near = 90 + h * 3; fog.far = 800 + h * 14;
    this.stars.material.opacity = 0.35 + 0.6 * k; this.stars.position.copy(this.camera.position);
    const cx = Math.round(this.camera.position.x / 50) * 50, cz = Math.round(this.camera.position.z / 50) * 50; this.seaPatch.position.x = cx; this.seaPatch.position.z = cz; this.seaFar.position.x = cx; this.seaFar.position.z = cz;
    this.seaPatch.visible = h < 1500;
  }

  arrow(color) {
    const g = new THREE.Group(), m = new THREE.MeshBasicMaterial({ color });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1, 6).translate(0, 0.5, 0), m), head = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.06, 8).translate(0, 0.03, 0), m);
    g.add(shaft, head); g.set = (len) => { g.visible = len > 0.02; shaft.scale.y = Math.max(len, 0.001); head.position.y = len; };
    this.arrows.add(g); return g;
  }

  frameCraft() {
    const s = this.size, up = this.data.kind === 'balloon' ? 1.9 : this.data.kind === 'rocket' ? 0.12 : 0;
    this.camera.position.set(s * 2.1, this.rest + up + s * (this.data.kind === 'quad' || this.data.kind === 'custom' ? 1.1 : 0.35), s * 2.5); this.controls.target.set(0, this.rest + up, 0); this.last.set(0, this.rest, 0);
  }
  frameFlight() { const k = this.data.kind, s = k === 'quad' ? 1 : k === 'custom' ? Math.min(3, Math.max(0.8, this.size * 1.4)) : k === 'rocket' ? Math.max(2.2, this.size * 2.4) : 3.6, up = k === 'balloon' ? 2.6 : 0; this.last.set(0, this.rest, 0); this.camera.position.set(-2.9 * s, 1.7 + (s - 1) * 0.5 + up, 2.7 * s); this.controls.target.set(0, this.rest + up, 0); }

  /** Where the pointer is aiming. */
  ray(ev) {
    const b = this.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((ev.clientX - b.left) / b.width * 2 - 1, 1 - (ev.clientY - b.top) / b.height * 2), this.camera); return ray;
  }
  hits(ev) { return this.ray(ev).intersectObjects(this.craft.children, true).filter((h) => h.object.userData.slot); }
  pick(ev) { const h = this.hits(ev); return (h.find((x) => !x.object.userData.shell) ?? h[0])?.object.userData.slot; } // see-through tubes let you pick what is inside

  /** s: an interpolated recorder row, or null while building. trail: rows up to the playhead. */
  render(s, dt, wind, trail, smoke = []) {
    const t = performance.now() / 1000;
    const pos = s ? V(s[F.x], s[F.y], s[F.z]) : this.home ?? new THREE.Vector3(0, this.rest, 0);
    this.craft.position.copy(pos);
    if (s) this.craft.quaternion.set(s[F.qx], s[F.qz], -s[F.qy], s[F.qw]).normalize(); else this.craft.quaternion.identity();
    this.markers.forEach((m) => { m.visible = !s; });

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
      this.thrustArrows.forEach((a, i) => { const q = this.props[i].group; a.position.copy(q.position).applyQuaternion(this.craft.quaternion).add(pos); a.quaternion.copy(this.craft.quaternion).multiply(q.quaternion); a.set(Math.max(0, s[F.T0 + i]) / (this.data.mass * 9.81) * 1.6); });
      const w = V(s[F.wx], s[F.wy], s[F.wz]), sp = w.length(), k = Math.max(1, this.size * 1.6);
      this.windArrow.position.copy(pos).addScaledVector(new THREE.Vector3(0, 1, 0), this.size * 1.6).addScaledVector(w, -0.05 * k); this.windArrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), sp > 0.01 ? w.divideScalar(sp) : new THREE.Vector3(0, 1, 0)); this.windArrow.set(sp * 0.1 * k); this.windArrow.children.forEach((c) => { c.scale.x = c.scale.z = k; });
    }

    this.inFlight(s, pos, wind, smoke, dt);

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
    if (!this.still && this.seaPatch.visible) {
      const p = this.seaGeo.attributes.position, h = 0.08 + Math.min(speed, 14) * 0.028;
      for (let i = 0; i < p.count; i++) { const x = this.seaBase[i * 3] + this.seaPatch.position.x, z = this.seaBase[i * 3 + 2] + this.seaPatch.position.z; p.setY(i, h * (Math.sin(x * 0.21 + t * 0.9) + Math.sin(z * 0.27 + x * 0.1 - t * 0.7))); }
      p.needsUpdate = true;
    }

    // Camera rides along with the craft, keeping whatever angle you dragged it to
    const move = pos.clone().sub(this.last); this.last.copy(pos);
    if (!s && this.home) move.set(0, 0, 0); // building: moving a part must not move the camera
    this.camera.position.add(move); this.controls.target.add(move);
    this.controls.update();
    const floor = Math.max(terrain(this.camera.position.x, -this.camera.position.z), SEA_LEVEL) + 0.15;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
    const span = this.data.kind === 'balloon' ? 16 : s ? 14 : Math.max(2, this.size * 2); if (this.sun.shadow.camera.right !== span) { Object.assign(this.sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 120 }); this.sun.shadow.camera.updateProjectionMatrix(); this.sun.shadow.normalBias = span * 0.002; }
    const gy = Math.max(terrain(pos.x, -pos.z), SEA_LEVEL);
    this.sun.target.position.set(pos.x, gy, pos.z); this.sun.position.set(pos.x + 46, gy + 34, pos.z + 26);
    this.renderer.render(this.scene, this.camera);
  }
}
