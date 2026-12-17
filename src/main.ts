import * as THREE from 'three';
import '@fontsource/teko/latin-500.css'; import '@fontsource/teko/latin-600.css'; import '@fontsource/teko/latin-700.css'; import '@fontsource/teko/devanagari-700.css';
import '@fontsource/hind/latin-500.css'; import '@fontsource/hind/latin-600.css';
import './style.css';
import { loadAssets } from './assets';
import { Sound } from './audio';
import { Autopilot } from './game/autopilot';
import { Rig } from './game/camera';
import { coach } from './game/coach';
import { Level, LEVELS } from './game/config';
import { Game, GameEvent, TASKS } from './game/game';
import { Guides } from './game/guides';
import { Action, Controls, Input } from './game/input';
import { QUALITY } from './render/pipeline';
import { U } from './render/uniforms';
import { clearBoards, loadSettings, saveSettings } from './ui/store';
import { UI } from './ui/ui';
import { World } from './world/world';

type State = 'title' | 'dive' | 'run' | 'pause' | 'results';
const STEP = 1 / 120, DIVE = 4.8, HIT = 0.318, MINUTES = [3, 5, 10, 20];
const STILL = { surge: 0, sway: 0, heave: 0, yaw: 0 };

const rigZ = (r: Rig) => r.cam.position.z;

class App {
  state: State = 'title';
  world: World; game: Game; rig = new Rig(); pilot: Autopilot; guides: Guides;
  sound = new Sound(); settings = loadSettings(); input = new Input(); ui = new UI(this.input, this.settings);
  private acc = 0; private last = 0; private t = 0; private sel = 0; private splashed = false; private ending = 0; private entering = false;
  private combo = 0; private lastNight = false; private frames: number[] = []; private level = 2; private settle = 3; private wipe = 0;
  private pipCam = new THREE.PerspectiveCamera(80, 7 / 4, 0.05, 60);
  private busy = false;

  async boot() {
    const canvas = document.getElementById('view') as HTMLCanvasElement;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false }); } catch {
      document.getElementById('load').innerHTML = '<p style="font-size:1.6rem;max-width:26em;text-align:center">This game needs WebGL 2. Turn on hardware acceleration in the browser settings, or try Chrome or Firefox on another machine.</p>';
      return;
    }
    const fonts = ['500 40px Teko', '600 40px Teko', '700 40px Teko', '500 20px Hind', '600 20px Hind'];
    await Promise.all(fonts.map((f) => document.fonts.load(f, 'Matsya मत्स्य').catch(() => [])));
    const { vehicle, props, plants } = await loadAssets((f) => this.ui.progress(f * 0.8));
    await new Promise((r) => setTimeout(r, 30));
    this.level = this.settings.quality >= 0 ? this.settings.quality : 2;
    this.world = new World(renderer, vehicle, props, plants, QUALITY[this.level]);
    this.game = new Game(this.world); this.pilot = new Autopilot(this.game);
    this.guides = new Guides(this.world.pipe, this.game);
    this.game.listeners.push((e) => this.on(e));
    this.game.reset(0);
    this.world.setNight(this.lastNight = this.settings.night);
    this.sound.muted = this.settings.muted;
    this.input.controls = this.settings.controls;
    this.input.onPad = (on) => {
      this.ui.toast(on ? 'Controller connected' : 'Controller disconnected', 3);
      if (!on && this.state === 'run' && this.input.used === 'pad') this.pause(true);
    };
    this.ui.progress(1);
    addEventListener('resize', () => { this.world.pipe.resize(); this.aspect(); });
    addEventListener('pointerdown', () => this.sound.wake());
    addEventListener('keydown', (e) => {
      this.sound.wake();
      if (this.state === 'results' && this.entering && /^Key[A-Z]$/.test(e.code) && !e.ctrlKey) { this.lastLetter = performance.now(); this.ui.name[this.ui.slot] = e.code[3]; this.ui.slot = Math.min(2, this.ui.slot + 1); this.ui.side(true, this.game); }
      if (this.state === 'title' && e.code === 'Delete') { if (this.wipe > performance.now()) { clearBoards(); this.ui.title(true); this.ui.toast('Scores cleared'); } else { this.wipe = performance.now() + 4000; this.ui.toast('Press Delete again to clear every score'); } }
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'run') this.pause(true); });
    this.aspect();
    this.toTitle();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
    setTimeout(() => this.ui.loaded(), 250);
  }
  private aspect() { this.offset(this.state === 'title'); }

  // -- moving between screens --------------------------------------------------

  private through(f: () => void) {
    if (this.busy) return;
    this.busy = true; this.ui.curtain(true);
    setTimeout(() => { f(); this.busy = false; setTimeout(() => this.ui.curtain(false), 60); }, 340);
  }
  private seed() { return this.settings.shuffle ? 1 + Math.floor(Math.random() * 999999) : 0; }
  private setup(seed: number) {
    this.game.reset(seed);
    const v = this.game.layout.vehicle;
    this.world.crane.group.position.set(v.x, v.y, 0); this.world.crane.cable.scale.z = 0.7;
    this.world.recapture();
    this.ending = 0; this.combo = 0;
  }
  toTitle() {
    this.setup(1 + Math.floor(Math.random() * 99999));
    this.game.limit = Infinity; this.game.rules = LEVELS.normal; this.game.start(); this.pilot.plan();
    this.showcase();
    this.state = 'title'; this.sel = 0; this.rig.cut(); this.rig.view = 'chase';
    this.ui.hideResults(); this.ui.pause(false); this.ui.title(true); this.ui.brief(false);
    this.offset(true);
  }
  /** The title sits on the left, so its view is shifted right. setViewOffset also sets the aspect ratio, hence the real sizes. */
  /** Open the demo cruising on the surface in mid-pool, then dive in and run the course. */
  private showcase() {
    const L = this.game.layout, sub = this.world.sub, y = THREE.MathUtils.clamp(L.gate.y * 0.5 + L.slalom.y * 0.5, -7, 7);
    sub.place(L.gate.x + 1.2, y, 0.0, 0); this.pilot.i = 3;
    this.pilot.steps.splice(3, 0, { x: L.gate.x + 5.6, y, z: 0.0, yaw: 0, tol: 0.3, speed: 0.42, fly: true });
    this.world.pipe.ripples.clear(this.world.pipe.renderer);
  }
  private offset(on: boolean) {
    const c = this.rig.cam, w = innerWidth, h = innerHeight;
    if (on && w > h) c.setViewOffset(w, h, -0.19 * w, 0, w, h); else { c.clearViewOffset(); c.aspect = w / h; c.updateProjectionMatrix(); }
  }
  dive() {
    this.through(() => {
      this.ui.title(false); this.ui.hideResults(); this.ui.pause(false);
      this.setup(this.seed());
      this.game.limit = this.settings.minutes * 60; this.game.rules = LEVELS[this.settings.level];
      this.offset(false); this.rig.cut(); this.rig.view = 'chase';
      this.state = 'dive'; this.t = 0; this.splashed = false; this.ui.brief(true);
    });
  }
  private begin() {
    this.world.sub.lean.rotation.set(0, 0, 0); this.state = 'run'; this.game.start(); this.ui.brief(false); this.ui.count('GO'); if (this.game.rules.current) this.ui.toast('Mind the current. The yellow arrow on the map shows its push', 5); this.sound.tick(true);
    setTimeout(() => this.ui.count(''), 900);
    this.world.pipe.flash = 0;
  }
  pause(on: boolean) { if (on === (this.state === 'pause')) return; this.state = on ? 'pause' : 'run'; this.sel = 0; this.ui.pause(on); }

  // -- menus ---------------------------------------------------------------------

  private cycle<T>(list: T[], v: T, d: number) { return list[(list.indexOf(v) + d + list.length) % list.length]; }
  private titleItems() {
    const s = this.settings;
    return [
      { label: 'Start the dive', go: true, act: () => this.dive() },
      { label: 'Difficulty', value: LEVELS[s.level].name, note: LEVELS[s.level].note, act: (d: number) => { s.level = this.cycle(Object.keys(LEVELS) as Level[], s.level, d); this.ui.title(true); } },
      { label: 'Dive time', value: `${s.minutes} minutes`, act: (d: number) => { s.minutes = this.cycle(MINUTES, s.minutes, d); this.ui.title(true); } },
      { label: 'Course', value: s.shuffle ? 'Shuffled' : 'Standard', act: () => { s.shuffle = !s.shuffle; } },
      { label: 'Water', value: s.night ? 'Night' : 'Afternoon', act: () => { s.night = !s.night; } },
      { label: 'Graphics', value: s.quality < 0 ? 'Automatic' : QUALITY[s.quality].name, act: (d: number) => { s.quality = this.cycle([-1, 0, 1, 2, 3], s.quality, d); this.level = s.quality < 0 ? 2 : s.quality; this.world.pipe.setQuality(QUALITY[this.level]); this.settle = 2; } },
      { label: 'Sound', value: s.muted ? 'Off' : 'On', act: () => this.mute() },
      { label: 'Instructions', value: this.controlsName(), how: true, act: (d: number) => this.controls(d) },
    ];
  }
  private pauseItems() {
    return [
      { label: 'Back to the dive', act: () => this.pause(false) },
      { label: 'Start again', act: () => this.dive() },
      { label: `Camera: ${{ chase: 'behind', nose: 'nose', down: 'looking down' }[this.rig.view]}`, act: () => this.rig.next() },
      { label: `Instructions: ${this.controlsName().toLowerCase()}`, act: () => this.controls(1) },
      { label: `Sound: ${this.settings.muted ? 'off' : 'on'}`, act: () => this.mute() },
      { label: 'Title screen', act: () => this.through(() => this.toTitle()) },
    ];
  }
  private controlsName() {
    const d = this.input.device;
    return this.settings.controls === 'auto' ? `Automatic (${d === 'pad' ? 'controller' : d === 'touch' ? 'touch' : 'keyboard'})` : d === 'pad' ? 'Controller' : 'Keyboard';
  }
  private controls(d: number) { this.input.controls = this.settings.controls = this.cycle<Controls>(['auto', 'keys', 'pad'], this.settings.controls, d); }
  private mute() { this.settings.muted = !this.settings.muted; this.sound.setMuted(this.settings.muted); saveSettings(this.settings); }
  private choose(items: { act: (d: number) => void }[], i: number, d: number) { this.sel = i; items[i].act(d); saveSettings(this.settings); this.sound.ui(true); }

  private act(a: Action) {
    const s = this.state;
    if (a === 'any') { this.sound.wake(); return; }
    if (a === 'mute') { if (!this.entering) { this.mute(); this.ui.toast(this.settings.muted ? 'Sound off' : 'Sound on'); } return; }
    if (s === 'title' || s === 'pause') {
      if (this.busy) return;                                       // already on the way to another screen
      // The big button shows Start or Space, so those begin a dive whichever row is selected.
      if (s === 'title' && (a === 'smart' || (a === 'pause' && this.input.used === 'pad'))) { this.dive(); return; }
      const items = s === 'title' ? this.titleItems() : this.pauseItems(), n = items.length;
      if (a === 'up' || a === 'down') { this.sel = (this.sel + (a === 'up' ? n - 1 : 1)) % n; this.sound.ui(); }
      else if ((a === 'left' || a === 'right') && s === 'title' && this.sel) this.choose(items, this.sel, a === 'left' ? -1 : 1);
      else if (a === 'ok') this.choose(items, this.sel, 1);
      else if (a === 'pause' && s === 'pause') this.pause(false);
      else if (a === 'back' && s === 'pause') this.pause(false);
      else if (a === 'night' && s === 'title') this.settings.night = !this.settings.night;
      return;
    }
    if (s === 'dive') { if ((a === 'ok' || a === 'pause') && this.t > 0.5 && this.t < DIVE * 0.8) { if (!this.splashed) this.splash(); this.t = DIVE * 0.9; this.rig.cut(); } return; }
    if (s === 'results') {
      if (this.entering) {
        const letters = this.input.used === 'keys';
        if (a === 'back') this.ui.slot = Math.max(0, this.ui.slot - 1);
        else if ((a === 'up' || a === 'down') && !(letters && this.typed())) this.ui.spin(a === 'up' ? 1 : -1);
        else if ((a === 'left' || a === 'right') && !(letters && this.typed())) this.ui.slot = Math.max(0, Math.min(2, this.ui.slot + (a === 'left' ? -1 : 1)));
        else if (a === 'ok') { if (this.input.used === 'pad' && this.ui.slot < 2) this.ui.slot++; else { this.store(); return; } }
        else if ((a as string) === 'saveName') { this.store(); return; } else return;
        this.sound.ui(); this.ui.side(true, this.game);
      } else if ((a === 'ok' || a === 'smart') && this.t > 1.2) this.dive(); else if (a === 'back' && this.t > 1.2) this.through(() => this.toTitle());
      return;
    }
    // in the water
    if (a === 'pause' || a === 'help') this.pause(true);
    else if (a === 'smart') this.game.act(this.game.smart());
    else if (a === 'marker' || a === 'torpedo' || a === 'grip') this.game.act(a);
    else if (a === 'camera') this.rig.next();
    else if (a === 'anchor') { this.world.sub.anchor(); this.ui.toast('Holding here'); }
    else if (a === 'night') this.settings.night = !this.settings.night;
    else if (a === 'gear' || a === 'gearUp' || a === 'gearDown' || a === 'gearHome') {
      const g = this.game; g.gear = a === 'gear' ? (g.gear + 1) % 4 : a === 'gearHome' ? 1 : Math.max(0, Math.min(3, g.gear + (a === 'gearUp' ? 1 : -1))); this.sound.ui(a !== 'gearDown');
    }
  }
  /** WASD double as menu keys; while typing a name they must only be letters. */
  private typed() { return performance.now() - this.lastLetter < 60; }
  private lastLetter = 0;
  private store() { this.entering = false; this.ui.save(this.game); this.sound.ui(true); this.t = 0.6; }

  // -- things that happen ----------------------------------------------------------

  private on(e: GameEvent) {
    const w = this.world, t = U.uTime.value, live = this.state === 'run';
    if (e.type === 'score') {
      this.guides.ring(e.at); w.bubbles.emit(t, e.at, 90, { spread: 0.18, speed: 0.9, size: 0.012, over: 0.25 });
      if (!live) return;
      const n = TASKS.find((k) => k.id === e.task).parts.length - e.left;
      const all = e.left === 0 && e.task !== 'gate';
      const say = { gate: 'Through the gate', slalom: all ? 'Slalom cleared' : `Row ${n} of 3`, bins: all ? 'Every bin filled' : 'In the bin', torpedo: all ? 'Every ring hit' : 'Through the ring', octagon: all ? 'All four delivered' : 'Delivered' }[e.task];
      this.ui.popup(`+${e.points}`, say); this.sound.score(this.combo++, all || e.task === 'octagon'); this.input.rumble(0.7, 180);
    } else if (!live) return;
    else if (e.type === 'penalty') { this.ui.popup(`${e.points}`, { gate: 'Touched the gate', slalom: 'Hit a pole', bins: 'Hit a bin', torpedo: 'Hit the target board', octagon: 'Hit the table' }[e.task], true); this.sound.penalty(); this.input.rumble(1, 260); }
    else if (e.type === 'bump') { this.rig.shake = Math.min(1, e.speed * 1.4); this.sound.bump(e.speed); this.input.rumble(Math.min(1, e.speed), 120); w.bubbles.emit(t, e.at, 14, { speed: 0.3 }); }
    else if (e.type === 'fire') { this.sound.fire(); this.rig.shake = 0.35; w.bubbles.emit(t, e.at, 60, { spread: 0.05, speed: 0.5, size: 0.008, over: 0.12 }); this.input.rumble(0.5, 120); }
    else if (e.type === 'drop') { this.sound.drop(); w.bubbles.emit(t, e.at, 16, { speed: 0.15, size: 0.006 }); }
    else if (e.type === 'clang') { this.sound.clang(); w.bubbles.emit(t, e.at, 18, { speed: 0.35 }); }
    else if (e.type === 'grab') { this.sound.grab(); this.input.rumble(0.4, 90); w.bubbles.emit(t, e.at, 12, { speed: 0.15, size: 0.005 }); }
    else if (e.type === 'grabMiss') { this.sound.servo(true); const o = this.game.layout.octagon; if (Math.hypot(e.at.x - o.x, e.at.y - o.y) < 2.4) this.ui.toast('Just out of reach. Move over a prize'); }
    else if (e.type === 'release') this.sound.servo(false);
    else if (e.type === 'reload') this.sound.ready();
    else if (e.type === 'land') this.sound.drop();
    else if (e.type === 'alldone') { this.ending = 2.6; this.sound.fanfare(); }
    else if (e.type === 'end') {
      this.state = 'results'; this.t = 0; this.input.finishing = 0;
      if (!this.game.allDone) this.sound.fanfare();
      this.entering = this.ui.results(this.game, e.reason, () => this.dive(), () => this.through(() => this.toTitle()));
    }
  }
  private splash() {
    this.splashed = true;
    const w = this.world, v = this.game.layout.vehicle, t = U.uTime.value, p = new THREE.Vector3(v.x, v.y, -0.35);
    this.guides.splash(v.x, v.y); w.pipe.ripples.splash(v.x, v.y, 0.62, 1); this.sound.splash(); this.input.rumble(1, 350);
    w.bubbles.emit(t, p, 900, { spread: 0.42, speed: 1.1, dir: new THREE.Vector3(0, 0, -1.5), size: 0.013, over: 0.7 });
    w.bubbles.emit(t, p.setZ(-0.8), 260, { spread: 0.3, speed: 0.5, dir: new THREE.Vector3(0, 0, -0.8), size: 0.022, over: 1.1 });
  }

  // -- the loop ----------------------------------------------------------------------

  private frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000; this.last = now;
    this.tick(Math.min(0.05, Math.max(0.001, raw)), raw);
  };

  tick(dt: number, raw = dt) {
    const { world: w, game: g, input: i, rig } = this, sub = w.sub;
    i.update(dt);
    // One press can mean different things on different screens, so once it has
    // changed the screen the rest of its meanings no longer apply.
    const before = this.state;
    for (const a of i.take()) if (this.state === before) this.act(a);
    if (this.settings.night !== this.lastNight) { this.lastNight = this.settings.night; saveSettings(this.settings); w.setNight(this.lastNight); }
    if (this.state !== 'pause') { U.uTime.value += dt; this.t += dt; }

    const moving = this.state === 'title' || this.state === 'run' || this.state === 'results';
    if (moving) {
      const cmd = this.state === 'title' ? this.pilot.update(dt) : this.state === 'run' && !this.ending ? g.command(i) : STILL;
      this.acc += dt;
      while (this.acc >= STEP && moving) { this.acc -= STEP; g.step(STEP, cmd); }
    }
    if (this.state !== 'pause') sub.sync(dt, w.course);

    if (this.state === 'title') {
      rig.cinema(dt, sub, this.pilot.goal);
      if (this.pilot.finished || g.allDone) { this.setup(1 + Math.floor(Math.random() * 99999)); g.start(); this.pilot.plan(); this.showcase(); rig.cut(); }
    } else if (this.state === 'dive') this.diving(dt);
    else rig.follow(dt, sub, g);

    if (this.state === 'run') {
      if (i.finishing >= 1) g.finish('player');
      if (this.ending > 0 && (this.ending -= dt) <= 0) g.finish('done');
      const q = i.quietFor;
      if (q > 60) this.ui.toast(`Anyone there? Title screen in ${Math.max(1, Math.ceil(75 - q))}`);
      if (q > 75) this.through(() => this.toTitle());
    } else if ((this.state === 'pause' || this.state === 'results') && i.quietFor > 60) { this.entering = false; this.through(() => this.toTitle()); }

    this.wake(dt);
    this.surfacing(dt);
    this.pip();
    w.pipe.dof = rig.dof; w.pipe.focus = rig.focus;
    w.pipe.wet *= Math.exp(-dt * 1.9); w.pipe.flash *= Math.exp(-dt * 5);
    if (this.state !== 'pause') w.update(dt);
    this.guides.update(dt, rig.cam, this.state === 'run' && g.rules.guides);
    const c = this.state === 'run' && !this.ending && g.rules.guides ? coach(g) : null;
    const pipOn = !!w.pipe.pip;
    this.ui.hud(this.state === 'run' || this.state === 'pause', g, rig.cam, c, dt, pipOn ? this.pipName : null);
    if (this.state === 'title') { const items = this.titleItems(); this.ui.menu('title', items, this.sel, (k, d) => this.choose(this.titleItems(), k, d)); this.ui.how('how' in items[this.sel]); }
    if (this.state === 'pause') this.ui.menu('pause', this.pauseItems(), this.sel, (k, d) => this.choose(this.pauseItems(), k, d));
    const power = Math.min(1, sub.thrust.reduce((a, b) => a + Math.abs(b), 0) / 330);
    this.sound.update(U.uTime.value, this.state === 'run' ? power : this.state === 'title' ? power * 0.25 : 0, this.state !== 'run');
    w.pipe.render(rig.cam);
    if (pipOn) this.ui.detections(g, this.pipCam);
    this.adapt(raw);
  }

  private diving(dt: number) {
    const w = this.world, sub = w.sub, v = this.game.layout.vehicle, k = this.t / DIVE, tHit = HIT * DIVE, drop = 0.5;
    const start = new THREE.Vector3(v.x, v.y, v.z), sink = -1.46, rel = tHit - drop;
    let z: number;
    if (this.t < rel) { z = 1.27; sub.lean.rotation.x = Math.sin(this.t * 2.6) * 0.035; sub.group.rotation.z = v.yaw + Math.sin(this.t * 1.1) * 0.05; } else if (this.t < tHit) z = 1.27 - 4.9 * (this.t - rel) ** 2;
    else { const s = this.t - tHit; z = sink + (0.04 - sink) * Math.exp(-2.3 * s) * Math.cos(2.6 * s); sub.lean.rotation.y = 0.16 * Math.exp(-1.6 * s) * Math.sin(5 * s); }
    // Momentum carries it a little way off the wall, to a depth that clears the gate's centre post.
    const glide = this.t < tHit ? 0 : 0.75 * (1 - Math.exp(-1.5 * (this.t - tHit)));
    sub.pos.set(v.x + Math.cos(v.yaw) * glide, v.y + Math.sin(v.yaw) * glide, Math.min(z, v.z));
    sub.group.position.set(sub.pos.x, sub.pos.y, z);
    w.crane.cable.scale.z = this.t < rel ? 3.02 - (z + 0.22) : Math.max(0.7, w.crane.cable.scale.z - dt * 2.5);
    if (!this.splashed && this.t >= tHit) this.splash();
    const was = this.rig.cam.position.z > 0;
    this.rig.dive(Math.min(1, k), HIT, sub, this.game, start, dt);
    if (was && this.rig.cam.position.z <= 0 && k > 0.2) { w.pipe.wet = 0.6; w.pipe.flash = 0.08; }
    if (k >= 1) this.begin();
  }

  /** Breaking the surface either way: spray, a ring of waves, and water running off the lens. */
  private wasUp = false; private camUp = false;
  private surfacing(dt: number) {
    const w = this.world, sub = w.sub, z = rigZ(this.rig), p = sub.pos, up = p.z > -0.16 ? true : p.z < -0.24 ? false : this.wasUp;
    w.eye = z;
    if (this.state === 'run' || this.state === 'title') {
      if (up !== this.wasUp) {
        const v = Math.min(1, Math.abs(sub.vel.z) * 1.6 + 0.15);
        w.pipe.ripples.splash(p.x, p.y, 0.5, v * 0.55); this.guides.splash(p.x, p.y, v * 0.45);
        if (!up) w.bubbles.emit(U.uTime.value, p.clone().setZ(p.z - 0.05), 160, { spread: 0.36, speed: 0.4, dir: new THREE.Vector3(0, 0, -0.5), size: 0.009, over: 0.4 });
        if (this.state === 'run') this.sound.breach(v, up);
      }
      if (z > 0.02 !== this.camUp) { w.pipe.wet = z > 0.02 ? 0.8 : 0.3; this.camUp = z > 0.02; }
      w.score(this.state === 'run' ? this.game.score : 0, this.state === 'run' ? `${Math.floor(this.game.remaining / 60)}:${String(Math.floor(this.game.remaining % 60)).padStart(2, '0')}` : 'DIVE');
    }
    this.wasUp = up;
    if (this.state === 'dive') this.camUp = z > 0.02;
    this.sound.depth(THREE.MathUtils.smoothstep(z, -0.15, 0.15), dt);
  }

  /** Thruster wash, gripper dribbles and torpedo trails. */
  private spill = 0;
  private wake(dt: number) {
    if (this.state === 'pause' || this.state === 'dive') return;
    const w = this.world, sub = w.sub, t = U.uTime.value, p = new THREE.Vector3(), d = new THREE.Vector3(), fwd = new THREE.Vector3(Math.cos(sub.yaw), Math.sin(sub.yaw), 0);
    this.spill += dt;
    if (this.spill > 0.035) {
      this.spill = 0;
      const spots = [[0.41, 0.245], [0.41, -0.245], [-0.39, 0.245], [-0.39, -0.245]];
      spots.forEach(([x, y], k) => {
        const f = sub.thrust[k], a = Math.abs(f);
        if (a < 16 || Math.random() > a / 62) return;
        sub.point(p.set(x, y, 0.06), p);
        w.bubbles.emit(t, p, a > 48 ? 3 : 1, { spread: 0.03, speed: 0.12, dir: d.copy(fwd).multiplyScalar(-Math.sign(f) * (0.5 + a * 0.012)), size: 0.0042 });
      });
    }
    this.game.trails((at) => w.bubbles.emit(t, at, 3, { spread: 0.02, speed: 0.08, size: 0.0048 }));
  }

  private pipName = '';
  private pip() {
    const pipe = this.world.pipe, g = this.game, sub = this.world.sub, c = this.pipCam;
    if (this.state !== 'run' && this.state !== 'pause') { pipe.pip = null; return; }
    const gp = sub.gripPoint(), o = g.layout.octagon, grab = Math.hypot(gp.x - o.x, gp.y - o.y) < 1.7 && !g.taskDone('octagon');
    const down = !grab && ((g.drop && g.drop.over < 1.3 && !g.taskDone('bins')) || this.rig.view === 'nose');
    const V = (x: number, y: number, z: number) => sub.hull.localToWorld(new THREE.Vector3(x, y, z));
    sub.hull.updateWorldMatrix(true, false);
    this.pipName = grab ? 'Gripper camera' : down ? 'Down camera' : 'Front camera';
    if (grab) { c.position.copy(V(-0.02, 0.02, -0.13)); c.up.set(0, 0, 1); c.lookAt(V(-0.44, 0.02, -0.5)); c.fov = 66; } else if (down) { c.position.copy(V(0.05, 0, -0.25)); c.up.set(Math.cos(sub.yaw), Math.sin(sub.yaw), 0); c.lookAt(V(0.05, 0, -4)); c.fov = 62; } else { c.position.copy(V(0.5, 0, 0.03)); c.up.set(0, 0, 1); c.lookAt(V(3, 0, -0.15)); c.fov = 56; }
    c.updateProjectionMatrix();
    const rect = this.ui.pipRect();
    pipe.pip = rect.width > 4 ? { rect, cam: c } : pipe.pip ? { rect, cam: c } : { rect: new DOMRect(0, 0, 0, 0), cam: c };
  }

  /** On "Automatic", step the quality down if this machine cannot hold 50 fps. */
  private adapt(raw: number) {
    if (this.settings.quality >= 0 || document.hidden) return;
    if ((this.settle -= raw) > 0) { this.frames.length = 0; return; }
    this.frames.push(raw);
    if (this.frames.length < 100) return;
    const mid = this.frames.sort((a, b) => a - b)[60]; this.frames = [];
    if (mid > 0.0205 && this.level > 0) { this.level--; this.world.pipe.setQuality(QUALITY[this.level]); this.settle = 2.5; }
  }
}


const app = new App();
app.boot().then(() => { (window as any).app = app; });
