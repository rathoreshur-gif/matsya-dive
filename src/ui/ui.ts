import * as THREE from 'three';
import { BINS, BOARD, GEARS, LEVELS, OCTAGON, toWorld } from '../game/config';
import { COURSE_TOTAL, Game, TASKS, Task } from '../game/game';
import type { Device, Input } from '../game/input';
import { POOL, U } from '../render/uniforms';
import { padMap } from './padmap';
import { Entry, loadBoard, saveEntry, Settings } from './store';

const $ = (html: string) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild as HTMLElement; };
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

type Glyph = 'move' | 'turn' | 'smart' | 'marker' | 'torpedo' | 'grip' | 'camera' | 'boost' | 'precise' | 'finish' | 'pause' | 'gear' | 'start' | 'sink';
const key = (...k: string[]) => k.map((x) => `<span class="key">${x}</span>`).join('');
const pad = (...k: string[]) => k.map((x) => `<span class="pad ${x}">${x}</span>`).join('');
const GLYPH: Record<'keys' | 'pad', Record<Glyph, string>> = {
  keys: { move: key('W', 'A', 'S', 'D'), turn: key('←', '→', '↑', '↓'), smart: key('Space'), marker: key('1'), torpedo: key('2'), grip: key('3'), camera: key('C'), boost: key('Shift'), precise: key('X'), finish: key('Backspace'), pause: key('Esc'), gear: key('Z'), start: key('Space'), sink: key('↓') },
  pad: { move: pad('Left stick'), turn: pad('Right stick'), smart: pad('RB'), marker: pad('A'), torpedo: pad('Y'), grip: pad('X'), camera: pad('B'), boost: pad('RT'), precise: pad('LT'), finish: pad('Back'), pause: pad('Start'), gear: pad('D-pad ↑ ↓'), start: pad('Start'), sink: pad('Right stick ↓') },
};
export const glyph = (d: Device, g: Glyph) => (d === 'touch' ? '' : GLYPH[d][g]);

export interface Coach { text: string; key?: Glyph; hot?: boolean }

/** Everything drawn in HTML over the pool. */
export class UI {
  readonly root = document.getElementById('ui');
  private cache = new Map<string, string>();
  private el: Record<string, HTMLElement> = {};
  private taskEls: HTMLElement[] = [];
  private shown = 0; private sonarT = 0;
  private toastT = 0;
  name = ['A', 'A', 'A']; slot = 0;

  constructor(private input: Input, private settings: Settings) {
    const add = (id: string, html: string, parent: HTMLElement = this.root) => { const e = $(html); e.id = id; parent.append(e); return (this.el[id] = e); };
    const hud = add('hud', '<div class="fade hide"></div>');
    hud.append($('<div class="scrim top"></div>'), $('<div class="scrim bot"></div>'));
    add('clock', '<div><div class="t num"></div><small></small></div>', hud);
    add('score', '<div><div class="t num">0</div></div>', hud);
    const tasks = add('tasks', '<div></div>', hud);
    for (const t of TASKS) { const e = $(`<div><span>${t.name}</span><u>${t.parts.map(() => '<s></s>').join('')}</u><em>${t.each}</em></div>`); tasks.append(e); this.taskEls.push(e); }
    add('sonar', '<canvas></canvas>', hud);
    add('pip', '<div><canvas></canvas><span></span></div>', hud);
    add('gauge', `<div><div><div class="t num" data-k="depth"></div><small data-k="unit">metres deep</small></div><div><div id="gears">${GEARS.map(() => '<i></i>').join('')}</div><small data-k="gear"></small></div></div>`, hud);
    const pay = add('pay', '<div></div>', hud);
    for (const [id, label] of [['marker', 'Marker'], ['torpedo', 'Torpedo'], ['grip', 'Gripper']]) {
      const b = $(`<button data-a="${id}"><span class="g"></span><span>${label}</span><i></i></button>`); b.onclick = () => input.push(id as any); pay.append(b);
    }
    add('coach', '<div class="fade hide"></div>', hud);
    add('way', '<div><div><div class="t"></div><small class="num"></small><svg viewBox="0 0 20 14"><path d="M1 1 10 12 19 1" fill="none" stroke="#ff5d14" stroke-width="3.2"/></svg></div></div>', hud);
    add('pop', '<div></div>', hud);
    add('fin', '<div class="hide">Hold to finish the dive<i></i></div>', hud);
    add('toast', '<div class="fade hide"></div>');
    add('count', '<div class="t hide"></div>');
    add('brief', '<div class="fade hide"></div>');
    add('touch', '<div class="hide"><div class="stick l"><i></i></div><div class="stick r"><i></i></div><button class="act">Action</button><div class="mini"><button data-a="camera">Camera</button><button data-a="pause">Menu</button></div></div>');
    this.bindTouch();
    add('title', `<div class="fade hide"><div><div class="deva t">मत्स्य</div><h1 class="t">MATSYA<br>DIVE</h1>
      <p>Take the controls of a real underwater robot. Clear the gate, weave the poles, hit the targets and bring home the prizes.</p></div><div class="menu"></div></div>`);
    add('best', '<div class="board fade hide"></div>');
    add('how', '<div class="fade hide"></div>');
    add('pause', '<div class="sheet fade hide"><div class="two"><div><h2>Paused</h2><div class="menu"></div></div><div class="guide"></div></div></div>');
    add('results', '<div class="sheet fade hide"><div><h2></h2><div class="two"><div class="sum"></div><div class="side"></div></div></div></div>');
    add('curtain', '<div style="opacity:0"></div>');
    add('load', '<div class="fade"><div class="t">मत्स्य</div><i><b></b></i></div>');
  }

  private set(id: string, v: string, f: (v: string) => void) { if (this.cache.get(id) !== v) { this.cache.set(id, v); f(v); } }
  private show(id: string, on: boolean) { this.set('v' + id, String(on), () => this.el[id].classList.toggle('hide', !on)); }
  progress(f: number) { (this.el.load.querySelector('b') as HTMLElement).style.transform = `scaleX(${f})`; }
  loaded() { this.show('load', false); }
  curtain(on: boolean) { this.el.curtain.style.opacity = on ? '1' : '0'; }
  toast(s: string, secs = 2.2) { this.el.toast.textContent = s; this.show('toast', true); this.toastT = secs; }
  count(s: string) { this.set('count', s, () => { this.el.count.textContent = s; this.el.count.classList.toggle('hide', !s); if (s) this.el.count.animate([{ opacity: 0, scale: 1.5 }, { opacity: 1, scale: 1, offset: 0.25 }, { opacity: 1, offset: 0.7 }, { opacity: 0, scale: 0.92 }], { duration: 900, fill: 'forwards' }); }); }

  // -- menus ------------------------------------------------------------------

  menu(where: 'title' | 'pause', items: { label: string; value?: string; go?: boolean; note?: string }[], sel: number, pick: (i: number, dir: number) => void) {
    const d = this.input.device, html = items.map((it, i) => it.go
      ? `<button class="go ${i === sel ? 'sel' : ''}">${it.label}${glyph(d, 'start')}</button>`
      : `<button class="opt ${i === sel ? 'sel' : ''}"><span ${it.value ? '' : 'style="color:inherit"'}>${it.label}</span>${it.value ? `<b>${it.value}</b>` : ''}</button>${it.note ? `<p class="note">${it.note}</p>` : ''}`).join('');
    this.set('menu' + where, html, () => {
      const m = this.el[where].querySelector('.menu'); m.innerHTML = html;
      m.querySelectorAll('button').forEach((b, i) => (b.onclick = (e) => { e.stopPropagation(); pick(i, 1); }));
    });
  }
  /** On the title, choosing the Instructions row shows them in place of the scores. */
  how(on: boolean) { this.show('how', on); this.show('best', !on && this.hasBest); }
  private hasBest = false;
  title(on: boolean) {
    if (!on) this.show('how', false);
    this.show('title', on);
    const rows = on ? loadBoard(this.settings) : [];
    this.hasBest = on && rows.length > 0;
    this.show('best', this.hasBest);
    if (rows.length) this.el.best.innerHTML = this.boardHtml(rows);
  }
  private boardHtml(rows: Entry[], me?: Entry) {
    return `<h2>Best dives</h2><p class="hint">${LEVELS[this.settings.level].name}, ${this.settings.minutes} minutes</p><ol>${rows.slice(0, 8).map((r, i) => `<li class="${r === me ? 'me' : ''}"><i>${i + 1}</i><span>${r.name}</span><b class="num">${r.score}</b></li>`).join('')}</ol>`;
  }
  pause(on: boolean) { this.show('pause', on); }
  private briefing = false;
  brief(on: boolean) { this.briefing = on; }
  /** Instructions follow the controls setting, or the device in hand, while they are on screen. */
  private instructions() {
    const d = this.input.device === 'touch' ? 'keys' : this.input.device;
    this.show('brief', this.briefing && this.input.device !== 'touch');
    this.set('instructions', d, () => {
      const rows: [Glyph, string][] = [['move', 'Move and strafe'], ['turn', 'Turn, rise and dive'], ['smart', 'Action: fire, drop or grab, whichever fits'],
        ['marker', 'Drop the marker'], ['torpedo', 'Fire the torpedo'], ['grip', 'Open or close the gripper'], ['boost', 'Go faster'], ['precise', 'Fine control'], ['gear', 'Change speed'], ['camera', 'Change camera'], ['finish', 'Hold to finish and bank the time bonus']];
      const help = d === 'pad' ? padMap : `<div class="help">${rows.map(([g, t]) => `<p>${glyph(d, g)}</p><span>${t}</span>`).join('')}</div>`;
      this.el.pause.querySelector('.guide').innerHTML = help; this.el.how.innerHTML = help;
      this.el.brief.innerHTML = ([['move', 'Move'], ['turn', 'Turn and change depth'], ['boost', 'Go faster'], ['smart', 'Action']] as [Glyph, string][]).map(([g, t]) => `<div><p>${glyph(d, g)}</p>${t}</div>`).join('');
    });
  }

  // -- results ------------------------------------------------------------------

  results(g: Game, reason: string, again: () => void, home: () => void) {
    const rows = TASKS.map((t) => [t.name, `${g.count(t.id)} of ${t.parts.length}`, g.count(t.id) * t.each] as [string, string, number]);
    rows.push(['Time bonus', g.bonus ? `${fmt(g.remaining)} left` : g.bonusEligible ? 'No time left' : 'Needs the gate and slalom', g.bonus]);
    if (g.penalties) rows.push(['Knocks', TASKS.filter((t) => g.touches[t.id]).map((t) => `${t.name} ${g.touches[t.id]}`).join(', '), g.penalties]);
    const r = this.el.results;
    r.querySelector('h2').textContent = g.allDone ? 'Full course cleared' : reason === 'time' ? 'Time is up' : 'Dive complete';
    r.querySelector('.sum').innerHTML = `<div class="t num total">0</div><table>${rows.map((x) => `<tr><td>${x[0]}</td><td>${x[1]}</td><td class="num">${x[2]}</td></tr>`).join('')}</table><button class="go">Dive again</button><button class="go alt">Title screen</button>`;
    const [a, b] = [...r.querySelectorAll<HTMLButtonElement>('.sum .go')]; a.onclick = again; b.onclick = home;
    const board = loadBoard(this.settings), ranks = g.score > 0 && (board.length < 8 || g.score > board[7].score);
    this.name = ['A', 'A', 'A']; this.slot = 0;
    this.side(ranks, g);
    this.show('results', true);
    const el = r.querySelector('.total'), t0 = performance.now(), end = g.score;
    const tick = () => { const k = Math.min(1, (performance.now() - t0) / 1300), e = 1 - Math.pow(1 - k, 3); el.textContent = String(Math.round(end * e)); if (k < 1) requestAnimationFrame(tick); };
    tick();
    return ranks;
  }
  side(entry: boolean, g: Game, me?: Entry) {
    const s = this.el.results.querySelector('.side');
    if (entry) {
      s.innerHTML = `<div class="board"><h2>You made the board</h2></div><p>Enter your initials.</p><div id="name">${this.name.map((c, i) => `<button class="${i === this.slot ? 'sel' : ''}">${c}</button>`).join('')}</div><p class="hint">${this.input.device === 'pad' ? 'Stick up and down to change, A to confirm each letter.' : this.input.device === 'touch' ? 'Tap a letter to change it.' : 'Type three letters, then press Enter.'}</p><button class="go" style="font-size:1.9rem">Save</button>`;
      s.querySelectorAll<HTMLButtonElement>('#name button').forEach((b, i) => (b.onclick = () => { if (this.slot === i) this.spin(1); this.slot = i; this.side(true, g); }));
      (s.querySelector('.go') as HTMLElement).onclick = () => this.input.push('saveName' as any);
    } else {
      const rows = loadBoard(this.settings), mine = me && rows.find((r) => r.at === me.at);
      s.innerHTML = rows.length ? `<div class="board">${this.boardHtml(rows, mine)}</div>` : `<div class="board"><h2>Course total ${COURSE_TOTAL}</h2></div><p>Start with the gate. It is straight ahead and worth 50 points.</p>`;
    }
  }
  spin(d: number) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'; this.name[this.slot] = A[(A.indexOf(this.name[this.slot]) + d + 26) % 26]; }
  save(g: Game) { const e: Entry = { name: this.name.join(''), score: g.score, time: Math.round(g.elapsed), at: Date.now() }; saveEntry(this.settings, e); this.side(false, g, e); }
  hideResults() { this.show('results', false); }

  // -- in the water ---------------------------------------------------------------

  popup(big: string, small: string, bad = false) {
    const e = $(`<div class="${bad ? 'bad' : ''}"><div class="t num">${big}</div><small>${small}</small></div>`);
    this.show('toast', false);
    this.el.pop.replaceChildren(e); setTimeout(() => e.remove(), 1900);
    if (!bad) { const s = this.el.score.firstElementChild; s.classList.remove('bump'); void (s as HTMLElement).offsetWidth; s.classList.add('bump'); }
  }

  hud(on: boolean, g: Game, cam: THREE.PerspectiveCamera, coach: Coach | null, dt: number, pipLabel: string | null) {
    this.show('hud', on);
    this.instructions();
    this.show('touch', on && this.input.device === 'touch');
    document.body.classList.toggle('touching', this.input.device === 'touch');
    if (this.toastT > 0 && (this.toastT -= dt) <= 0) this.show('toast', false);
    if (!on) return;
    const d = this.input.device, e = this.el, sub = g.world.sub;
    this.set('clock', fmt(Math.ceil(g.remaining)), (v) => (e.clock.firstElementChild.textContent = v));
    this.set('clk2', g.bonusEligible ? `bonus +${Math.round((g.remaining / 60) * 100)}` : 'remaining', (v) => (e.clock.lastElementChild.textContent = v));
    this.set('low', String(g.remaining < 30), (v) => e.clock.classList.toggle('low', v === 'true'));
    this.shown += (g.score - this.shown) * Math.min(1, dt * 9); if (Math.abs(g.score - this.shown) < 1) this.shown = g.score;
    this.set('score', String(Math.round(this.shown)), (v) => (e.score.firstElementChild.textContent = v));
    const next = g.nextTask();
    TASKS.forEach((t, i) => {
      const n = t.parts.map((p) => (g.done.has(p) ? 1 : 0));
      this.set('t' + i, n.join('') + (next === t.id), () => {
        this.taskEls[i].className = g.taskDone(t.id) ? 'done' : next === t.id ? 'now' : '';
        this.taskEls[i].querySelectorAll('s').forEach((s, k) => s.classList.toggle('on', !!n[k]));
      });
    });
    this.set('depth', Math.max(0, -sub.pos.z).toFixed(1), (v) => (e.gauge.querySelector('[data-k=depth]').textContent = v));
    this.set('auto', String(g.autopose), (v) => (e.gauge.querySelector('[data-k=unit]').textContent = v === 'true' ? 'metres, automatic' : 'metres deep'));
    this.set('gear', GEARS[g.gear].name, (v) => { const n = v[0] + v.slice(1).toLowerCase(); e.gauge.querySelector('[data-k=gear]').textContent = `${n} speed`; e.gauge.querySelectorAll('#gears i').forEach((x, i) => x.classList.toggle('on', i <= g.gear)); });
    const hot = { marker: !!g.drop && g.drop.bin >= 0 && g.marker.ready && !g.held, torpedo: !!g.aim?.on && g.torpedo.ready, grip: !!g.target || !!g.held };
    const cool = { marker: g.marker.ready ? 1 : 1 - g.marker.cool / 1.5, torpedo: g.torpedo.ready ? 1 : 1 - g.torpedo.cool / 1.35, grip: 1 };
    e.pay.querySelectorAll('button').forEach((b) => {
      const a = b.dataset.a as 'marker';
      this.set('pg' + a, d, () => (b.querySelector('.g').innerHTML = glyph(d, a)));
      this.set('ps' + a, `${hot[a] ? 'hot' : ''} ${cool[a] < 1 ? 'cool' : ''}`, (v) => (b.className = v));
      this.set('pc' + a, cool[a].toFixed(2), (v) => ((b.querySelector('i') as HTMLElement).style.transform = `scaleX(${v})`));
    });
    this.show('coach', !!coach);
    if (coach) this.set('coach', (coach.hot ? '1' : '0') + (coach.key ? glyph(d, coach.key) : '') + coach.text, () => { e.coach.innerHTML = (coach.key ? glyph(d, coach.key) : '') + coach.text; e.coach.classList.toggle('hot', !!coach.hot); });
    this.show('fin', this.input.finishing > 0.02);
    if (this.input.finishing > 0) (e.fin.firstElementChild as HTMLElement).style.transform = `scaleX(${this.input.finishing})`;
    this.show('pip', !!pipLabel);
    if (pipLabel) this.set('pipl', pipLabel, (v) => (e.pip.querySelector('span').textContent = v));
    this.waypoint(g, cam, g.rules.guides ? next : null, !!coach);
    if ((this.sonarT += dt) > 0.05) { this.sonarT = 0; this.sonar(g, next); }
  }

  static place(g: Game, t: Task): THREE.Vector3 {
    const L = g.layout, c = g.world.course;
    if (t === 'gate') return new THREE.Vector3(...c.gateCentre(1));
    if (t === 'slalom') { const row = [0, 1, 2].find((r) => !g.done.has(`slalom_${r}`)) ?? 0, p = L.poles[row * 3 + 1]; return new THREE.Vector3(p.x, p.y, -0.4); }
    if (t === 'bins') { const i = BINS.boxes.findIndex((b) => !g.done.has(`bins_${b.name}`)); return new THREE.Vector3(...c.binCentre(Math.max(0, i))); }
    if (t === 'torpedo') return new THREE.Vector3(...toWorld(L.torpedo, 0, 0, 1.15));
    return new THREE.Vector3(L.octagon.x, L.octagon.y, -2.6);
  }

  private waypoint(g: Game, cam: THREE.PerspectiveCamera, next: Task | null, coached: boolean) {
    const p = next && UI.place(g, next), dist = p ? p.distanceTo(g.world.sub.pos) : 0;
    const on = !!p && !coached;
    this.show('way', on);
    if (!on) return;
    const v = p.clone().add(new THREE.Vector3(0, 0, 0.22)).project(cam), behind = v.z > 1;
    let x = behind ? -v.x : v.x, y = behind ? -0.4 : v.y;
    if (behind) { x = Math.sign(x || 1) * 0.86; }
    x = Math.max(-0.86, Math.min(0.86, x)); y = Math.max(-0.3, Math.min(Math.abs(x) > 0.5 ? 0.2 : 0.5, y));
    this.el.way.style.transform = `translate(${((x + 1) / 2) * innerWidth}px, ${((1 - y) / 2) * innerHeight}px)`;
    this.set('wayn', TASKS.find((t) => t.id === next).name, (s) => (this.el.way.querySelector('.t').textContent = s));
    this.set('wayd', `${dist.toFixed(0)} m`, (s) => (this.el.way.querySelector('small').textContent = s));
    const a = behind || Math.abs(v.x) > 0.86 ? (x > 0 ? -90 : 90) : 0;
    this.set('waya', String(a), (s) => ((this.el.way.querySelector('svg') as any).style.transform = `rotate(${s}deg)`));
  }

  /** Top-down pool map, start wall at the bottom. */
  private sonar(g: Game, next: Task | null) {
    const c = this.el.sonar as HTMLCanvasElement, S = Math.round(c.clientWidth * Math.min(2, devicePixelRatio || 1));
    if (!S) return;
    if (c.width !== S) c.width = c.height = S;
    const x = c.getContext('2d'), k = (S * 0.94) / 24.8, o = S * 0.03, t = U.uTime.value;
    const P = (wx: number, wy: number) => [o + (POOL.y1 - wy) * k, S - o - (wx - POOL.x0) * k] as const;
    x.clearRect(0, 0, S, S);
    x.fillStyle = 'rgba(3,32,44,0.55)'; x.fillRect(0, 0, S, S);
    x.strokeStyle = 'rgba(244,248,244,0.8)'; x.lineWidth = S * 0.011; x.strokeRect(o * 0.5, o * 0.5, S - o, S - o);
    const col = (id: Task) => (g.taskDone(id) ? '#22e58f' : id === next ? '#ff5d14' : '#b9d3d6'), L = g.layout;
    x.lineCap = 'round';
    const line = (a: readonly number[], b: readonly number[], w: number) => { x.lineWidth = w; x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke(); };
    const at = (p: typeof L.gate, lx: number, ly: number) => { const q = toWorld(p, lx, ly, 0); return P(q[0], q[1]); };
    x.strokeStyle = col('gate'); line(at(L.gate, 0, -1.25), at(L.gate, 0, 1.85), S * 0.018);
    for (const p of L.poles) { x.fillStyle = g.done.has(`slalom_${p.row}`) ? '#22e58f' : p.red ? (next === 'slalom' ? '#ff5d14' : '#e88') : '#b9d3d6'; const q = P(p.x, p.y); x.beginPath(); x.arc(q[0], q[1], S * 0.011, 0, 7); x.fill(); }
    for (const b of BINS.boxes) { x.fillStyle = g.done.has(`bins_${b.name}`) ? '#22e58f' : col('bins'); const q = at(L.bins, (b.x[0] + b.x[1]) / 2, (b.y[0] + b.y[1]) / 2); x.fillRect(q[0] - S * 0.011, q[1] - S * 0.011, S * 0.022, S * 0.022); }
    x.strokeStyle = col('torpedo'); line(at(L.torpedo, 0, -0.45), at(L.torpedo, 0, 0.45), S * 0.026);
    { const q = P(L.octagon.x, L.octagon.y); x.strokeStyle = col('octagon'); x.lineWidth = S * 0.014; x.beginPath(); for (let i = 0; i < 9; i++) { const a = (i + 0.5) * Math.PI / 4; x.lineTo(q[0] + Math.cos(a) * S * 0.04, q[1] + Math.sin(a) * S * 0.04); } x.stroke(); }
    if (next) { const p = UI.place(g, next), q = P(p.x, p.y), f = (t * 0.7) % 1; x.strokeStyle = `rgba(255,93,20,${1 - f})`; x.lineWidth = S * 0.01; x.beginPath(); x.arc(q[0], q[1], S * (0.03 + f * 0.07), 0, 7); x.stroke(); }
    const s = g.world.sub, q = P(s.pos.x, s.pos.y), w = s.current;
    if (w.lengthSq() > 1e-4) {                                     // which way the current pushes
      x.save(); x.translate(S * 0.14, S * 0.14); x.rotate(Math.atan2(-w.x, -w.y)); x.strokeStyle = '#ffc23d'; x.lineJoin = 'round';
      const n = S * 0.012 * Math.sin(t * 4);
      line([-S * 0.07 + n, 0], [S * 0.07 + n, 0], S * 0.02); x.beginPath(); x.moveTo(S * 0.03 + n, -S * 0.04); x.lineTo(S * 0.07 + n, 0); x.lineTo(S * 0.03 + n, S * 0.04); x.stroke(); x.restore();
    }
    x.save(); x.translate(q[0], q[1]); x.rotate(-s.yaw);
    x.fillStyle = 'rgba(244,248,244,0.16)'; x.beginPath(); x.moveTo(0, 0); x.arc(0, 0, S * 0.2, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5); x.fill();
    x.fillStyle = '#fff'; x.beginPath(); x.moveTo(0, -S * 0.042); x.lineTo(S * 0.027, S * 0.03); x.lineTo(0, S * 0.015); x.lineTo(-S * 0.027, S * 0.03); x.fill();
    x.restore();
  }

  /** What the robot's vision sees: boxes drawn round known objects in its camera feed. */
  pipRect() { return this.el.pip.getBoundingClientRect(); }
  detections(g: Game, cam: THREE.PerspectiveCamera) {
    const c = this.el.pip.querySelector('canvas'), W = c.clientWidth * 1.5 | 0, H = c.clientHeight * 1.5 | 0;
    if (c.width !== W) { c.width = W; c.height = H; }
    const x = c.getContext('2d'), L = g.layout, v = new THREE.Vector3();
    x.clearRect(0, 0, W, H);
    x.font = `600 ${W * 0.034}px Hind`; x.lineWidth = W * 0.005; x.textBaseline = 'bottom';
    const box = (name: string, p: typeof L.gate, X: number[], Y: number[], Z: number[], colour = '#ffc23d') => {
      let a = 9, b = 9, c2 = -9, d = -9, near = 99;
      for (let i = 0; i < 8; i++) {
        const w = toWorld(p, X[i & 1], Y[(i >> 1) & 1], Z[i >> 2]); v.set(...w); near = Math.min(near, v.distanceTo(cam.position));
        v.applyMatrix4(cam.matrixWorldInverse); if (v.z > -0.12) return; v.applyMatrix4(cam.projectionMatrix);
        a = Math.min(a, v.x); c2 = Math.max(c2, v.x); b = Math.min(b, v.y); d = Math.max(d, v.y);
      }
      if (c2 < -0.95 || a > 0.95 || d < -0.95 || b > 0.95 || near > 8.5 || c2 - a < 0.035) return;
      const x0 = Math.max(0.01, (a + 1) / 2) * W, x1 = Math.min(0.99, (c2 + 1) / 2) * W, y0 = Math.max(0.01, (1 - d) / 2) * H, y1 = Math.min(0.99, (1 - b) / 2) * H;
      const conf = Math.min(0.99, 0.99 - near * 0.035 + 0.012 * Math.sin(U.uTime.value * 3 + X[0] * 9 + Y[0] * 5));
      x.strokeStyle = colour; x.strokeRect(x0, y0, x1 - x0, y1 - y0);
      const s = `${name} ${Math.round(conf * 100)}%`, w = x.measureText(s).width + W * 0.02, ty = y0 < H * 0.075 ? y0 + H * 0.085 : y0;
      x.fillStyle = colour; x.fillRect(x0 - W * 0.0025, ty - H * 0.08, w, H * 0.08); x.fillStyle = '#03202c'; x.fillText(s, x0 + W * 0.008, ty - H * 0.003);
    };
    box('gate', L.gate, [-0.05, 0.05], [-1.26, 1.86], [-1.21, 0.37]);
    for (const p of L.poles) box(p.red ? 'red pole' : 'white pole', { x: p.x, y: p.y, z: p.z, yaw: 0 }, [-0.04, 0.04], [-0.04, 0.04], [0, 0.9], p.red ? '#ff7a5c' : '#f4f8f4');
    BINS.boxes.forEach((b, i) => box(i === 1 || i === 2 ? 'blood bin' : 'fire bin', { ...L.bins, z: L.bins.z + BINS.dz }, b.x, b.y, b.z, g.done.has(`bins_${b.name}`) ? '#22e58f' : '#ffc23d'));
    const o = v.copy(cam.position).distanceTo(new THREE.Vector3(L.torpedo.x, L.torpedo.y, L.torpedo.z)) < 3.2;
    if (!o) box('target board', { ...L.torpedo, z: L.torpedo.z + BOARD.dz }, [-0.03, 0.03], [-0.37, 0.37], [-0.55, 0.55]);
    else for (const h of BOARD.holes) box('hole', { ...L.torpedo, z: L.torpedo.z + BOARD.dz }, [-0.02, 0.02], h.y, h.z, g.done.has(`torpedo_${h.name}`) ? '#22e58f' : '#ffc23d');
    for (const p of g.world.course.pickups) box(p.name === 'bandaid' ? 'plaster' : p.name, { x: p.pos.x, y: p.pos.y, z: p.pos.z, yaw: p.yaw }, [-0.065, 0.065], [-0.065, 0.065], [-p.h / 2, p.h / 2], p.state === 'done' ? '#22e58f' : '#ffc23d');
    if (g.held) for (const p of OCTAGON.pads) box('tray', { ...L.octagon, z: L.octagon.z + OCTAGON.dz }, p.x, p.y, [-0.03, p.z], '#ff7a3c');
  }

  private bindTouch() {
    const t = this.el.touch, inp = this.input;
    const stick = (el: HTMLElement, f: (x: number, y: number) => void) => {
      const knob = el.firstElementChild as HTMLElement; let id = -1;
      const move = (e: PointerEvent) => {
        if (e.pointerId !== id) return;
        const r = el.getBoundingClientRect(), R = r.width / 2; let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R; const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
        knob.style.transform = `translate(${x * R * 0.62}px, ${y * R * 0.62}px)`; f(x, y);
      };
      const end = (e: PointerEvent) => { if (e.pointerId === id) { id = -1; knob.style.transform = ''; f(0, 0); } };
      el.addEventListener('pointerdown', (e) => { id = e.pointerId; el.setPointerCapture(id); move(e); });
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    };
    stick(t.querySelector('.l'), (x, y) => { inp.touch.lx = x; inp.touch.ly = y; });
    stick(t.querySelector('.r'), (x, y) => { inp.touch.rx = x; inp.touch.ry = y; });
    (t.querySelector('.act') as HTMLElement).onpointerdown = () => inp.push('smart');
    t.querySelectorAll<HTMLElement>('.mini button').forEach((b) => (b.onclick = () => inp.push(b.dataset.a as any)));
  }
}
