import * as THREE from 'three';
import type { World } from '../world/world';
import type { Pickup } from '../world/course';
import { BINS, BOARD, Difficulty, GATE, GEARS, Layout, LEVELS, makeLayout, OCTAGON, SLALOM, TIME_BONUS_PER_MIN, toLocal, toWorld } from './config';
import { Command, CRADLE, MAX, TUBE } from './vehicle';

export type Task = 'gate' | 'slalom' | 'bins' | 'torpedo' | 'octagon';
export const TASKS: { id: Task; name: string; parts: string[]; each: number }[] = [
  { id: 'gate', name: 'Gate', parts: ['gate'], each: GATE.points },
  { id: 'slalom', name: 'Slalom', parts: ['slalom_0', 'slalom_1', 'slalom_2'], each: SLALOM.points },
  { id: 'bins', name: 'Bins', parts: BINS.boxes.map((b) => `bins_${b.name}`), each: BINS.points },
  { id: 'torpedo', name: 'Torpedoes', parts: BOARD.holes.map((h) => `torpedo_${h.name}`), each: BOARD.points },
  { id: 'octagon', name: 'Octagon', parts: OCTAGON.pickups.map((p) => `octagon_${p.name}`), each: OCTAGON.points },
];
export const COURSE_TOTAL = TASKS.reduce((t, k) => t + k.parts.length * k.each, 0);

export type GameEvent =
  | { type: 'score'; task: Task; part: string; points: number; at: THREE.Vector3; left: number }
  | { type: 'penalty'; task: Task; points: number; at: THREE.Vector3 }
  | { type: 'bump'; speed: number; at: THREE.Vector3; tag: string }
  | { type: 'fire' | 'drop' | 'grab' | 'release' | 'miss' | 'clang' | 'land' | 'reload' | 'grabMiss'; at: THREE.Vector3 }
  | { type: 'alldone' } | { type: 'end'; reason: 'time' | 'player' | 'done' };

interface Shot { mesh: THREE.Mesh; pos: THREE.Vector3; vel: THREE.Vector3; age: number; prevX: number; aim: THREE.Vector3 | null; hit: boolean; spent: boolean }
interface Payload { ready: boolean; cool: number }

const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
/** Collider tag -> the task whose prop was hit. Walls are free. */
const PROP: Record<string, Task> = { gate: 'gate', pole: 'slalom', bins: 'bins', board: 'torpedo', octagon: 'octagon' };
const TORP_V = 6.5, TORP_TAU = 0.62;

/**
 * Rules and payloads. The scoring windows are the ones the ROS flaggers use
 * (crossing.py, bin_flagger.py, torpedo_flagger.py, octagon_flagger.py); every
 * target pays once. `rules.assist` only helps the payload find the target a player
 * was clearly going for - it never scores anything by itself.
 */
export class Game {
  layout: Layout;
  running = false; rules: Difficulty = LEVELS.normal;
  /** True while the robot is choosing its own depth. */
  autopose = false;
  elapsed = 0; limit = 300;
  score = 0; penalties = 0; bonus = 0;
  done = new Set<string>();
  gear = 1;
  marker: Payload = { ready: true, cool: 0 };
  torpedo: Payload = { ready: true, cool: 0 };
  held: Pickup | null = null;
  target: Pickup | null = null;          // what the gripper would take right now
  aim: { on: boolean; hole: number; point: THREE.Vector3; dist: number } | null = null;
  drop: { bin: number; point: THREE.Vector3; over: number } | null = null;
  listeners: ((e: GameEvent) => void)[] = [];
  private shots: Shot[] = [];
  private markers: Shot[] = [];
  private cross = new Map<string, { prev: number[] | null; armed: boolean }>();
  touches: Partial<Record<Task, number>> = {};
  private touched: Partial<Record<Task, number>> = {}; private handZ = 0; private handYaw = 0; private lastBump = -9;
  private gripOpenAt = 0; private wish = 0; private clock = 0;

  constructor(readonly world: World) {}

  emit(e: GameEvent) { for (const l of this.listeners) l(e); }

  reset(seed: number) {
    this.layout = makeLayout(seed);
    this.world.course.setLayout(this.layout);
    for (const s of [...this.shots, ...this.markers]) this.world.scene.remove(s.mesh);
    this.shots = []; this.markers = []; this.cross.clear(); this.done.clear();
    this.elapsed = this.score = this.penalties = this.bonus = 0;
    this.marker = { ready: true, cool: 0 }; this.torpedo = { ready: true, cool: 0 };
    this.wish = 0; this.held = this.target = null; this.aim = this.drop = null; this.gear = 1;
    this.touches = {}; this.touched = {}; this.handZ = this.handYaw = 0; this.autopose = false;
    this.world.sub.current.set(0, 0);
    const v = this.layout.vehicle, sub = this.world.sub;
    sub.place(v.x, v.y, v.z, v.yaw); sub.gripTarget = sub.grip = 0; sub.powered = false;
    this.running = false;
  }
  start() { this.running = true; this.world.sub.powered = true; this.world.sub.anchor(); }

  taskDone(t: Task) { return TASKS.find((k) => k.id === t).parts.every((p) => this.done.has(p)); }
  count(t: Task) { return TASKS.find((k) => k.id === t).parts.filter((p) => this.done.has(p)).length; }
  get allDone() { return TASKS.every((t) => this.taskDone(t.id)); }
  /** Time bonus is only paid once the gate and the whole slalom have been run. */
  get bonusEligible() { return this.taskDone('gate') && this.taskDone('slalom'); }
  get remaining() { return Math.max(0, this.limit - this.elapsed); }
  nextTask(): Task | null { return TASKS.find((t) => !this.taskDone(t.id))?.id ?? null; }

  finish(reason: 'time' | 'player' | 'done') {
    if (!this.running) return;
    this.running = false; this.world.sub.powered = false;
    this.bonus = this.bonusEligible && reason !== 'time' ? Math.round((this.remaining / 60) * TIME_BONUS_PER_MIN) : 0;
    this.score += this.bonus;
    this.emit({ type: 'end', reason });
  }

  private award(task: Task, part: string, at: THREE.Vector3) {
    if (this.done.has(part)) return;
    this.done.add(part);
    const k = TASKS.find((t) => t.id === task);
    this.score += k.each;
    if (task !== 'octagon') this.world.course.setDone(part);
    this.emit({ type: 'score', task, part, points: k.each, at: at.clone(), left: k.parts.length - this.count(task) });
    if (this.allDone) this.emit({ type: 'alldone' });
  }

  /** Stick positions to a velocity request, using the demo controller's gears. */
  command(i: { surge: number; sway: number; heave: number; yaw: number; boost: number; precise: number }): Command {
    const g = GEARS[this.gear].mul * (1 + i.boost * 0.7) * (1 - i.precise * 0.72);
    const len = Math.max(1, Math.hypot(i.surge, i.sway)), v = Math.min(MAX.linear, 1.35 * g);
    const cmd = {
      surge: (i.surge / len) * v, sway: (i.sway / len) * v * 0.86,
      heave: i.heave * Math.min(MAX.depth, 0.78 * g), yaw: i.yaw * Math.min(MAX.yaw, 0.55 + 0.75 * g) * (1 - i.precise * 0.45),
    };
    if (i.heave) this.handZ = this.clock + 1.2;
    if (i.yaw) this.handYaw = this.clock + 0.6;
    this.autopose = false;
    if (this.rules.autopose && this.running) this.pose(cmd);
    return cmd;
  }

  /** Easy: fill in depth and heading near a task, unless the player has just been steering them. */
  private pose(cmd: Command) {
    const { sub, course } = this.world, p = sub.pos, L = this.layout;
    if (sub.afloat > 0.12) return;                                 // up there on purpose
    let z: number | null = null;
    const gate = toLocal(L.gate, p.x, p.y, 0), sl = toLocal(L.slalom, p.x, p.y, 0), bd = toLocal(L.torpedo, p.x, p.y, 0);
    const g = sub.gripPoint(tmp), table = Math.hypot(g.x - L.octagon.x, g.y - L.octagon.y);
    if (this.held) z = -2.05;
    else if (!this.taskDone('gate') && Math.abs(gate[0]) < 3.5 && Math.abs(gate[1]) < 3.5) z = L.gate.z - 0.66;
    else if (!this.taskDone('slalom') && Math.abs(sl[0]) < 3.4 && Math.abs(sl[1]) < 3) z = -0.58;
    else if (!this.taskDone('bins') && this.drop && this.drop.over < 1.5) z = -1.45;
    else if (!this.taskDone('torpedo') && bd[0] < -0.4 && bd[0] > -4.4 && Math.abs(bd[1]) < 2.2) {
      const t = toLocal(L.torpedo, ...sub.point(TUBE, tmp2).toArray()), a = sub.yaw - L.torpedo.yaw, y = t[1] - Math.tan(Math.max(-1, Math.min(1, a))) * t[0];
      let best = 9;
      for (const h of BOARD.holes) {
        const d = Math.abs((h.y[0] + h.y[1]) / 2 - y);
        if (!this.done.has(`torpedo_${h.name}`) && d < best - 0.02) { best = d; z = Math.max(-2.80, L.torpedo.z + BOARD.dz + (h.z[0] + h.z[1]) / 2); }
      }
      const e = Math.atan2(Math.sin(-a), Math.cos(-a));
      if (this.clock > this.handYaw && Math.abs(e) < 0.7 && Math.abs(e) > 0.015) cmd.yaw = THREE.MathUtils.clamp(e * 1.6, -0.5, 0.5);
    } else if (!this.taskDone('octagon') && table < 2) {
      const prize = course.pickups.some((q) => q.state === 'rest' && Math.hypot(q.pos.x - g.x, q.pos.y - g.y) < 0.34);
      z = prize ? -2.45 : -2.05;
    }
    if (z === null || this.clock < this.handZ) return;
    this.autopose = true;
    const e = z - p.z;
    if (Math.abs(e) > 0.02) cmd.heave = THREE.MathUtils.clamp(e * 1.6, -0.5, 0.5);
  }

  step(dt: number, cmd: Command) {
    const { sub, course } = this.world;
    this.clock += dt;
    const turn = this.layout.seed * 2.4 + this.clock * 0.045, flow = this.running ? this.rules.current : 0;
    sub.current.set(Math.cos(turn) * flow, Math.sin(turn) * flow);
    sub.step(dt, cmd, course, this.running ? this.rules.swirl : 0.4);
    if (this.running) {
      this.elapsed += dt;
      this.crossings();
      if (this.elapsed >= this.limit) { this.finish('time'); return; }
    }
    for (const h of sub.hits) {
      const task = PROP[h.tag];
      if (task && this.running) {
        // Contact chatters while the hull rests on a prop; a strike only counts after three clear seconds.
        // The gate counts any touch, as the flagger does. Settling gently against anything else is free.
        const clear = this.clock - (this.touched[task] ?? -99) > GATE.cooldown;
        if (clear && (task === 'gate' || h.speed > 0.12)) {
          const points = this.rules.touch;
          this.score += points; this.penalties += points; this.touches[task] = (this.touches[task] ?? 0) + 1;
          this.emit({ type: 'penalty', task, points, at: h.at });
        }
        if (!clear || task === 'gate' || h.speed > 0.12) this.touched[task] = this.clock;
      }
      if (this.clock - this.lastBump > 0.25) { this.lastBump = this.clock; this.emit({ type: 'bump', speed: h.speed, at: h.at, tag: h.tag }); }
    }
    sub.hits.length = 0;
    this.payloads(dt);
    this.pickups(dt);
    this.predict();
  }

  // -- gate and slalom: crossing.py ----------------------------------------

  private crossed(key: string, l: number[], oy: number[], oz: number[]): boolean {
    let c = this.cross.get(key);
    if (!c) this.cross.set(key, (c = { prev: null, armed: true }));
    const p = c.prev; c.prev = l;
    if (!p) return false;
    if (!c.armed) { if (Math.abs(l[0]) > 0.3) c.armed = true; return false; }
    if (Math.sign(p[0]) === Math.sign(l[0]) || Math.abs(l[0] - p[0]) < 1e-9) return false;
    c.armed = false;
    const f = -p[0] / (l[0] - p[0]), y = p[1] + (l[1] - p[1]) * f, z = p[2] + (l[2] - p[2]) * f;
    return y >= oy[0] && y <= oy[1] && z >= oz[0] && z <= oz[1];
  }

  private crossings() {
    const p = this.world.sub.pos, L = this.layout;
    if (this.crossed('gate', toLocal(L.gate, p.x, p.y, p.z), GATE.openingY, GATE.openingZ)) this.award('gate', 'gate', p);
    for (const pole of L.poles) {
      if (!pole.red) continue;
      const l = toLocal({ x: pole.x, y: pole.y, z: pole.z, yaw: L.slalom.yaw }, p.x, p.y, p.z);
      if (this.crossed(`slalom_${pole.row}`, l, SLALOM.openingY, SLALOM.openingZ)) this.award('slalom', `slalom_${pole.row}`, p);
    }
  }

  // -- actions --------------------------------------------------------------

  /** One button that does what the moment calls for. */
  smart(): 'marker' | 'torpedo' | 'grip' {
    if (this.held) return 'grip';
    const g = this.world.sub.gripPoint(tmp), o = this.layout.octagon;
    if (Math.hypot(g.x - o.x, g.y - o.y) < 1.35) return 'grip';
    if (this.drop && this.drop.over < 0.75) return 'marker';
    return 'torpedo';
  }
  act(a: 'marker' | 'torpedo' | 'grip') {
    if (!this.running) return;
    if (a === 'marker') this.dropMarker(); else if (a === 'torpedo') this.fire(); else this.grip();
  }

  private spawn(src: THREE.Mesh, offset: THREE.Vector3): Shot {
    const mesh = new THREE.Mesh(src.geometry, src.material), sub = this.world.sub;
    mesh.castShadow = true; src.visible = false;
    const pos = sub.point(offset, new THREE.Vector3());
    mesh.position.copy(pos); mesh.rotation.z = sub.yaw;
    this.world.scene.add(mesh);
    return { mesh, pos, vel: new THREE.Vector3(), age: 0, prevX: NaN, aim: null, hit: false, spent: false };
  }

  private fire() {
    if (!this.torpedo.ready) return;
    const sub = this.world.sub, s = this.spawn(sub.torpedo, TUBE);
    s.vel.set(Math.cos(sub.yaw), Math.sin(sub.yaw), 0).multiplyScalar(TORP_V + Math.max(0, sub.vel.x) * 0.5);
    if (this.rules.assist && this.aim?.on) {
      const h = BOARD.holes[this.aim.hole];
      s.aim = new THREE.Vector3(...toWorld(this.layout.torpedo, 0, (h.y[0] + h.y[1]) / 2, BOARD.dz + (h.z[0] + h.z[1]) / 2));
    }
    this.shots.push(s); this.torpedo = { ready: false, cool: 1.35 };
    sub.vel.x -= 0.12;
    this.emit({ type: 'fire', at: s.pos.clone() });
  }

  private dropMarker() {
    if (!this.marker.ready) return;
    const sub = this.world.sub, s = this.spawn(sub.marker, CRADLE);
    s.vel.set(Math.cos(sub.yaw) * sub.vel.x - Math.sin(sub.yaw) * sub.vel.y, Math.sin(sub.yaw) * sub.vel.x + Math.cos(sub.yaw) * sub.vel.y, -0.25).multiplyScalar(0.7);
    if (this.rules.assist && this.drop && this.drop.bin >= 0) s.aim = new THREE.Vector3(...this.world.course.binCentre(this.drop.bin));
    this.markers.push(s); this.marker = { ready: false, cool: 1.5 };
    this.emit({ type: 'drop', at: s.pos.clone() });
  }

  private grip() {
    const sub = this.world.sub;
    if (this.held) {
      const h = this.held;
      h.state = 'fall'; h.settle = 0;
      h.vel.set(Math.cos(sub.yaw) * sub.vel.x - Math.sin(sub.yaw) * sub.vel.y, Math.sin(sub.yaw) * sub.vel.x + Math.cos(sub.yaw) * sub.vel.y, sub.vel.z).multiplyScalar(0.35);
      this.held = null; sub.gripTarget = 0;
      this.emit({ type: 'release', at: h.pos.clone() });
      return;
    }
    sub.gripTarget = 1;
    if (this.target) this.take(this.target);
    else {
      // Pressed a moment early: keep the claw ready and take the first thing that comes into reach.
      this.wish = this.clock + this.rules.wish; this.gripOpenAt = this.wish;
      this.emit({ type: 'grabMiss', at: sub.gripPoint(new THREE.Vector3()) });
    }
  }

  private take(p: Pickup) {
    this.held = p; p.state = 'pull'; p.settle = 0; this.target = null; this.gripOpenAt = this.wish = 0; this.world.sub.gripTarget = 1;
    this.emit({ type: 'grab', at: p.pos.clone() });
  }

  // -- payload motion ---------------------------------------------------------

  private payloads(dt: number) {
    const { sub, course } = this.world, L = this.layout;
    for (const [p, mesh] of [[this.marker, sub.marker], [this.torpedo, sub.torpedo]] as const) {
      if (!p.ready && (p.cool -= dt) <= 0) { p.ready = true; mesh.visible = true; this.emit({ type: 'reload', at: mesh.getWorldPosition(new THREE.Vector3()) }); }
    }
    for (const s of this.shots) {
      s.age += dt;
      if (!s.spent) {
        s.vel.multiplyScalar(Math.exp(-dt / TORP_TAU));
        if (s.aim && !s.hit) {                                    // a fin correction towards the hole it was aimed at
          const to = tmp.copy(s.aim).sub(s.pos), d = to.length();
          if (d > 0.04 && to.dot(s.vel) > 0) { const v = s.vel.length(); s.vel.lerp(to.multiplyScalar(v / d), Math.min(1, dt * 16 / Math.max(0.35, d))).setLength(v); }
        }
        s.pos.addScaledVector(s.vel, dt);
        const l = toLocal(L.torpedo, s.pos.x, s.pos.y, s.pos.z - BOARD.dz);
        if (!s.hit && !Number.isNaN(s.prevX) && Math.sign(l[0]) !== Math.sign(s.prevX)) {
          const i = BOARD.holes.findIndex((h) => l[1] >= h.y[0] + BOARD.inset && l[1] <= h.y[1] - BOARD.inset && l[2] >= h.z[0] + BOARD.inset && l[2] <= h.z[1] - BOARD.inset);
          if (i >= 0) {
            s.hit = true; s.aim = null;
            const id = `torpedo_${BOARD.holes[i].name}`;
            if (this.running && !this.done.has(id)) this.award('torpedo', id, s.pos); else this.emit({ type: 'miss', at: s.pos.clone() });
          } else if (Math.abs(l[1]) < 0.35 && l[2] > -0.55 && l[2] < 0.14) {
            s.spent = true; s.aim = null; s.vel.multiplyScalar(-0.14);
            this.emit({ type: 'clang', at: s.pos.clone() });
          }
        }
        s.prevX = l[0];
        if (s.pos.x < -0.7 || s.pos.x > 23.7 || Math.abs(s.pos.y) > 12.2) { s.spent = true; s.vel.multiplyScalar(-0.1); this.emit({ type: 'clang', at: s.pos.clone() }); }
        if (s.age > 2.6) s.spent = true;
      } else {                                                    // out of puff: tip over and sink
        s.vel.multiplyScalar(Math.exp(-dt * 2)); s.vel.z -= dt * 0.35;
        s.pos.addScaledVector(s.vel, dt);
        const g = course.ground(s.pos.x, s.pos.y, s.pos.z + 0.1) + 0.036;
        if (s.pos.z < g) { s.pos.z = g; s.vel.set(0, 0, 0); }
      }
      s.mesh.position.copy(s.pos);
      if (!s.spent && s.vel.lengthSq() > 0.2) {
        s.mesh.rotation.order = 'ZYX';
        s.mesh.rotation.set(s.age * 7, -Math.asin(s.vel.z / s.vel.length()), Math.atan2(s.vel.y, s.vel.x));
      }
    }
    for (const m of this.markers) {
      m.age += dt;
      if (m.spent) continue;
      m.vel.z += (-0.82 - m.vel.z) * Math.min(1, dt * 3.2);
      m.vel.x *= Math.exp(-dt * 2.2); m.vel.y *= Math.exp(-dt * 2.2);
      if (m.aim) {
        const k = Math.max(0.12, m.pos.z - m.aim.z) / 0.82;
        m.vel.x += ((m.aim.x - m.pos.x) / k - m.vel.x) * Math.min(1, dt * 6); m.vel.y += ((m.aim.y - m.pos.y) / k - m.vel.y) * Math.min(1, dt * 6);
      }
      m.pos.addScaledVector(m.vel, dt);
      const l = toLocal(L.bins, m.pos.x, m.pos.y, m.pos.z - BINS.dz), r = 0.012;
      let floor = course.ground(m.pos.x, m.pos.y, m.pos.z - 0.02, 'bins'), inside = -1;
      BINS.boxes.forEach((b, i) => {
        if (l[0] < b.x[0] - r || l[0] > b.x[1] + r || l[1] < b.y[0] - r || l[1] > b.y[1] + r || l[2] > b.z[1] + 0.02) return;
        const w = 0.02;                                            // wall thickness: in the cavity, or on the rim?
        if (l[0] > b.x[0] + w && l[0] < b.x[1] - w && l[1] > b.y[0] + w && l[1] < b.y[1] - w) { inside = i; floor = L.bins.z + BINS.dz + b.z[0] + 0.02; } else if (l[2] > b.z[1] - 0.05) {
          const o = toWorld({ ...L.bins, x: 0, y: 0, z: 0 }, l[0] - (b.x[0] + b.x[1]) / 2, l[1] - (b.y[0] + b.y[1]) / 2, 0);
          m.vel.x += o[0] * 3; m.vel.y += o[1] * 3; m.vel.z = 0.12; floor = -3;
          this.emit({ type: 'clang', at: m.pos.clone() });
        }
      });
      if (m.pos.z - 0.03 <= floor) {
        m.pos.z = floor + 0.03; m.spent = true; m.vel.set(0, 0, 0);
        const id = inside >= 0 ? `bins_${BINS.boxes[inside].name}` : '';
        if (id && this.running && !this.done.has(id)) this.award('bins', id, m.pos); else this.emit({ type: 'land', at: m.pos.clone() });
      }
      m.mesh.position.copy(m.pos); m.mesh.rotation.x += dt * 2.2; m.mesh.rotation.y += dt * 1.4;
    }
    // Keep the pool tidy: old payloads vanish after a while.
    const expire = (list: Shot[], n: number) => { while (list.length > n) this.world.scene.remove(list.shift().mesh); };
    expire(this.shots, 6); expire(this.markers, 8);
  }

  private pickups(dt: number) {
    const { sub, course } = this.world, O = this.layout.octagon;
    if (this.gripOpenAt && this.clock > this.gripOpenAt) { sub.gripTarget = 0; this.gripOpenAt = 0; }
    const g = sub.gripPoint(tmp);
    for (const p of course.pickups) {
      if (p.state === 'pull' || p.state === 'held') {
        const k = p.state === 'held' ? 1 : Math.min(1, dt * 20);
        p.pos.lerp(tmp2.set(g.x, g.y, g.z - p.h * 0.5 - 0.005), k);
        p.yaw += Math.atan2(Math.sin(sub.yaw - p.yaw), Math.cos(sub.yaw - p.yaw)) * Math.min(1, dt * 8);
        if (p.state === 'pull' && (p.settle += dt) > 0.22) p.state = 'held';
        continue;
      }
      if (p.state === 'fall') {
        p.vel.z += (-0.42 - p.vel.z) * Math.min(1, dt * 4);
        p.vel.x *= Math.exp(-dt * 2.4); p.vel.y *= Math.exp(-dt * 2.4);
        const l = toLocal(O, p.pos.x, p.pos.y, p.pos.z - OCTAGON.dz);
        if (this.rules.assist) for (const pad of OCTAGON.pads) {         // near miss: nudge it over the tray
          const cx = THREE.MathUtils.clamp(l[0], pad.x[0] + 0.09, pad.x[1] - 0.09), cy = THREE.MathUtils.clamp(l[1], pad.y[0] + 0.09, pad.y[1] - 0.09);
          const d = Math.hypot(cx - l[0], cy - l[1]);
          if (d > 0.005 && d < 0.2) { const o = toWorld({ ...O, x: 0, y: 0, z: 0 }, cx - l[0], cy - l[1], 0); p.vel.x += o[0] * dt * 22; p.vel.y += o[1] * dt * 22; }
        }
        p.pos.addScaledVector(p.vel, dt);
        const f = course.ground(p.pos.x, p.pos.y, p.pos.z) + p.h / 2;
        if (p.pos.z <= f) { p.pos.z = f; p.vel.set(0, 0, 0); p.state = 'rest'; p.settle = 0; this.emit({ type: 'land', at: p.pos.clone() }); }
      }
      if (p.state === 'rest' && this.running) {                    // delivered = at rest inside a pad for half a second
        const l = toLocal(O, p.pos.x, p.pos.y, p.pos.z), n = OCTAGON.inset;
        const pad = OCTAGON.pads.find((q) => l[0] >= q.x[0] + n && l[0] <= q.x[1] - n && l[1] >= q.y[0] + n && l[1] <= q.y[1] - n);
        if (pad && (p.settle += dt) >= OCTAGON.settleTime) {
          p.state = 'done'; p.pad = pad.name;
          course.setDone(`octagon_${pad.name}`);
          this.award('octagon', `octagon_${p.name}`, p.pos);
        }
      }
    }
    this.target = null;
    if (!this.held) {
      let best = this.rules.reach[0]; const reach = this.rules.reach[1];
      for (const p of course.pickups) {
        if (p.state !== 'rest' && !(p.state === 'fall' && p.vel.z < -0.3)) continue;
        const d = Math.hypot(p.pos.x - g.x, p.pos.y - g.y);
        if (d < best && Math.abs(g.z - p.pos.z) < reach) { best = d; this.target = p; }
      }
      if (this.wish > this.clock && this.target) this.take(this.target);
    }
  }

  // -- what would happen if you pressed the button now --------------------------

  private predict() {
    const sub = this.world.sub, L = this.layout;
    const t = sub.point(TUBE, new THREE.Vector3()), l = toLocal(L.torpedo, t.x, t.y, t.z - BOARD.dz);
    const a = sub.yaw - L.torpedo.yaw, dx = Math.cos(a), dy = Math.sin(a);
    this.aim = null;
    if (l[0] < -0.1 && dx > 0.3) {
      const d = -l[0] / dx, y = l[1] + dy * d, z = l[2];
      if (d < 3.7 && Math.abs(y) < 1.1) {
        let hole = -1, best = this.rules.hole;
        BOARD.holes.forEach((h, i) => {
          if (this.done.has(`torpedo_${h.name}`)) return;
          const ey = (h.y[0] + h.y[1]) / 2 - y, ez = (h.z[0] + h.z[1]) / 2 - z;
          if (this.rules.assist) { const c = Math.hypot(ey, ez * (ez < 0 ? 0.5 : 0.9)); if (c < best) { best = c; hole = i; } } else if (y > h.y[0] && y < h.y[1] && z > h.z[0] && z < h.z[1]) hole = i;
        });
        this.aim = { on: hole >= 0, hole, dist: d, point: new THREE.Vector3(...toWorld(L.torpedo, -0.03, y, BOARD.dz + z)) };
      }
    }
    const m = sub.point(CRADLE, new THREE.Vector3()), b = toLocal(L.bins, m.x, m.y, 0);
    let bin = -1, over = 9;
    BINS.boxes.forEach((q, i) => {
      const ex = Math.max(q.x[0] - b[0], 0, b[0] - q.x[1]), ey = Math.max(q.y[0] - b[1], 0, b[1] - q.y[1]), d = Math.hypot(ex, ey);
      over = Math.min(over, d);
      const pad = this.rules.bin, rim = L.bins.z + BINS.dz + q.z[1];
      if (m.z > rim && b[0] > q.x[0] - pad && b[0] < q.x[1] + pad && b[1] > q.y[0] - pad && b[1] < q.y[1] + pad && !this.done.has(`bins_${q.name}`)) bin = i;
    });
    this.drop = over < 1.6 ? { bin, over, point: new THREE.Vector3(m.x, m.y, this.world.course.ground(m.x, m.y, m.z)) } : null;
  }

  /** Torpedoes still running, for their bubble trails. */
  trails(f: (at: THREE.Vector3) => void) { for (const s of this.shots) if (!s.spent && s.vel.lengthSq() > 0.4) f(s.pos); }
}
