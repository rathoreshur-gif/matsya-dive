import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { art, Parts } from '../assets';
import { BINS, BOARD, GATE, Layout, OCTAGON, Placement, toLocal, toWorld, V3 } from '../game/config';
import { underwater } from '../render/materials';

/** `rest` is where dropped things settle, when that is not the top: the pads are open trays. */
export interface Box { c: V3; yaw: number; h: V3; tag: string; rest?: number }
export interface Post { x: number; y: number; z0: number; z1: number; r: number; tag: string }
export interface Pickup {
  name: string; mesh: THREE.Object3D; pos: THREE.Vector3; vel: THREE.Vector3; yaw: number; h: number;
  state: 'rest' | 'fall' | 'pull' | 'held' | 'done'; settle: number; pad: string;
}

export const ORANGE = new THREE.Color(1.0, 0.16, 0.015), MINT = new THREE.Color(0.10, 0.95, 0.48);
const PICK_SCALE = 1.75;      // drawn larger than the 7 cm grasp box so it reads from the chase camera

/** All competition props, placed from a layout, with simple colliders to match. */
export class Course {
  readonly group = new THREE.Group();
  boxes: Box[] = [];
  posts: Post[] = [];
  pickups: Pickup[] = [];
  layout: Layout;
  private frames: Record<string, THREE.Group> = {};
  private poleGroups: THREE.Group[] = [];
  private marks = new Map<string, { mat: THREE.MeshStandardMaterial; done: boolean; pulse: number }>();
  private paths: THREE.Mesh[] = [];
  private lines: THREE.LineSegments;
  private weights: THREE.InstancedMesh;
  private bandDone = { value: 0 };

  constructor(parts: Parts) {
    const plastic = (color: number, roughness = 0.42) => underwater(new THREE.MeshStandardMaterial({ color, roughness }), { fade: true, spec: 0.5, fill: 1.2 });
    const printed = (tex: THREE.Texture, side: THREE.Side = THREE.FrontSide) =>
      underwater(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side, alphaTest: 0.5 }), { fade: true, spec: 0.4, fill: 1.35 });
    const mesh = (name: string, mat: THREE.Material) => {
      const m = new THREE.Mesh(parts[name], mat);
      m.castShadow = m.receiveShadow = true; m.name = name;
      return m;
    };
    for (const k of ['gate', 'bins', 'torpedo', 'octagon']) {
      this.frames[k] = new THREE.Group();
      this.group.add(this.frames[k]);
    }

    // Gate: white PVC with orange sleeves, which turn green once it is cleared.
    const pvc = underwater(new THREE.MeshStandardMaterial({ color: 0xf1f3ee, roughness: 0.35 }), {
      fade: true, spec: 0.5, uniforms: { uDone: this.bandDone },
      head: 'uniform float uDone;',
      surface: /* glsl */`{
        float along = abs(normal.z) < 2.0 ? vWP.z * 4.0 : 0.0;
        float b = smoothstep(0.46, 0.5, abs(fract(along) - 0.5) * 2.0);
        vec3 c = mix(vec3(1.0, 0.125, 0.008), vec3(0.05, 0.75, 0.33), uDone);
        diffuseColor.rgb = mix(diffuseColor.rgb, c, b);
        totalEmissiveRadiance += c * b * (0.20 + uDone * 0.35);
      }`,
    });
    this.frames.gate.add(mesh('gate_frame', pvc),
      mesh('gate_sign_rescue', printed(art.gate_rescue, THREE.DoubleSide)), mesh('gate_sign_survey', printed(art.gate_survey, THREE.DoubleSide)));

    // Slalom poles hang between a float and a mooring line.
    const red = plastic(0xe01818, 0.3), white = plastic(0xf4f6f4, 0.3), foam = plastic(0x10161a, 0.9);
    for (let i = 0; i < 9; i++) {
      const g = new THREE.Group(), isRed = i % 3 === 1;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.9, 24).rotateX(Math.PI / 2).translate(0, 0, 0.45), isRed ? red : white);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.05, 24).rotateX(Math.PI / 2).translate(0, 0, 0.885), foam);
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.022, 0.05, 20).rotateX(Math.PI / 2).translate(0, 0, -0.02), foam);
      g.add(pole, cap, foot);
      if (isRed) {
        const m = this.mark(`slalom_${Math.floor(i / 3)}`);
        for (const z of [0.12, 0.78]) g.add(new THREE.Mesh(new THREE.TorusGeometry(0.033, 0.009, 10, 32).translate(0, 0, z), m));
      }
      g.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
      this.poleGroups.push(g);
      this.group.add(g);
    }

    // Bins.
    const b = this.frames.bins, tub = plastic(0xe9eeec, 0.45), stand = plastic(0xdfe6e4, 0.5), green = plastic(0x3edd9e, 0.4);
    tub.side = THREE.DoubleSide;
    b.add(mesh('bins_stand', stand), mesh('bins_green_1', green), mesh('bins_green_2', green));
    BINS.boxes.forEach((box, i) => {
      b.add(mesh(`bins_${box.name}`, tub));
      b.add(mesh(`bins_${box.name}_art`, printed(i === 1 || i === 2 ? art.bin_blood : art.bin_fire, THREE.DoubleSide)));
      b.add(new THREE.Mesh(frame(box.x, box.y, box.z[1] + 0.006, 0.012), this.mark(`bins_${box.name}`)));
    });

    // Torpedo board.
    const t = this.frames.torpedo;
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.587, 0.587).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2), printed(boardArt()));
    panel.position.set(-0.0135, -0.0035, -0.1765); panel.receiveShadow = true;
    t.add(mesh('torpedo_board', plastic(0xe4eaea, 0.5)), mesh('torpedo_art', printed(art.torpedo, THREE.DoubleSide)), panel);
    for (const h of BOARD.holes) {
      const r = (h.y[1] - h.y[0]) / 2;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.016, 0.0075, 12, 56).rotateY(Math.PI / 2), this.mark(`torpedo_${h.name}`));
      ring.position.set(-0.02, (h.y[0] + h.y[1]) / 2, (h.z[0] + h.z[1]) / 2);
      t.add(ring);
    }

    // Octagon table, its two delivery pads and the four pickups.
    const o = this.frames.octagon;
    o.add(mesh('octagon_table', plastic(0x3f6470, 0.55)), mesh('octagon_pad_a', printed(art.pad_warning)), mesh('octagon_pad_b', printed(art.pad_rescue)));
    for (const p of OCTAGON.pads) o.add(new THREE.Mesh(frame(p.x, p.y, p.z + 0.006, 0.011), this.mark(`octagon_${p.name}`)));
    const artOf: Record<string, THREE.Texture> = { bandaid: art.pick_bandaid, plug: art.pick_plug, capsule: art.pick_capsule, screw: art.pick_screw };
    for (const p of OCTAGON.pickups) {
      const holder = this.pickupMesh(p.name, p.h * PICK_SCALE, artOf[p.name]);
      this.group.add(holder);
      this.pickups.push({ name: p.name, mesh: holder, pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, h: p.h * PICK_SCALE, state: 'rest', settle: 0, pad: '' });
    }

    // Orange path markers on the floor point at the next task, as at RoboSub.
    const pathMat = plastic(0xff6a10, 0.55);
    const strip = mergeGeometries([
      new THREE.BoxGeometry(1.05, 0.15, 0.016).toNonIndexed(),
      ...[1, -1].map((s) => new THREE.BoxGeometry(0.34, 0.1, 0.016).translate(-0.17, 0, 0).rotateZ(s * 0.75).translate(0.6, 0, 0).toNonIndexed()),
    ]);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(strip, pathMat);
      m.receiveShadow = m.castShadow = true;
      this.paths.push(m);
      this.group.add(m);
    }

    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x0c2a33 }));
    this.lines.frustumCulled = false;
    this.weights = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.085, 0.10, 0.09, 24).rotateX(Math.PI / 2).translate(0, 0, 0.045), plastic(0x20282b, 0.85), 11);
    this.weights.castShadow = this.weights.receiveShadow = true;
    this.weights.frustumCulled = false;
    this.group.add(this.lines, this.weights);
  }

  /** A chunky token: coloured rim, the official picture on top. */
  private pickupMesh(name: string, h: number, tex: THREE.Texture) {
    const g = new THREE.Group(), r = 0.035 * PICK_SCALE, round = name === 'capsule' || name === 'screw';
    const rim = { bandaid: 0x1f8fe8, plug: 0x6a3fd0, capsule: 0xf0245e, screw: 0xff9d0a }[name];
    const body = new THREE.Mesh(round ? new THREE.CylinderGeometry(r, r, h, 40).rotateX(Math.PI / 2) : new RoundedBoxGeometry(r * 2, r * 2, h, 4, 0.008),
      underwater(new THREE.MeshStandardMaterial({ color: rim, roughness: 0.35, emissive: rim, emissiveIntensity: 0.22 }), { spec: 0.6 }));
    const top = new THREE.Mesh(round ? new THREE.CircleGeometry(r * 0.9, 40) : new THREE.PlaneGeometry(r * 1.78, r * 1.78),
      underwater(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, color: 0xd8dede }), { spec: 0.4 }));
    { const uv = top.geometry.getAttribute('uv'); for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); }
    top.rotation.z = -Math.PI / 2; top.position.z = h / 2 + 0.0012;
    body.castShadow = body.receiveShadow = top.receiveShadow = true;
    g.add(body, top);
    return g;
  }

  private mark(id: string) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: ORANGE.clone(), emissiveIntensity: 1, roughness: 1 });
    this.marks.set(id, { mat, done: false, pulse: 0 });
    return mat;
  }

  setLayout(l: Layout) {
    this.layout = l;
    const set = (g: THREE.Object3D, p: Placement, dz = 0) => { g.position.set(p.x, p.y, p.z + dz); g.rotation.z = p.yaw; };
    set(this.frames.gate, l.gate);
    set(this.frames.bins, l.bins, BINS.dz);
    set(this.frames.torpedo, l.torpedo, BOARD.dz);
    set(this.frames.octagon, l.octagon, OCTAGON.dz);
    l.poles.forEach((p, i) => { this.poleGroups[i].position.set(p.x, p.y, p.z); });

    // colliders
    this.posts = l.poles.map((p) => ({ x: p.x, y: p.y, z0: p.z - 0.05, z1: p.z + 0.92, r: 0.028, tag: 'pole' }));
    this.boxes = [];
    const box = (p: Placement, dz: number, x: number[], y: number[], z: number[], tag: string, rest?: number) => {
      const c = toWorld(p, (x[0] + x[1]) / 2, (y[0] + y[1]) / 2, dz + (z[0] + z[1]) / 2);
      this.boxes.push({ c, yaw: p.yaw, h: [(x[1] - x[0]) / 2, (y[1] - y[0]) / 2, (z[1] - z[0]) / 2], tag, rest });
    };
    const g = l.gate;
    box(g, 0, [-0.039, 0.012], [-1.252, -1.201], [-1.208, 0.367], 'gate');
    box(g, 0, [-0.039, 0.012], [1.796, 1.847], [-1.208, 0.367], 'gate');
    box(g, 0, [-0.039, 0.012], [-1.252, 1.847], [0.316, 0.367], 'gate');
    box(g, 0, [-0.039, 0.012], [0.272, 0.323], [-0.284, 0.367], 'gate');
    for (const b of BINS.boxes) box(l.bins, BINS.dz, b.x, b.y, b.z, 'bins');
    box(l.bins, BINS.dz, [0.99, 1.05], [-1.11, -1.05], [0.893, 1.2], 'bins');
    box(l.bins, BINS.dz, [0.99, 1.05], [-0.325, -0.265], [0.893, 1.35], 'bins');
    box(l.bins, BINS.dz, [0.99, 1.05], [0.358, 0.418], [0.893, 1.72], 'bins');
    box(l.torpedo, BOARD.dz, [-0.02, 0.035], [-0.368, 0.368], [-0.55, 0.55], 'board');
    box(l.octagon, OCTAGON.dz, [-0.6, 0.6], [-0.6, 0.6], [-0.056, 0.05], 'octagon');
    for (const p of OCTAGON.pads) box(l.octagon, OCTAGON.dz, p.x, p.y, [-0.056, p.z], 'octagon', l.octagon.z + OCTAGON.dz - 0.034);

    // mooring lines and their weights
    const pts: number[] = [], m = new THREE.Matrix4();
    let w = 0;
    const moor = (x: number, y: number, z: number) => {
      pts.push(x, y, z, x, y, -2.92);
      this.weights.setMatrixAt(w++, m.makeTranslation(x, y, -3));
    };
    for (const y of [-1.2265, 1.8215]) { const q = toWorld(g, -0.013, y, -1.2); moor(q[0], q[1], q[2]); }
    l.poles.forEach((p) => moor(p.x, p.y, p.z - 0.04));
    this.weights.instanceMatrix.needsUpdate = true;
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));

    // path markers: between consecutive tasks, pointing onward
    const bc = toWorld(l.bins, 1.02, -0.33, 0);
    const route = [[g.x, g.y], [l.slalom.x, l.slalom.y], [bc[0], bc[1]], [l.torpedo.x - 1.2, l.torpedo.y], [l.octagon.x, l.octagon.y]];
    this.paths.forEach((p, i) => {
      const a = route[i], z = route[i + 1], f = i === 0 ? 0.36 : 0.5;
      p.position.set(a[0] + (z[0] - a[0]) * f, a[1] + (z[1] - a[1]) * f, -2.988);
      p.rotation.z = Math.atan2(z[1] - a[1], z[0] - a[0]);
    });
    this.reset();
  }

  reset() {
    for (const m of this.marks.values()) { m.done = false; m.pulse = 0; }
    this.bandDone.value = 0;
    OCTAGON.pickups.forEach((p, i) => {
      const q = this.pickups[i], w = toWorld(this.layout.octagon, p.x, p.y, OCTAGON.dz + 0.05 + q.h / 2);
      q.pos.set(...w); q.vel.set(0, 0, 0); q.yaw = this.layout.octagon.yaw; q.state = 'rest'; q.settle = 0; q.pad = '';
    });
  }

  setDone(id: string) {
    if (id === 'gate') { this.bandDone.value = 1; return; }
    const m = this.marks.get(id);
    if (m) { m.done = true; m.pulse = 1; }
  }

  update(dt: number, t: number) {
    const c = new THREE.Color();
    for (const m of this.marks.values()) {
      m.pulse = Math.max(0, m.pulse - dt * 0.7);
      c.copy(m.done ? MINT : ORANGE);
      m.mat.emissive.copy(c);
      m.mat.emissiveIntensity = m.done ? 1.1 + m.pulse * 9 : 1.15 + 0.5 * Math.sin(t * 2.6);
    }
    for (const p of this.pickups) { p.mesh.position.copy(p.pos); p.mesh.rotation.z = p.yaw; }
  }

  /** Height of whatever solid surface is under a point, for things that come to rest. */
  ground(x: number, y: number, below = Infinity, skip = 'gate'): number {
    let h = -3;
    for (const b of this.boxes) {
      if (b.tag === 'gate' || b.tag === skip) continue;
      const top = b.rest ?? b.c[2] + b.h[2];
      if (top <= h || top > below + 0.02) continue;
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.c[0], dy = y - b.c[1];
      if (Math.abs(c * dx + s * dy) < b.h[0] && Math.abs(-s * dx + c * dy) < b.h[1]) h = top;
    }
    return h;
  }

  binCentre(i: number): V3 {
    const b = BINS.boxes[i];
    return toWorld(this.layout.bins, (b.x[0] + b.x[1]) / 2, (b.y[0] + b.y[1]) / 2, BINS.dz + b.z[1]);
  }
  holeCentre(i: number): V3 {
    const h = BOARD.holes[i];
    return toWorld(this.layout.torpedo, 0, (h.y[0] + h.y[1]) / 2, BOARD.dz + (h.z[0] + h.z[1]) / 2);
  }
  padCentre(i: number): V3 {
    const p = OCTAGON.pads[i];
    return toWorld(this.layout.octagon, 0, (p.y[0] + p.y[1]) / 2, OCTAGON.dz + p.z);
  }
  gateCentre(half: 1 | -1 = 1): V3 {
    const mid = half > 0 ? (GATE.divider + GATE.openingY[1]) / 2 : (GATE.divider + GATE.openingY[0]) / 2;
    return toWorld(this.layout.gate, 0, mid, -0.45);
  }
  local = { gate: (x: number, y: number, z: number) => toLocal(this.layout.gate, x, y, z) };
}

/**
 * The panel players aim at. In the simulator the artwork sits on the far face of
 * the board and upside down, so this lays the same pictures out upright on the
 * approach side, around the holes exactly where they are.
 */
function boardArt() {
  const S = 1024, c = document.createElement('canvas'), g = c.getContext('2d'), src = art.torpedo.image as CanvasImageSource & { width: number };
  c.width = c.height = S;
  g.fillStyle = '#f6f8f6'; g.fillRect(0, 0, S, S);
  const put = (sx: number, sy: number, sw: number, sh: number, cx: number, cy: number, k = 1) =>
    g.drawImage(src, sx * src.width, sy * src.width, sw * src.width, sh * src.width, (cx - sw * k / 2) * S, (cy - sh * k / 2) * S, sw * k * S, sh * k * S);
  put(0.06, 0.0, 0.20, 0.26, 0.146, 0.36);            // blood drop over the big lower hole
  put(0.75, 0.46, 0.22, 0.255, 0.85, 0.39);           // flame under the big upper hole
  put(0.02, 0.64, 0.365, 0.32, 0.21, 0.135, 0.8);     // fire engine beside the small upper hole
  put(0.61, 0.01, 0.37, 0.30, 0.80, 0.84, 0.95);      // ambulance beside the small lower hole
  for (const h of BOARD.holes) {
    const u = (0.29 - (h.y[0] + h.y[1]) / 2) / 0.587, v = (0.117 - (h.z[0] + h.z[1]) / 2) / 0.587, r = (h.y[1] - h.y[0]) / 2 / 0.587;
    g.fillStyle = '#e3150c'; g.beginPath(); g.arc(u * S, v * S, (r + 0.024) * S, 0, 7); g.fill();
    g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(u * S, v * S, r * S, 0, 7); g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

/** A thin rectangular outline lying flat, used to ring bins and pads. */
function frame(x: number[], y: number[], z: number, w: number) {
  const X = x[1] - x[0], Y = y[1] - y[0], cx = (x[0] + x[1]) / 2, cy = (y[0] + y[1]) / 2, t = 0.01;
  return mergeGeometries([
    new THREE.BoxGeometry(X + w * 2, w, t).translate(cx, y[0] - w / 2, z), new THREE.BoxGeometry(X + w * 2, w, t).translate(cx, y[1] + w / 2, z),
    new THREE.BoxGeometry(w, Y, t).translate(x[0] - w / 2, cy, z), new THREE.BoxGeometry(w, Y, t).translate(x[1] + w / 2, cy, z),
  ]);
}
