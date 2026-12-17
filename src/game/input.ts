export type Action = 'smart' | 'marker' | 'torpedo' | 'grip' | 'camera' | 'gear' | 'gearUp' | 'gearDown' | 'gearHome' | 'anchor'
  | 'pause' | 'finish' | 'night' | 'mute' | 'help' | 'ok' | 'back' | 'up' | 'down' | 'left' | 'right' | 'any';
export type Device = 'keys' | 'pad' | 'touch';
/** Whose buttons the instructions show. 'auto' follows whatever was used last. */
export type Controls = 'auto' | 'keys' | 'pad';

const KEY: Record<string, Action[]> = {
  Space: ['smart', 'ok'], Enter: ['ok'], Digit1: ['marker'], Digit2: ['torpedo'], Digit3: ['grip'], Numpad1: ['marker'], Numpad2: ['torpedo'], Numpad3: ['grip'],
  KeyC: ['camera'], KeyZ: ['gear'], KeyN: ['night'], KeyM: ['mute'], KeyH: ['help'], KeyP: ['pause'], Escape: ['pause', 'back'], Backspace: ['back'],
  ArrowUp: ['up'], ArrowDown: ['down'], ArrowLeft: ['left'], ArrowRight: ['right'], KeyW: ['up'], KeyS: ['down'], KeyA: ['left'], KeyD: ['right'],
};
// Standard-mapping button -> action. Same layout as gamepad_controller.py, with the two spare buttons put to use.
const PAD: Record<number, Action[]> = {
  0: ['marker', 'ok'], 1: ['camera', 'back'], 2: ['grip'], 3: ['torpedo'], 5: ['smart'], 9: ['pause', 'ok'],
  12: ['gearUp', 'up'], 13: ['gearDown', 'down'], 14: ['gearHome', 'left'], 15: ['right'],
};
const expo = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 1.55);

/** Keyboard, gamepad and touch, merged into four axes and a stream of actions. */
export class Input {
  surge = 0; sway = 0; yaw = 0; heave = 0; boost = 0; precise = 0;
  /** How long "finish the run" has been held, 0..1. */
  finishing = 0;
  /** What the player last touched. Game logic goes by this; anything on screen goes by `device`. */
  used: Device = matchMedia('(pointer: coarse)').matches ? 'touch' : 'keys';
  controls: Controls = 'auto';
  padOn = false;
  onPad: (connected: boolean) => void = () => {};
  get device(): Device { return this.used === 'touch' || this.controls === 'auto' ? this.used : this.controls; }
  lastActive = performance.now();
  touch = { lx: 0, ly: 0, rx: 0, ry: 0 };
  private held = new Set<string>();
  private queue: Action[] = [];
  private prev: boolean[] = [];
  private centre: number[] | null = null;
  private padId = '';
  private chord = false;
  private stickNav = 0;
  private touchFinish = false;

  constructor() {
    addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (/^(Arrow|Space|Tab|Backspace|F1$)/.test(e.code)) e.preventDefault();
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      this.held.add(e.code); this.wake('keys');
      this.push(...(KEY[e.code] ?? []), 'any');
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.held.clear());
    addEventListener('pointerdown', (e) => this.wake(e.pointerType === 'touch' ? 'touch' : this.used === 'touch' ? 'keys' : this.used));
  }

  push(...a: Action[]) { this.queue.push(...a); }
  take(): Action[] { const q = this.queue; this.queue = []; return q; }
  holdFinish(on: boolean) { this.touchFinish = on; }
  private wake(d: Device) { this.used = d; this.lastActive = performance.now(); }

  update(dt: number) {
    const k = (...c: string[]) => (c.some((x) => this.held.has(x)) ? 1 : 0);
    let surge = k('KeyW') - k('KeyS'), sway = k('KeyA') - k('KeyD');
    let yaw = k('KeyQ', 'ArrowLeft') - k('KeyE', 'ArrowRight'), heave = k('KeyR', 'ArrowUp') - k('KeyF', 'ArrowDown');
    let boost = k('ShiftLeft', 'ShiftRight'), precise = k('KeyX'), fin = k('Backspace') > 0 || this.touchFinish;
    if (surge || sway || yaw || heave) this.lastActive = performance.now();

    const t = this.touch;
    if (t.lx || t.ly || t.rx || t.ry) { surge += expo(-t.ly); sway += expo(-t.lx); yaw += expo(-t.rx); heave += expo(-t.ry); this.wake('touch'); }

    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p && p.connected && p.axes.length >= 4);
    if (pad) {
      // Browsers that do not know a pad hand over the raw Linux layout instead.
      const raw = pad.mapping !== 'standard' && pad.axes.length >= 6;
      const ax = raw ? [pad.axes[0], pad.axes[1], pad.axes[3], pad.axes[4]] : [...pad.axes.slice(0, 4)];
      const b = pad.buttons.map((x) => x.pressed);
      let lt = pad.buttons[6]?.value ?? 0, rt = pad.buttons[7]?.value ?? 0;
      if (raw) {
        lt = (pad.axes[2] + 1) / 2; rt = (pad.axes[5] + 1) / 2;
        const back = b[6], start = b[7]; b[8] = back; b[9] = start; b[6] = lt > 0.5; b[7] = rt > 0.5;
        b[12] = pad.axes[7] < -0.5; b[13] = pad.axes[7] > 0.5; b[14] = pad.axes[6] < -0.5; b[15] = pad.axes[6] > 0.5;
      }
      if (pad.id !== this.padId || !this.centre) {
        // A well-used stick does not rest at zero, and an uncorrected offset
        // reads as a permanent turn command. Take where it sits now as centre,
        // unless it is so far over that somebody must be holding it.
        this.padId = pad.id;
        this.centre = ax.map((v) => (Math.abs(v) < 0.8 ? v : 0));
        this.prev = [...b];
        this.push('any');
        // Browsers reveal a pad at its first button press, so this is also the first moment to switch the instructions.
        this.wake('pad');
      }
      if (!this.padOn) { this.padOn = true; this.onPad(true); }
      const s = ax.map((v, i) => {
        const c = this.centre[i], d = (v - c) / (v > c ? 1 - c : 1 + c), m = Math.abs(d);
        return m < 0.14 ? 0 : Math.sign(d) * Math.min(1, (m - 0.14) / 0.84);
      });
      if (s.some((v) => v) || b.some((v, i) => v && !this.prev[i])) this.wake('pad');
      surge += expo(-s[1]); sway += expo(-s[0]); yaw += expo(-s[2]); heave += expo(-s[3]);
      boost = Math.max(boost, rt); precise = Math.max(precise, lt);
      fin ||= !!b[8];
      const all = b[4] && b[5] && lt > 0.55 && rt > 0.55;            // the L1+L2+R1+R2 gear chord
      if (all && !this.chord) this.push('gear');
      this.chord = all || (this.chord && (b[4] || b[5]));
      b.forEach((v, i) => {
        if (!v || this.prev[i]) return;
        if (i === 4) { if (lt < 0.3 && rt < 0.3) this.push('anchor'); } else if (i === 5 && (b[4] || lt > 0.55)) { /* part of the chord */ } else this.push(...(PAD[i] ?? []));
        this.push('any');
      });
      // Let the stick drive menus too.
      const nav = Math.abs(s[1]) > 0.6 ? (s[1] < 0 ? 1 : 2) : Math.abs(s[0]) > 0.6 ? (s[0] < 0 ? 3 : 4) : 0;
      if (nav && nav !== this.stickNav) this.push((['up', 'down', 'left', 'right'] as Action[])[nav - 1]);
      this.stickNav = nav;
      this.prev = b;
    } else {
      this.centre = null;
      if (this.padOn) { this.padOn = false; this.onPad(false); if (this.used === 'pad') this.used = 'keys'; }
    }

    const c = (v: number) => Math.max(-1, Math.min(1, v));
    this.surge = c(surge); this.sway = c(sway); this.yaw = c(yaw); this.heave = c(heave); this.boost = boost; this.precise = precise;
    this.finishing = fin ? Math.min(1, this.finishing + dt / 0.9) : 0;
    if (fin) this.lastActive = performance.now();
  }
  rumble(strong: number, ms: number) {
    for (const p of navigator.getGamepads?.() ?? []) (p as any)?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: strong * 0.7 })?.catch?.(() => {});
  }
  get idle() { return !this.surge && !this.sway && !this.yaw && !this.heave; }
  get quietFor() { return (performance.now() - this.lastActive) / 1000; }
}
