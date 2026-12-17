import * as THREE from 'three';
import { POOL } from '../render/uniforms';
import type { Game } from './game';
import type { Vehicle } from './vehicle';

export type View = 'chase' | 'nose' | 'down';
const V = THREE.Vector3, clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (t: number) => t * t * (3 - 2 * t);

/** Chase camera that frames whatever the player is working on, plus the title-screen director. */
export class Rig {
  readonly cam = new THREE.PerspectiveCamera(52, 1, 0.06, 260);
  view: View = 'chase';
  focus = 3; dof = 0; shake = 0;
  private tight = 0; private yaw = 0; private over = 0; private grab = 0; private aim = 0;
  private up = false; private out = 0;                 // out: 0 camera under water, 1 above it
  private pos = new V(); private look = new V(); private fresh = true;
  private shot = -1; private shotT = 99; private anchor = new V(); private clock = 0;

  constructor() { this.cam.up.set(0, 0, 1); }
  cut() { this.fresh = true; this.shotT = 99; this.shot = -1; }
  next() { this.view = this.view === 'chase' ? 'nose' : this.view === 'nose' ? 'down' : 'chase'; this.fresh = true; }

  private keepIn(p: THREE.Vector3, top = -0.2) {
    const m = lerp(0.25, -2.4, Math.pow(this.out, 3));   // once clear of the water it may stand back over the deck
    p.x = clamp(p.x, POOL.x0 + m, POOL.x1 - m); p.y = clamp(p.y, POOL.y0 + m, POOL.y1 - m); p.z = clamp(p.z, -2.82, top);
    return p;
  }
  private fov(f: number, dt: number) { this.cam.fov += (f - this.cam.fov) * Math.min(1, dt * 4); this.cam.updateProjectionMatrix(); }

  /** Where the chase camera wants to be, without moving it. */
  chase(sub: Vehicle, g: Game, dt: number) {
    const k = (v: number, t: number, r = 2.4) => v + (t - v) * Math.min(1, dt * r);
    const o = g.layout.octagon, gp = sub.gripPoint();
    this.grab = k(this.grab, Math.hypot(gp.x - o.x, gp.y - o.y) < 1.5 && !g.taskDone('octagon') && sub.pos.z < -0.9 ? 1 : 0);
    this.over = k(this.over, g.drop && g.drop.over < 0.8 && !g.taskDone('bins') && this.grab < 0.3 ? 1 : 0);
    this.aim = k(this.aim, g.aim && !g.taskDone('torpedo') ? 1 : 0);
    if (sub.pos.z > -0.17) this.up = true; else if (sub.pos.z < -0.30) this.up = false;
    this.out = k(this.out, this.up ? 1 : 0, 3.2);
    this.yaw += wrap(sub.yaw - this.yaw) * Math.min(1, dt * 5.5);
    const mix = (a: number, b: number, c: number, d: number) => lerp(lerp(lerp(a, d, this.aim), b, this.over), c, this.grab);
    const back = lerp(mix(2.3, 1.55, 1.75, 1.95), 2.75, this.out), up = mix(0.66, 1.25, 0.82, 0.86), side = mix(0, 0, 0.36, 0.5), fwd = lerp(mix(1.6, 0.2, -0.2, 1.9), 1.5, this.out) * (1 - this.tight * 0.55), lz = mix(-0.08, -0.62, -0.52, 0.06);
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const pos = this.keepIn(new V(sub.pos.x - c * back - s * side, sub.pos.y - s * back + c * side, sub.pos.z + up));
    // Pinned against a wall, climb instead of ending up inside the hull.
    const d = Math.hypot(pos.x - sub.pos.x, pos.y - sub.pos.y);
    if (d < 1.6) pos.z = Math.min(-0.2, pos.z + (1.6 - d) * 0.8);
    this.tight = Math.max(0, 1.6 - d) * (1 - this.out);
    pos.z = lerp(pos.z, 0.86, this.out);
    return { pos, look: new V(sub.pos.x + c * fwd, sub.pos.y + s * fwd, sub.pos.z + lerp(lz, 0.12, this.out)) };
  }

  follow(dt: number, sub: Vehicle, g: Game) {
    const c = this.cam;
    this.clock += dt; this.dof = 0;
    if (this.view === 'chase') {
      const t = this.chase(sub, g, this.fresh ? 10 : dt);
      const k = this.fresh ? 1 : 1 - Math.exp(-dt * 6.5);
      this.pos.lerp(t.pos, k); this.look.lerp(t.look, this.fresh ? 1 : 1 - Math.exp(-dt * 9));
      c.position.copy(this.pos); c.up.set(0, 0, 1); c.lookAt(this.look);
      this.fov(52 + sub.speed * 5 + this.tight * 12 - this.aim * 7, this.fresh ? 1 : dt);
    } else {
      const nose = this.view === 'nose';
      sub.hull.updateWorldMatrix(true, false);
      c.position.copy(sub.hull.localToWorld(nose ? new V(0.50, 0, 0.03) : new V(0.05, 0.02, -0.26)));
      const f = sub.hull.localToWorld(nose ? new V(3, 0, -0.1) : new V(-0.05, 0.02, -3));
      if (nose) c.up.set(0, 0, 1); else c.up.set(Math.cos(sub.yaw), Math.sin(sub.yaw), 0);
      c.lookAt(f); this.fov(nose ? 62 : 66, 1);
    }
    this.fresh = false;
    if (this.shake > 0.001) {
      this.shake *= Math.exp(-dt * 7);
      c.rotateZ(Math.sin(this.clock * 61) * this.shake * 0.05); c.rotateX(Math.sin(this.clock * 47 + 1) * this.shake * 0.035);
    }
    this.focus = c.position.distanceTo(sub.pos);
  }

  /** The dive. t runs 0..1 over the whole sequence; `hit` is when the hull meets the water. */
  dive(t: number, hit: number, sub: Vehicle, g: Game, start: THREE.Vector3, dt: number) {
    const c = this.cam; this.dof = 0; this.out = 0; this.up = false;
    const a = new V(start.x + 3.1, start.y - 4.4, 0.85), b = new V(start.x + 2.5, start.y - 2.9, 0.34);
    const under = new V(start.x + 2.0, start.y - 1.9, -0.9);
    const end = this.chase(sub, g, dt);
    this.out = 0; this.up = false;
    const plunge = hit + 0.05;
    if (t < plunge) {
      c.position.lerpVectors(a, b, ease(t / plunge));
      this.look.set(start.x, start.y, lerp(1.0, Math.max(sub.group.position.z, -0.1), clamp(t / hit, 0, 1) ** 2));
    } else if (t < 0.64) {
      const k = ease((t - plunge) / (0.64 - plunge));
      c.position.lerpVectors(b, under, k); this.look.lerp(sub.group.position, 0.12);
    } else {
      const k = ease((t - 0.64) / 0.36), A = new V(start.x, start.y, sub.pos.z);
      // Swing round behind rather than cutting through the hull.
      const a0 = Math.atan2(under.y - A.y, under.x - A.x), a1 = Math.atan2(end.pos.y - A.y, end.pos.x - A.x), r0 = Math.hypot(under.x - A.x, under.y - A.y), r1 = Math.hypot(end.pos.x - A.x, end.pos.y - A.y);
      let d = wrap(a1 - a0); if (d > 0) d -= Math.PI * 2;
      const an = a0 + d * k, r = lerp(r0, r1, k) + Math.sin(k * Math.PI) * 0.3;
      c.position.set(A.x + Math.cos(an) * r, A.y + Math.sin(an) * r, lerp(under.z, end.pos.z, k)); this.keepIn(c.position);
      this.look.lerpVectors(sub.group.position, end.look, k);
    }
    c.up.set(0, 0, 1); c.lookAt(this.look); this.fov(t < plunge ? 40 : 52, t < plunge ? 1 : dt * 1.4);
    this.pos.copy(c.position);
  }

  /** Cycles hero shots of the vehicle for the title screen. */
  cinema(dt: number, sub: Vehicle, goal: THREE.Vector3) {
    const c = this.cam, N = 6; this.clock += dt; this.shotT += dt; this.out = 0;
    const surfaced = sub.pos.z > -0.25;
    // While it is on the surface, sit half in and half out of the water beside it.
    if (surfaced ? this.shot !== 0 : this.shot === 0 || this.shotT > [9, 9, 7.5, 8, 7.5, 8][Math.max(0, this.shot)]) {
      this.shot = surfaced ? 0 : Math.max(1, (this.shot + 1) % N); this.shotT = 0; this.anchor.copy(sub.pos); this.fresh = true;
    }
    const t = this.shotT, p = new V(), l = sub.pos.clone(), y = sub.yaw; let f = 40;
    const at = (a: number, r: number, z: number) => p.set(sub.pos.x + Math.cos(a) * r, sub.pos.y + Math.sin(a) * r, z);
    if (this.shot === 0) { at(y - 1.0 - t * 0.07, 2.5, 0.035 + 0.03 * Math.sin(t * 0.8)); l.z = 0.10; f = 44; }
    else if (this.shot === 1) { at(y + 0.9 + t * 0.10, 2.7, sub.pos.z + 0.28); }
    else if (this.shot === 2) { at(y + 2.5 - t * 0.12, 2.7, sub.pos.z + 0.7); f = 46; }
    else if (this.shot === 3) { p.set(this.anchor.x + Math.cos(y) * 1.2 + 1.2, this.anchor.y - 1.9, -2.7); l.z += 0.2; f = 56; }          // low on the tiles, looking up
    else if (this.shot === 4) { at(y - 0.55 - t * 0.05, 2.4, sub.pos.z - 0.12); }
    else { p.copy(goal).add(new V(-0.4, 2.0, 0.5)); l.lerp(goal, 0.35); f = 48; }
    const top = this.shot === 0 ? 0.2 : -0.2;
    this.keepIn(p, top); if (p.distanceTo(sub.pos) < 1.3) p.addScaledVector(p.clone().sub(sub.pos).normalize(), 1.3 - p.distanceTo(sub.pos));
    this.keepIn(p, top);
    const k = this.fresh ? 1 : 1 - Math.exp(-dt * 3.2); this.fresh = false;
    this.pos.lerp(p, k); this.look.lerp(l, k);
    c.position.copy(this.pos); c.up.set(0, 0, 1); c.lookAt(this.look); c.fov = f; c.updateProjectionMatrix();
    this.focus = c.position.distanceTo(sub.pos); this.dof = this.shot === 0 ? 0.12 : 0.36;
  }
}
