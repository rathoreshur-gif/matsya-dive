import { toLocal } from './config';
import type { Game } from './game';
import type { Coach } from '../ui/ui';

/** One line of advice for whatever is in front of the player right now. */
export function coach(g: Game): Coach | null {
  if (g.world.sub.afloat > 0.12 && !g.held) return { text: 'Hold to dive again', key: 'sink' };
  const sub = g.world.sub, p = sub.pos, L = g.layout, grip = sub.gripPoint();
  const toTable = Math.hypot(grip.x - L.octagon.x, grip.y - L.octagon.y);
  if (g.held) {
    const l = toLocal(L.octagon, grip.x, grip.y, 0);
    if (Math.abs(l[0]) < 0.3 && Math.abs(Math.abs(l[1]) - 0.77) < 0.21) return { text: 'Over the tray. Let go!', key: 'grip', hot: true };
    return { text: 'Carry it over one of the side trays' };
  }
  if (toTable < 2.1 && !g.taskDone('octagon')) {
    if (g.target) return { text: `Grab the ${{ bandaid: 'plaster', plug: 'plug', capsule: 'capsule', screw: 'bolt' }[g.target.name]}`, key: 'grip', hot: true };
    if (toTable < 0.75 && p.z > -1.75) return { text: 'Sink down to the table' };
    return { text: 'Line the gripper up with a prize' };
  }
  if (g.drop && g.drop.over < 1.5 && !g.taskDone('bins')) {
    if (!g.marker.ready) return { text: 'Loading another marker' };
    if (g.drop.bin >= 0) return { text: 'Drop the marker', key: 'marker', hot: true };
    if (p.z < -1.95) return { text: 'Rise above the bins' };
    return { text: 'Hover over an orange bin' };
  }
  const b = toLocal(L.torpedo, p.x, p.y, 0);
  if (!g.taskDone('torpedo') && b[0] < 0.2 && b[0] > -4.4 && Math.abs(b[1]) < 2.2) {
    if (!g.torpedo.ready) return { text: 'Loading another torpedo' };
    if (g.aim?.on) return { text: 'Locked on. Fire!', key: 'torpedo', hot: true };
    if (p.z > -2.05) return { text: 'Dive level with the target board' };
    if (g.aim) return { text: 'Put the line on an orange ring' };
    return { text: 'Turn to face the target board' };
  }
  if (!g.taskDone('gate')) {
    const l = toLocal(L.gate, p.x, p.y, p.z);
    if (Math.abs(l[0]) < 4.5) return { text: l[2] > 0.2 ? 'Dive a little, then swim through the gate' : 'Swim through the gate, under the bar' };
  }
  const s = toLocal(L.slalom, p.x, p.y, p.z);
  if (!g.taskDone('slalom') && Math.abs(s[0]) < 3.4 && Math.abs(s[1]) < 3) {
    if (s[2] < 0.02) return { text: 'Rise until you are level with the poles' };
    return { text: 'Swim between the red and white poles, all three rows' };
  }
  return null;
}
