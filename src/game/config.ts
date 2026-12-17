/**
 * The course, ported from simulator/auv_worlds/config/competition_config.yaml.
 * Same poses, same randomisation ranges, same scoring windows, same points.
 * Metres and degrees, Z up, water surface at z = 0. If the YAML changes,
 * change this to match.
 */
export type V3 = [number, number, number];

export interface TaskFrame { origin: V3; dt: V3; yaw: number }

export const FRAMES: Record<'gate' | 'slalom' | 'bins' | 'torpedo' | 'octagon', TaskFrame> = {
  gate:    { origin: [3.0, 0.0, -0.8],    dt: [0.824, 8.522, 0.347], yaw: 5 },
  slalom:  { origin: [10.4, -4.5, -1.0],  dt: [1.503, 2.267, 0.080], yaw: 10 },
  bins:    { origin: [17.0, -5.0, -3.0],  dt: [1.503, 1.395, 0],     yaw: 10 },
  torpedo: { origin: [16.0, 5.0, -3.0],   dt: [1.249, 2.267, 0],     yaw: 5 },
  octagon: { origin: [22.0, 2.0, -3.0],   dt: [0.938, 1.395, 0],     yaw: 15 },
};

export const VEHICLE_START = { origin: [0, 0, -0.5] as V3, dt: [0.186, 9.689, 0.204] as V3, yaw: 3 };

export const GATE = { openingY: [-1.252, 1.847], openingZ: [-1.208, 0.301], divider: 0.2974, points: 50, collision: -30, cooldown: 3.0 };
export const SLALOM = { rows: [-0.9, 0, 0.9], cols: [1.5, 0, -1.5], jitter: 0.05, openingY: [-1.5, 1.5], openingZ: [0, 0.9], points: 100 };
export const BINS = {
  dz: -0.892908, inset: 0.02, points: 500,
  boxes: [
    { name: 'box_1', x: [0.636, 0.986], y: [-0.995, -0.645], z: [1.260, 1.560] },
    { name: 'box_2', x: [1.382, 1.732], y: [-0.738, -0.388], z: [1.293, 1.593] },
    { name: 'box_3', x: [0.309, 0.659], y: [-0.240, 0.110], z: [1.459, 1.759] },
    { name: 'box_4', x: [1.055, 1.405], y: [-0.024, 0.326], z: [1.592, 1.892] },
  ],
};
export const BOARD = {
  dz: 0.549568, inset: 0.005, points: 500,
  holes: [
    { name: 'upper_left',  y: [-0.2730, -0.1501], z: [-0.0275, 0.0931] },
    { name: 'centre',      y: [-0.0483, 0.0500],  z: [-0.0407, 0.0564] },
    { name: 'lower_right', y: [0.1431, 0.2660],   z: [-0.2925, -0.1718] },
    { name: 'lower',       y: [-0.0553, 0.0413],  z: [-0.4158, -0.3187] },
  ],
};
export const OCTAGON = {
  dz: 0.055747, inset: 0.02, settleHeight: 0.09, settleSpeed: 0.05, settleTime: 0.5, points: 1000,
  pickups: [
    { name: 'bandaid', x: -0.3153, y: -0.2633, h: 0.025 },
    { name: 'plug',    x: 0.3233,  y: 0.0964,  h: 0.025 },
    { name: 'capsule', x: 0.1700,  y: -0.3400, h: 0.05 },
    { name: 'screw',   x: -0.1700, y: 0.3000,  h: 0.05 },
  ],
  pads: [
    { name: 'pad_port',      x: [-0.270, 0.270], y: [0.590, 0.956],   z: 0.049 },
    { name: 'pad_starboard', x: [-0.270, 0.270], y: [-0.953, -0.587], z: 0.049 },
  ],
};

export const TIME_BONUS_PER_MIN = 100;

/** Speed gears from gamepad_controller.py: multipliers on a 1.35 m/s cruise. */
export const GEARS = [
  { name: 'SLOW', mul: 0.35 }, { name: 'NORMAL', mul: 0.65 }, { name: 'FAST', mul: 0.85 }, { name: 'TURBO', mul: 1.05 },
];

/**
 * What each level changes. Layout, scoring windows and task points never change.
 * -30 is the competition's own price for touching the gate; here it applies to
 * every prop, and the level scales it.
 */
export type Level = 'easy' | 'normal' | 'hard';
export interface Difficulty {
  id: Level; name: string; note: string;
  /** Points for knocking into a prop. */
  touch: number;
  /** Steer payloads into the target the player lined up, and how far off "lined up" may be, in metres. */
  assist: boolean; hole: number; bin: number; reach: [number, number]; wish: number;
  /** Find the working depth of the nearest task, and square up to the target board, while the player leaves that stick alone. */
  autopose: boolean;
  /** How much the water wanders (1 = as tuned), and a steady slowly turning current in m/s. */
  swirl: number; current: number;
  /** Aim line, drop column, waypoint and advice. */
  guides: boolean;
}
export const LEVELS: Record<Level, Difficulty> = {
  easy:   { id: 'easy', name: 'Easy', note: 'Matsya finds the right depth for you. Touching a prop costs 10.', touch: -10, assist: true, hole: 0.24, bin: 0.16, reach: [0.48, 0.90], wish: 2.2, autopose: true, swirl: 0.3, current: 0, guides: true },
  normal: { id: 'normal', name: 'Normal', note: 'You set the depth, with help aiming. Touching a prop costs 30.', touch: -30, assist: true, hole: 0.17, bin: 0.10, reach: [0.40, 0.80], wish: 1.6, autopose: false, swirl: 1, current: 0, guides: true },
  hard:   { id: 'hard', name: 'Hard', note: 'No help, and a current to fight. Touching a prop costs 50.', touch: -50, assist: false, hole: 0, bin: -0.03, reach: [0.14, 0.24], wish: 0.5, autopose: false, swirl: 1.4, current: 0.2, guides: false },
};

export interface Placement { x: number; y: number; z: number; yaw: number }
export interface Layout {
  seed: number; vehicle: Placement;
  gate: Placement; slalom: Placement; bins: Placement; torpedo: Placement; octagon: Placement;
  poles: { x: number; y: number; z: number; red: boolean; row: number }[];
}

const RAD = Math.PI / 180;

/** Seed 0 is the nominal course, exactly as drawn. Any other seed shuffles it within the official ranges. */
export function makeLayout(seed: number): Layout {
  let a = (seed * 2654435761) >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const j = (r: number) => (seed ? (rnd() * 2 - 1) * r : 0);
  const place = (f: TaskFrame): Placement => ({
    x: f.origin[0] + j(f.dt[0]), y: f.origin[1] + j(f.dt[1]), z: f.origin[2] + j(f.dt[2]), yaw: j(f.yaw) * RAD,
  });
  const vehicle = place(VEHICLE_START as TaskFrame);
  const gate = place(FRAMES.gate);
  gate.yaw += Math.PI;                       // the prop itself is mounted at yaw 180 in the YAML
  const slalom = place(FRAMES.slalom), bins = place(FRAMES.bins);
  const torpedo = place(FRAMES.torpedo), octagon = place(FRAMES.octagon);
  const poles: Layout['poles'] = [];
  SLALOM.rows.forEach((lx, row) => SLALOM.cols.forEach((ly) => {
    const c = Math.cos(slalom.yaw), s = Math.sin(slalom.yaw);
    poles.push({
      x: slalom.x + c * lx - s * ly + j(SLALOM.jitter), y: slalom.y + s * lx + c * ly + j(SLALOM.jitter),
      z: slalom.z, red: ly === 0, row,
    });
  }));
  return { seed, vehicle, gate, slalom, bins, torpedo, octagon, poles };
}

/** World point -> a placement's local frame. */
export function toLocal(p: Placement, x: number, y: number, z: number): V3 {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw), dx = x - p.x, dy = y - p.y;
  return [c * dx + s * dy, -s * dx + c * dy, z - p.z];
}
export function toWorld(p: Placement, x: number, y: number, z: number): V3 {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return [p.x + c * x - s * y, p.y + s * x + c * y, p.z + z];
}
