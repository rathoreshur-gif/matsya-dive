import * as THREE from 'three';
import meta from '../assets/matsya.json';
import type { Parts } from '../assets';
import { underwater } from '../render/materials';
import { POOL } from '../render/uniforms';
import type { Course } from '../world/course';

// Numbers below come from m7urdfnew_sdf_package/model.sdf and gamepad_controller.py.
const MASS = 40.82, IZZ = 7.9 + 1.84;
const ADDED = [0.196, 9.31, 9.31];
const DRAG_L = [130.7, 116.0, 116.0, 9.5], DRAG_Q = [14.5, 216.0, 350.0, 18.0];
const MAX_THRUST = 75, KP = [300, 300, 300, 25];
export const MAX = { linear: 1.4, yaw: 1.35, depth: 0.8 };
// Vectored X of four surge thrusters plus four vertical ones: force -> (Fx, Fy, Fz, Mz), and its pseudo-inverse.
const A = 1 / (4 * 0.707), B = 1 / (4 * 0.112);
const SPHERES: [number, number, number, number][] = [
  [0.27, 0.14, 0.02, 0.19], [0.27, -0.14, 0.02, 0.19], [-0.25, 0.14, 0.02, 0.19], [-0.25, -0.14, 0.02, 0.19], [0, 0, 0.02, 0.23],
];
export const GRIP = new THREE.Vector3(-0.39, 0.02, -0.385);
export const TUBE = new THREE.Vector3(0.35, 0, 0);
export const CRADLE = new THREE.Vector3(0, 0, -0.10);
const FLOOR_Z = -2.805, TOP_Z = 0.09;

export interface Command { surge: number; sway: number; heave: number; yaw: number }   // m/s, m/s, m/s, rad/s
export interface Hit { tag: string; speed: number; at: THREE.Vector3 }

const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class Vehicle {
  readonly group = new THREE.Group();     // at the true pose
  readonly lean = new THREE.Group();      // cosmetic pitch and roll live here
  readonly hull = new THREE.Group();
  readonly gripper = new THREE.Group();
  readonly torpedo: THREE.Mesh;
  readonly marker: THREE.Mesh;
  readonly head: THREE.SpotLight[] = [];
  pos = new THREE.Vector3();
  yaw = 0;
  vel = new THREE.Vector3();              // body frame
  r = 0;
  thrust = new Float32Array(8);
  grip = 0; gripTarget = 0;               // 0 open, 1 closed
  powered = false;
  hits: Hit[] = [];
  /** Local water level and slope, filled in by the world each frame. */
  sea = { h: 0, sx: 0, sy: 0 };
  /** 0 fully under, 1 riding as high as it can float. */
  afloat = 0;
  private hold = new THREE.Vector3();
  private holdYaw = 0;
  private active = [false, false, false, false];
  private ramp = [0, 0, 0, 0];
  private tilt = { p: 0, r: 0, vp: 0, vr: 0 };
  private spin = new Float32Array(8);
  private props: { mesh: THREE.Mesh; axis: THREE.Vector3; thruster: number }[] = [];
  private fingers: THREE.Mesh[] = [];
  private lift = 0;
  private water = new THREE.Vector3();
  private drift = new THREE.Vector3();
  /** Steady current, world frame, m/s. */
  readonly current = new THREE.Vector2();

  constructor(parts: Parts, props: Parts) {
    const std = (color: number, roughness: number, metalness = 0, spec = 0.5) =>
      underwater(new THREE.MeshStandardMaterial({ color, roughness, metalness }), { spec, fill: 1.9 });
    const M: Record<string, THREE.Material> = {
      hull_base_link: std(0xc21512, 0.34, 0.25, 0.8),
      hull_black: std(0x14181b, 0.48),
      hull_delrin: std(0xeef0ec, 0.42),
      hull_steelbar: std(0xbcc6cc, 0.26, 1),
      hull_aluminium: std(0x9aa5ab, 0.36, 0.9),
      hull_red_handle: std(0xd01a14, 0.32),
      hull_black_lconector: std(0x2a3034, 0.5, 0.3),
      hull_yellow_killswitch: std(0xffb800, 0.35),
      hull_green_elec: std(0x0f8a52, 0.4),
      hull_blue_thruster: std(0x1a4f8f, 0.38, 0.1),
      hull_light_red: std(0xe8542e, 0.3),
      grip_gripper_steel: std(0x3a86b4, 0.32, 0.7),
      grip_gripper_aluminium: std(0xb4bec6, 0.3, 0.9),
      finger: std(0x0aa0ee, 0.42),
      prop: std(0x0d1114, 0.4),
    };
    const add = (g: THREE.BufferGeometry, m: THREE.Material, to: THREE.Object3D) => {
      const o = new THREE.Mesh(g, m);
      o.castShadow = o.receiveShadow = true;
      to.add(o);
      return o;
    };
    for (const [name, geo] of Object.entries(parts)) {
      if (name.startsWith('prop_')) {
        const p = meta.props[+name.slice(5)];
        const o = add(geo.clone().translate(-p.pos[0], -p.pos[1], -p.pos[2]), M.prop, this.hull);
        o.position.set(p.pos[0], p.pos[1], p.pos[2]);
        const heave = p.axis[2] === 1, front = p.pos[0] > 0 ? 0 : 2, left = p.pos[1] > 0 ? 0 : 1;
        this.props.push({ mesh: o, axis: new THREE.Vector3(...(p.axis as [number, number, number])).normalize(), thruster: (heave ? 4 : 0) + front + left });
      } else if (name.startsWith('finger_')) {
        const piv = name.endsWith('left') ? [-0.4021, 0.1, -0.2831] : [-0.4021, -0.0667, -0.2831];
        const o = add(geo.clone().translate(-piv[0], -piv[1], -piv[2]), M.finger, this.gripper);
        o.position.set(piv[0], piv[1], piv[2]);
        o.userData.sign = name.endsWith('left') ? -1 : 1;
        this.fingers.push(o);
      } else if (name === 'hull_transparent') {
        const acrylic = underwater(new THREE.MeshStandardMaterial({
          color: 0xbfe6ee, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.22, depthWrite: false, envMapIntensity: 2.2,
        }), { spec: 1.6 });
        const o = add(geo, acrylic, this.hull);
        o.castShadow = false; o.renderOrder = 5;
      } else {
        add(geo, M[name] ?? M.hull_aluminium, name.startsWith('grip_') ? this.gripper : this.hull);
      }
    }
    const orange = underwater(new THREE.MeshStandardMaterial({ color: 0xff5a0a, roughness: 0.38, emissive: 0x5a1600, emissiveIntensity: 0.5 }));
    this.torpedo = add(props.payload_torpedo.clone().translate(-0.35, 0, 0), orange, this.hull);
    this.torpedo.position.copy(TUBE);
    this.marker = add(props.payload_marker, orange, this.hull);
    this.marker.position.copy(CRADLE);

    // Twin headlights under the nose.
    const lamp = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xeaf6ff, emissiveIntensity: 2.4 });
    for (const s of [-1, 1]) {
      const body = add(new THREE.CylinderGeometry(0.023, 0.026, 0.05, 20).rotateZ(Math.PI / 2), M.hull_black, this.hull);
      body.position.set(0.385, s * 0.115, -0.085);
      const glass = new THREE.Mesh(new THREE.CircleGeometry(0.019, 24).rotateY(Math.PI / 2), lamp);
      glass.position.set(0.4115, s * 0.115, -0.085);
      const spot = new THREE.SpotLight(0xe6f4ff, 3.2, 9, 0.46, 0.7, 1.4);
      spot.position.copy(glass.position);
      spot.target.position.set(3.5, s * 0.35, -0.45);
      this.hull.add(glass, spot, spot.target);
      this.head.push(spot);
    }
    this.hull.add(this.gripper);
    this.lean.add(this.hull);
    this.group.add(this.lean);
  }

  place(x: number, y: number, z: number, yaw: number) {
    this.pos.set(x, y, z); this.yaw = yaw; this.vel.set(0, 0, 0); this.r = 0;
    this.ramp.fill(0); this.active.fill(false); this.hits.length = 0;
    this.drift.set(0, 0, 0); this.water.set(0, 0, 0);
    this.anchor(); this.sync(0);
  }
  anchor() { this.hold.copy(this.pos); this.holdYaw = this.yaw; }

  /** Body offset -> world, at the true (level) pose the rules are judged on. */
  point(o: THREE.Vector3, out = new THREE.Vector3()) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return out.set(this.pos.x + c * o.x - s * o.y, this.pos.y + s * o.x + c * o.y, this.pos.z + o.z);
  }
  get speed() { return this.vel.length(); }
  gripPoint(out = new THREE.Vector3()) { this.point(GRIP, out); out.z += this.lift; return out; }

  /**
   * One physics step: the cascade from gamepad_controller.py. Sticks ask for a
   * velocity; drag is fed forward; whatever the thrusters can really deliver is
   * applied. Axes nobody is touching hold their position.
   */
  step(dt: number, cmd: Command, course: Course, swirl: number) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), v = this.vel;
    // The pool water wanders a little: slow drift with no preferred direction.
    const k = Math.exp(-dt / 12), n = Math.sqrt(1 - k * k) * 0.055 * swirl;
    this.drift.multiplyScalar(k).add(this.water.set(gauss() * n, gauss() * n, gauss() * n * 0.3));
    const wx = this.drift.x + this.current.x, wy = this.drift.y + this.current.y, cx = c * wx + s * wy, cy = -s * wx + c * wy, cz = this.drift.z;

    const want = [cmd.surge, cmd.sway, cmd.heave, cmd.yaw];
    const moving = [Math.abs(want[0]) > 1e-3 || Math.abs(want[1]) > 1e-3, false, Math.abs(want[2]) > 1e-3, Math.abs(want[3]) > 1e-3];
    moving[1] = moving[0];
    // On release, aim the hold point where a firm brake will actually stop.
    if (!moving[0]) {
      if (this.active[0]) { this.hold.x = this.pos.x + (c * v.x - s * v.y) * 0.28; this.hold.y = this.pos.y + (s * v.x + c * v.y) * 0.28; }
      const ex = this.hold.x - this.pos.x, ey = this.hold.y - this.pos.y;
      want[0] = clamp(1.6 * (c * ex + s * ey), 0.6); want[1] = clamp(1.6 * (-s * ex + c * ey), 0.6);
    }
    if (!moving[2]) {
      if (this.active[2]) this.hold.z = this.pos.z + v.z * 0.25;
      want[2] = clamp(2 * (this.hold.z - this.pos.z), 0.5);
    }
    if (!moving[3]) {
      if (this.active[3]) this.holdYaw = this.yaw + this.r * 0.22;
      want[3] = clamp(3 * wrap(this.holdYaw - this.yaw), 0.9);
    }
    this.active = moving as any;
    const rate = [3.2, 3.2, 2.6, 6.5];
    for (let i = 0; i < 4; i++) this.ramp[i] += clamp(want[i] - this.ramp[i], rate[i] * dt);

    const rel = [v.x - cx, v.y - cy, v.z - cz, this.r], cur = [v.x, v.y, v.z, this.r];
    const f = [0, 0, 0, 0];
    if (this.powered) {
      for (let i = 0; i < 4; i++) f[i] = DRAG_L[i] * this.ramp[i] + DRAG_Q[i] * this.ramp[i] * Math.abs(this.ramp[i]) + KP[i] * (this.ramp[i] - cur[i]);
    } else f[2] = 6;                                           // slightly buoyant, as the real one is
    // Split over the eight thrusters, saturate each, and see what is left.
    const t = this.thrust;
    const fx = f[0] * A, fy = f[1] * A, mz = f[3] * B, hz = f[2] / 4;
    t[0] = fx - fy - mz; t[1] = fx + fy + mz; t[2] = fx + fy - mz; t[3] = fx - fy + mz;
    const peak = Math.max(MAX_THRUST, Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2]), Math.abs(t[3]));
    for (let i = 0; i < 4; i++) t[i] *= MAX_THRUST / peak;
    for (let i = 4; i < 8; i++) t[i] = clamp(hz, MAX_THRUST);
    const Fx = 0.707 * (t[0] + t[1] + t[2] + t[3]), Fy = 0.707 * (-t[0] + t[1] + t[2] - t[3]);
    // Whatever sticks out of the water is dead weight, and thrusters near the surface suck air.
    const e = THREE.MathUtils.clamp((this.pos.z + 0.10 - this.sea.h) / 0.3, 0, 1);
    this.afloat = e;
    const Fz = t[4] * 4 * (1 - 0.45 * e) - 640 * e, Mz = 0.112 * (-t[0] + t[1] - t[2] + t[3]);
    const drag = (i: number) => DRAG_L[i] * rel[i] + DRAG_Q[i] * rel[i] * Math.abs(rel[i]);
    const ax = (Fx - drag(0)) / (MASS + ADDED[0]), ay = (Fy - drag(1)) / (MASS + ADDED[1]), az = (Fz - drag(2)) / (MASS + ADDED[2]);
    v.x += ax * dt; v.y += ay * dt; v.z += az * dt;
    this.r += ((Mz - drag(3)) / IZZ) * dt;
    this.yaw = wrap(this.yaw + this.r * dt);
    this.pos.x += (c * v.x - s * v.y) * dt;
    this.pos.y += (s * v.x + c * v.y) * dt;
    this.pos.z += v.z * dt;
    this.collide(course);

    // Roll and pitch are locked in the simulator too; here they only lean for show.
    const ride = Math.min(1, e * 2.2), sf = this.sea.sx * c + this.sea.sy * s, sl = -this.sea.sx * s + this.sea.sy * c;
    const tp = clamp(-ax * 0.035 - v.x * 0.045 + v.z * v.x * 0.12 - ride * (sf * 0.9 + v.x * 0.05), 0.26), tr = clamp(-v.y * 0.10 - this.r * v.x * 0.11 + ride * sl * 0.9, 0.28);
    const q = this.tilt;
    q.vp += ((tp - q.p) * 46 - q.vp * 8.5) * dt; q.p += q.vp * dt;
    q.vr += ((tr - q.r) * 46 - q.vr * 8.5) * dt; q.r += q.vr * dt;
  }

  private collide(course: Course) {
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    const push = (depth: number, tag: string) => {
      this.pos.addScaledVector(n, depth);
      const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
      const nb = [c * n.x + s * n.y, -s * n.x + c * n.y, n.z];
      const vn = this.vel.x * nb[0] + this.vel.y * nb[1] + this.vel.z * nb[2];
      if (vn < 0) {
        const j = -vn * 1.25;
        this.vel.x += nb[0] * j; this.vel.y += nb[1] * j; this.vel.z += nb[2] * j;
        const rx = p.x - this.pos.x, ry = p.y - this.pos.y;
        this.r += clamp((rx * n.y - ry * n.x) * j * 1.6, 0.5);
        if (-vn > 0.05) this.hits.push({ tag, speed: -vn, at: p.clone() });
      }
      this.hold.addScaledVector(n, Math.max(0, -(this.hold.clone().sub(this.pos).dot(n))));
    };
    const local = new THREE.Vector3();
    for (const [sx, sy, sz, sr] of SPHERES) {
      const at = () => this.point(local.set(sx, sy, sz), p);
      at();
      for (const o of course.posts) {
        const dz = Math.max(o.z0 - p.z, 0, p.z - o.z1), dx = p.x - o.x, dy = p.y - o.y, d = Math.hypot(dx, dy);
        if (dz > sr || d > sr + o.r || d < 1e-5) continue;
        n.set(dx / d, dy / d, 0); push(sr + o.r - d, o.tag); at();
      }
      for (const b of course.boxes) {
        const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = p.x - b.c[0], dy = p.y - b.c[1];
        const lx = c * dx + s * dy, ly = -s * dx + c * dy, lz = p.z - b.c[2];
        const qx = clamp(lx, b.h[0]), qy = clamp(ly, b.h[1]), qz = clamp(lz, b.h[2]);
        let ex = lx - qx, ey = ly - qy, ez = lz - qz;
        const d = Math.hypot(ex, ey, ez);
        if (d >= sr) continue;
        if (d < 1e-5) { ex = 0; ey = 0; ez = 1; n.set(0, 0, 1); push(b.h[2] - lz + sr, b.tag); at(); continue; }
        ex /= d; ey /= d; ez /= d;
        n.set(c * ex - s * ey, s * ex + c * ey, ez); push(sr - d, b.tag); at();
      }
      const wall = (nx: number, ny: number, depth: number) => { if (depth > 0) { n.set(nx, ny, 0); push(depth, 'wall'); at(); } };
      wall(1, 0, POOL.x0 + sr + 0.06 - p.x); wall(-1, 0, p.x + sr + 0.06 - POOL.x1);
      wall(0, 1, POOL.y0 + sr + 0.06 - p.y); wall(0, -1, p.y + sr + 0.06 - POOL.y1);
    }
    if (this.pos.z < FLOOR_Z) { this.pos.z = FLOOR_Z; this.vel.z = Math.max(0, this.vel.z); this.hold.z = Math.max(this.hold.z, FLOOR_Z); }
    if (this.pos.z > TOP_Z) { this.pos.z = TOP_Z; this.vel.z = Math.min(0, this.vel.z); this.hold.z = Math.min(this.hold.z, TOP_Z); }
  }

  /** The balls that stand in for the hull when it pushes water about. */
  bodies(f: (x: number, y: number, z: number, r: number) => void) {
    const p = new THREE.Vector3(), o = new THREE.Vector3();
    for (const [x, y, z, r] of [[0.28, 0.17, 0.07, 0.17], [0.28, -0.17, 0.07, 0.17], [-0.27, 0.17, 0.07, 0.17], [-0.27, -0.17, 0.07, 0.17], [0, 0, 0.08, 0.2]]) { this.point(o.set(x, y, z), p); f(p.x, p.y, p.z, r); }
  }
  /** Thruster outlets with how hard each is working, 0..1. */
  jets(f: (x: number, y: number, z: number, power: number) => void) {
    const p = new THREE.Vector3(), o = new THREE.Vector3();
    [[0.41, 0.245], [0.41, -0.245], [-0.39, 0.245], [-0.39, -0.245], [0.24, 0.3], [0.24, -0.3], [-0.215, 0.3], [-0.215, -0.3]].forEach(([x, y], i) => { this.point(o.set(x, y, 0.07), p); f(p.x, p.y, p.z, Math.abs(this.thrust[i]) / MAX_THRUST); });
  }

  /** Push the state into the scene graph. */
  sync(dt: number, course?: Course) {
    this.group.position.copy(this.pos);
    this.group.rotation.z = this.yaw;
    this.lean.rotation.set(this.tilt.r, this.tilt.p, 0);
    for (const p of this.props) {
      const t = this.thrust[p.thruster], target = Math.sign(t) * Math.sqrt(Math.abs(t)) * 9;
      this.spin[p.thruster] += (target - this.spin[p.thruster]) * Math.min(1, dt * 9);
      p.mesh.rotateOnAxis(p.axis, this.spin[p.thruster] * dt);
    }
    this.grip += clamp(this.gripTarget - this.grip, dt * 9);
    for (const f of this.fingers) f.rotation.x = f.userData.sign * (-0.42 + this.grip * 0.50);
    if (course) {
      // The gripper rides up its slide rather than digging into what is below.
      const g = this.point(GRIP), floor = course.ground(g.x, g.y, g.z + 0.35);
      const need = clamp(Math.max(0, floor + 0.012 - (this.pos.z - 0.411)), 0.3);
      this.lift += (need - this.lift) * Math.min(1, dt * 14);
      this.gripper.position.z = this.lift;
    }
  }
}

let spare: number | null = null;
function gauss() {
  if (spare !== null) { const s = spare; spare = null; return s; }
  const u = Math.sqrt(-2 * Math.log(1 - Math.random())), a = 2 * Math.PI * Math.random();
  spare = u * Math.sin(a);
  return u * Math.cos(a);
}
