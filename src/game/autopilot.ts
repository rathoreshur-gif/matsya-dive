import * as THREE from 'three';
import type { Game } from './game';
import { BINS, BOARD, OCTAGON, toLocal, toWorld } from './config';
import { Command, GRIP, TUBE } from './vehicle';

interface Step { x: number; y: number; z: number; yaw?: number; tol?: number; speed?: number; act?: 'marker' | 'torpedo' | 'grip'; wait?: number; fly?: boolean }
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const lim = (v: number, m: number) => Math.max(-m, Math.min(m, v));

/**
 * Matsya on its own: runs the whole course through the same controls a player
 * has. Drives the title screen, and doubles as the end-to-end test of every task.
 */
export class Autopilot {
  steps: Step[] = [];
  i = 0;
  private held = 0; private stuck = 0;
  constructor(private game: Game) {}

  plan() {
    const L = this.game.layout, s: Step[] = [], v = L.vehicle;
    const gateYaw = L.gate.yaw - Math.PI;
    const g = (d: number) => { const p = toWorld({ ...L.gate, yaw: gateYaw }, d, -1.05, 0); return { x: p[0], y: p[1] }; };
    s.push({ x: v.x, y: v.y, z: -1.45, yaw: v.yaw, tol: 0.3 });
    s.push({ ...g(-1.5), z: L.gate.z - 0.5, yaw: gateYaw, tol: 0.2 }, { ...g(1.2), z: L.gate.z - 0.5, yaw: gateYaw, tol: 0.35, fly: true });
    const q = (x: number, y: number) => { const p = toWorld(L.slalom, x, y, 0); return { x: p[0], y: p[1] }; };
    s.push({ ...q(-2.4, 0.72), z: -0.58, yaw: L.slalom.yaw, tol: 0.2 });
    for (const x of [-0.9, 0, 0.9, 2.1]) s.push({ ...q(x, 0.75), z: -0.56, yaw: L.slalom.yaw, tol: 0.16, speed: 0.75, fly: true });
    for (const i of [2, 0, 1, 3]) {
      const b = BINS.boxes[i], p = toWorld(L.bins, (b.x[0] + b.x[1]) / 2, (b.y[0] + b.y[1]) / 2, 0), z = L.bins.z + BINS.dz + b.z[1] + 0.62;
      s.push({ x: p[0], y: p[1], z, yaw: L.bins.yaw, tol: 0.07, act: 'marker', wait: 1.7 });
    }
    BOARD.holes.forEach((h, i) => {
      const p = toWorld(L.torpedo, -2.0 - TUBE.x, (h.y[0] + h.y[1]) / 2, 0), z = Math.max(-2.80, L.torpedo.z + BOARD.dz + (h.z[0] + h.z[1]) / 2);
      if (!i) s.push({ x: p[0] - 0.6, y: p[1], z: -1.6, yaw: L.torpedo.yaw, tol: 0.4, fly: true });
      s.push({ x: p[0], y: p[1], z, yaw: L.torpedo.yaw, tol: 0.035, act: 'torpedo', wait: 1.5 });
    });
    const over = (lx: number, ly: number, z: number, yaw: number) => {       // put the gripper, not the hull, over a table point
      const p = toWorld(L.octagon, lx, ly, 0), c = Math.cos(yaw), k = Math.sin(yaw);
      return { x: p[0] - (c * GRIP.x - k * GRIP.y), y: p[1] - (k * GRIP.x + c * GRIP.y), z, yaw };
    };
    const yaw = L.octagon.yaw + Math.PI;                                       // tail towards the far wall keeps the hull clear of it
    OCTAGON.pickups.forEach((p) => {
      const pad = OCTAGON.pads[p.y > 0 ? 0 : 1];
      s.push({ ...over(p.x, p.y, -1.95, yaw), tol: 0.07 }, { ...over(p.x, p.y, -2.45, yaw), tol: 0.06, act: 'grip', wait: 0.7 });
      s.push({ ...over(p.x, p.y, -2.0, yaw), tol: 0.2, fly: true }, { ...over(p.x > 0 ? 0.11 : -0.11, (pad.y[0] + pad.y[1]) / 2, -2.1, yaw), tol: 0.06, act: 'grip', wait: 1.7 });
    });
    this.steps = s; this.i = 0; this.held = 0; this.stuck = 0;
  }

  get finished() { return this.i >= this.steps.length; }

  update(dt: number): Command {
    const s = this.steps[this.i], sub = this.game.world.sub;
    if (!s) return { surge: 0, sway: 0, heave: 0, yaw: 0 };
    const dx = s.x - sub.pos.x, dy = s.y - sub.pos.y, dz = s.z - sub.pos.z, d = Math.hypot(dx, dy);
    // Cruise nose-first over long legs, then square up for the task.
    const want = d > 2.2 ? Math.atan2(dy, dx) : s.yaw ?? sub.yaw, ey = wrap(want - sub.yaw);
    const sp = (s.speed ?? 1.05) * (Math.abs(ey) > 0.7 ? 0.35 : 1), k = s.fly ? Math.min(sp, Math.max(0.35, d * 2.2)) : Math.min(sp, d * 1.5);
    const c = Math.cos(sub.yaw), n = Math.sin(sub.yaw), ux = d > 1e-4 ? dx / d : 0, uy = d > 1e-4 ? dy / d : 0;
    const ok = d < (s.tol ?? 0.1) && Math.abs(dz) < Math.max(0.035, (s.tol ?? 0.1) * 0.8) && Math.abs(ey) < (s.fly ? 0.6 : 0.05);
    this.stuck += dt;
    if (ok || this.held > 0 || this.stuck > 22) {
      if (this.held === 0 && s.act) { if (sub.speed < 0.07 || this.stuck > 22) { this.game.act(s.act); this.held += dt; } } else this.held += dt;
      if (!s.act || this.held > (s.wait ?? 0)) { this.i++; this.held = 0; this.stuck = 0; }
    }
    return { surge: (c * ux + n * uy) * k, sway: (-n * ux + c * uy) * k, heave: lim(dz * 1.6, 0.55), yaw: lim(ey * 1.9, 0.95) };
  }

  /** Where the run is, for choosing camera shots. */
  local() { const p = this.game.world.sub.pos; return toLocal(this.game.layout.torpedo, p.x, p.y, p.z); }
  get goal() { const s = this.steps[Math.min(this.i, this.steps.length - 1)]; return new THREE.Vector3(s?.x ?? 0, s?.y ?? 0, s?.z ?? -1.5); }
}
