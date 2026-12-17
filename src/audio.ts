/** All sound is synthesised, so there are no audio files to ship or license. */
export class Sound {
  muted = false;
  private ctx: AudioContext | null = null;
  private out: GainNode; private wet: GainNode; private noise: AudioBuffer;
  private hum: { g: GainNode; a: OscillatorNode; b: OscillatorNode; f: BiquadFilterNode; n: GainNode } | null = null;
  private bed: GainNode; private air: GainNode; private padG: GainNode; private nextBubble = 0; private nextNote = 0; private step = 0;

  /** Browsers only allow audio after a key or click, so this is called from the first one. */
  wake() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try { this.ctx = new AudioContext(); } catch { return; }
    const c = this.ctx;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    this.out = c.createGain(); this.out.gain.value = this.muted ? 0 : 0.85; this.out.connect(comp).connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 3, c.sampleRate);
    const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // A pool-hall sort of reverb.
    const ir = c.createBuffer(2, c.sampleRate * 2.6, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const x = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < x.length; i++) { const t = i / x.length; lp += ((Math.random() * 2 - 1) - lp) * (0.5 - t * 0.42); x[i] = lp * Math.pow(1 - t, 3.2); } }
    const rev = c.createConvolver(); rev.buffer = ir; this.wet = c.createGain(); this.wet.gain.value = 0.55; this.wet.connect(rev).connect(this.out);
    // underwater bed
    const bed = c.createBufferSource(); bed.buffer = this.noise; bed.loop = true;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 260; f.Q.value = 0.6;
    const lfo = c.createOscillator(), la = c.createGain(); lfo.frequency.value = 0.09; la.gain.value = 90; lfo.connect(la).connect(f.frequency); lfo.start();
    this.bed = c.createGain(); this.bed.gain.value = 0; bed.connect(f).connect(this.bed).connect(this.out); bed.start();
    const wind = c.createBufferSource(), wf = c.createBiquadFilter(); wind.buffer = this.noise; wind.loop = true; wf.type = 'bandpass'; wf.frequency.value = 520; wf.Q.value = 0.4;
    this.air = c.createGain(); this.air.gain.value = 0; wind.connect(wf).connect(this.air).connect(this.out); wind.start();
    this.padG = c.createGain(); this.padG.gain.value = 0.16; this.padG.connect(this.out); this.padG.connect(this.wet);
    // thrusters
    const g = c.createGain(); g.gain.value = 0;
    const a = c.createOscillator(), b = c.createOscillator(), hf = c.createBiquadFilter(), n = c.createGain(), ns = c.createBufferSource(), nf = c.createBiquadFilter();
    a.type = 'sawtooth'; b.type = 'triangle'; hf.type = 'lowpass'; hf.frequency.value = 500; nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 0.7;
    ns.buffer = this.noise; ns.loop = true; ns.connect(nf).connect(n).connect(g); n.gain.value = 0.5;
    a.connect(hf); b.connect(hf); hf.connect(g).connect(this.out); a.start(); b.start(); ns.start();
    this.hum = { g, a, b, f: hf, n };
  }

  setMuted(m: boolean) { this.muted = m; if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 0.85, this.ctx.currentTime, 0.04); }

  private tone(freq: number, o: { at?: number; dur?: number; vol?: number; type?: OscillatorType; to?: number; wet?: number; attack?: number } = {}) {
    if (!this.ctx) return;
    const { at = 0, dur = 0.3, vol = 0.2, type = 'sine', to, wet = 0.5, attack = 0.005 } = o, c = this.ctx, t = c.currentTime + at;
    const s = c.createOscillator(), g = c.createGain(); s.type = type; s.frequency.setValueAtTime(freq, t);
    if (to) s.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    s.connect(g); g.connect(this.out); if (wet) { const w = this.ctx.createGain(); w.gain.value = wet; g.connect(w).connect(this.wet); }
    s.start(t); s.stop(t + dur + 0.05);
  }
  private hiss(o: { at?: number; dur: number; vol: number; from: number; to: number; q?: number; type?: BiquadFilterType; attack?: number }) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime + (o.at ?? 0), s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise; f.type = o.type ?? 'bandpass'; f.Q.value = o.q ?? 0.8; f.frequency.setValueAtTime(o.from, t); f.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(o.vol, t + (o.attack ?? 0.01)); g.gain.exponentialRampToValueAtTime(0.0004, t + o.dur);
    s.connect(f).connect(g); g.connect(this.out); g.connect(this.wet); s.start(t, Math.random()); s.stop(t + o.dur + 0.05);
  }
  private bell(f: number, at = 0, vol = 0.2) { this.tone(f, { at, dur: 1.3, vol }); this.tone(f * 2.01, { at, dur: 0.7, vol: vol * 0.45 }); this.tone(f * 3.98, { at, dur: 0.25, vol: vol * 0.22 }); }

  /** 0 under water, 1 in the open air: the muffled bed gives way to outdoors. */
  private open = 0;
  depth(up: number, dt: number) {
    if (!this.ctx) return;
    this.open += (up - this.open) * Math.min(1, dt * 6);
    const t = this.ctx.currentTime;
    this.bed.gain.setTargetAtTime(0.30 * (1 - this.open * 0.8), t, 0.05); this.air.gain.setTargetAtTime(this.open * 0.055, t, 0.05); this.wet.gain.setTargetAtTime(0.55 - this.open * 0.4, t, 0.05);
    if (this.open > 0.7 && Math.random() < dt * 0.55) { const f = 2300 + Math.random() * 1700, n = 2 + Math.floor(Math.random() * 4); for (let i = 0; i < n; i++) this.tone(f * (1 + Math.random() * 0.12), { at: i * 0.11, dur: 0.07, vol: 0.011, to: f * (1.15 + Math.random() * 0.3), wet: 0.5 }); }
  }
  breach(v: number, up: boolean) { this.hiss({ dur: 0.5 + v * 0.5, vol: 0.18 + v * 0.35, from: up ? 2600 : 1600, to: 320, q: 0.4 }); if (!up) this.tone(110, { dur: 0.25, vol: 0.12 * v, to: 48 }); }

  /** Called every frame: engine note, stray bubbles, and a slow pentatonic bed. */
  update(t: number, power: number, calm: boolean) {
    if (!this.ctx || !this.hum) return;
    const n = this.ctx.currentTime, h = this.hum, p = Math.min(1, power);
    h.g.gain.setTargetAtTime(0.012 + p * 0.10, n, 0.08); h.a.frequency.setTargetAtTime(46 + p * 92, n, 0.1); h.b.frequency.setTargetAtTime(93.5 + p * 187, n, 0.1);
    h.f.frequency.setTargetAtTime(180 + p * 620, n, 0.1); h.n.gain.setTargetAtTime(0.15 + p * 0.8, n, 0.1);
    if (t > this.nextBubble) { this.nextBubble = t + 0.25 + Math.random() * (p > 0.4 ? 0.5 : 2.2); const f = 320 + Math.random() * 700; this.tone(f, { dur: 0.06 + Math.random() * 0.07, vol: 0.018, to: f * 1.9, wet: 0.8 }); }
    if (t > this.nextNote) {
      const scale = [0, 2, 4, 7, 9], chord = [0, -5, -3, -8][Math.floor(this.step / 8) % 4], r = 220 * Math.pow(2, chord / 12);
      if (this.step % 8 === 0) for (const k of [0.5, 0.75, 1]) this.voice(r * k, 6.4, 0.10);
      if (Math.random() < (calm ? 0.62 : 0.42)) this.voice(r * 2 * Math.pow(2, (scale[Math.floor(Math.random() * 5)] + (Math.random() < 0.3 ? 12 : 0)) / 12), 1.9, 0.05);
      this.step++; this.nextNote = t + 0.72;
    }
  }
  private voice(f: number, dur: number, vol: number) {
    const c = this.ctx, t = c.currentTime, s = c.createOscillator(), g = c.createGain(); s.type = 'triangle'; s.frequency.value = f; s.detune.value = Math.random() * 8 - 4;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + dur * 0.3); g.gain.linearRampToValueAtTime(0, t + dur); s.connect(g).connect(this.padG); s.start(t); s.stop(t + dur + 0.1);
  }

  score(n: number, big: boolean) { const base = 523.25 * Math.pow(2, [0, 2, 4, 7, 9, 12][Math.min(5, n)] / 12); [1, 1.25, 1.5, 2].forEach((k, i) => this.bell(base * k, i * 0.075, 0.17)); if (big) [2, 2.5, 3, 4].forEach((k, i) => this.bell(base * k, 0.34 + i * 0.09, 0.13)); }
  fanfare() { [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => this.bell(392 * Math.pow(2, s / 12), i * 0.11, 0.19)); }
  penalty() { this.tone(196, { dur: 0.32, vol: 0.2, type: 'square', to: 98, wet: 0.2 }); }
  bump(v: number) { this.tone(120, { dur: 0.16, vol: Math.min(0.5, 0.15 + v * 0.5), to: 48 }); this.hiss({ dur: 0.1, vol: 0.1, from: 900, to: 200 }); }
  fire() { this.hiss({ dur: 0.75, vol: 0.5, from: 2400, to: 240, q: 0.6 }); this.tone(240, { dur: 0.22, vol: 0.28, to: 60 }); }
  drop() { this.tone(420, { dur: 0.14, vol: 0.2, to: 820 }); this.tone(300, { at: 0.07, dur: 0.16, vol: 0.14, to: 640 }); }
  clang() { [523, 1210, 1893].forEach((f, i) => this.tone(f, { dur: 0.5 - i * 0.1, vol: 0.10 / (i + 1), type: 'triangle' })); }
  servo(close: boolean) { this.tone(close ? 190 : 300, { dur: 0.22, vol: 0.06, type: 'sawtooth', to: close ? 300 : 180, wet: 0.2 }); }
  grab() { this.servo(true); this.bell(659, 0.14, 0.12); this.bell(988, 0.2, 0.1); }
  ready() { this.tone(880, { dur: 0.06, vol: 0.05 }); }
  ui(up = false) { this.tone(up ? 740 : 560, { dur: 0.07, vol: 0.09, wet: 0.25 }); }
  tick(last = false) { this.bell(last ? 1046 : 523, 0, 0.16); }
  splash() { this.hiss({ dur: 1.5, vol: 0.9, from: 3800, to: 280, q: 0.35, attack: 0.004 }); this.hiss({ at: 0.04, dur: 0.6, vol: 0.5, from: 420, to: 90, type: 'lowpass' }); this.tone(95, { dur: 0.4, vol: 0.45, to: 36 }); for (let i = 0; i < 16; i++) { const f = 260 + Math.random() * 900; this.tone(f, { at: 0.25 + Math.random() * 1.2, dur: 0.07, vol: 0.05, to: f * 1.9 }); } }
  ping() { this.tone(1320, { dur: 0.9, vol: 0.05, wet: 1 }); }
}
