import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { POOL, U } from './uniforms';

const BODIES = 8, JETS = 8, C = 1.05, STEP = 1 / 120;
const W = POOL.x1 - POOL.x0, D = POOL.y1 - POOL.y0;

/**
 * Live waves on top of the background chop. A height field covering the whole
 * pool, stepped on the GPU: bodies push water by the volume they displace,
 * thrusters churn it, and the walls reflect what arrives.
 *
 * Texture channels: height (m), vertical velocity, foam, and how strongly the
 * surface is focusing sunlight, which the caustics pick up.
 */
export class Ripples {
  private a: THREE.WebGLRenderTarget; private b: THREE.WebGLRenderTarget;
  private quad: FullScreenQuad; private mat: THREE.ShaderMaterial;
  private acc = 0; private used = 0; private jets = 0; private calm = 99;

  constructor(size = 1024) {
    const rt = () => new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.a = rt(); this.b = rt();
    const dx = W / size, v4 = () => new THREE.Vector4(0, 0, -99, 0.001);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tPrev: { value: null }, uPx: { value: 1 / size }, uDx: { value: dx }, uK: { value: (C * STEP / dx) ** 2 }, uTime: U.uTime,
        uNew: { value: Array.from({ length: BODIES }, v4) }, uOld: { value: Array.from({ length: BODIES }, v4) },
        uJet: { value: Array.from({ length: JETS }, () => new THREE.Vector4()) }, uSplash: { value: new THREE.Vector4() },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        varying vec2 vUv; uniform sampler2D tPrev; uniform float uPx, uK, uDx, uTime;
        uniform vec4 uNew[${BODIES}], uOld[${BODIES}], uJet[${JETS}], uSplash;
        // How much of a vertical line through p is inside this ball and under water.
        float chord(vec4 s, vec2 p) {
          vec2 d = p - s.xy; float q = 1.0 - dot(d, d) / (s.w * s.w); if (q <= 0.0) return 0.0;
          float h = s.w * q; float top = min(s.z + h, 0.0), bot = min(s.z - h, 0.0);
          return (top - bot) * exp(2.6 * min(s.z + s.w, 0.0));
        }
        float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        void main() {
          vec2 p = vec2(${POOL.x0}, ${POOL.y0}) + vUv * vec2(${W}, ${D});
          vec4 s = texture2D(tPrev, vUv);
          float l = texture2D(tPrev, vUv - vec2(uPx, 0)).r, r = texture2D(tPrev, vUv + vec2(uPx, 0)).r;
          float b = texture2D(tPrev, vUv - vec2(0, uPx)).r, t = texture2D(tPrev, vUv + vec2(0, uPx)).r;
          float lap = l + r + b + t - 4.0 * s.r;
          float v = (s.g + lap * uK) * 0.9968, h = (s.r + v) * 0.9996, push = 0.0, foam = 0.0;
          for (int i = 0; i < ${BODIES}; i++) push += chord(uOld[i], p) - chord(uNew[i], p);
          h += clamp(push, -0.03, 0.03) * 0.20;
          foam += smoothstep(0.004, 0.022, abs(push)) * 0.045;
          for (int i = 0; i < ${JETS}; i++) {
            if (uJet[i].w <= 0.0) continue;
            float g = exp(-dot(p - uJet[i].xy, p - uJet[i].xy) / (uJet[i].z * uJet[i].z));
            float n = h21(floor(p * 17.0) + floor(uTime * 30.0)) - 0.5;
            v += n * g * uJet[i].w * 0.0007; foam += g * uJet[i].w * 0.020 * step(0.0, n);
          }
          if (uSplash.w > 0.0) {
            float d = length(p - uSplash.xy) / uSplash.z;
            h += uSplash.w * (exp(-d * d * 3.0) * -0.10 + exp(-(d - 1.0) * (d - 1.0) * 9.0) * 0.05);
            foam += exp(-d * d * 1.3) * uSplash.w;
          }
          // Foam spreads a little and dies away.
          float around = (texture2D(tPrev, vUv + vec2(uPx, uPx) * 1.5).b + texture2D(tPrev, vUv - vec2(uPx, uPx) * 1.5).b + texture2D(tPrev, vUv + vec2(uPx, -uPx) * 1.5).b + texture2D(tPrev, vUv - vec2(uPx, -uPx) * 1.5).b) * 0.25;
          foam = clamp(mix(s.b, around, 0.12) * 0.9925 + foam, 0.0, 1.0);
          float wide = texture2D(tPrev, vUv - vec2(uPx * 2.0, 0)).r + texture2D(tPrev, vUv + vec2(uPx * 2.0, 0)).r + texture2D(tPrev, vUv - vec2(0, uPx * 2.0)).r + texture2D(tPrev, vUv + vec2(0, uPx * 2.0)).r - 4.0 * h;
          gl_FragColor = vec4(clamp(h, -0.3, 0.3), v, foam, clamp(-wide / (uDx * uDx * 4.0) * 0.55, -0.8, 3.5));
        }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.mat);
    U.uRip.value = this.a.texture; U.uRipPx.value = 1 / size;
  }

  dispose() { this.a.dispose(); this.b.dispose(); this.quad.dispose(); this.mat.dispose(); }

  /** Tell the water where a body is this frame. Call for each, every frame, in the same order. */
  body(x: number, y: number, z: number, r: number) {
    if (this.used >= BODIES) return;
    const n = this.mat.uniforms.uNew.value[this.used++] as THREE.Vector4;
    if (z - r < 0.9 && z + r > -1.1) this.calm = 0;
    n.set(x, y, z, r);
  }
  jet(x: number, y: number, radius: number, power: number) { if (this.jets < JETS && power > 0.02) { this.mat.uniforms.uJet.value[this.jets++].set(x, y, radius, Math.min(1.5, power)); this.calm = 0; } }
  splash(x: number, y: number, radius: number, power: number) { this.mat.uniforms.uSplash.value.set(x, y, radius, power); this.calm = 0; }

  clear(renderer: THREE.WebGLRenderer) {
    renderer.setClearColor(0, 0);
    for (const t of [this.a, this.b]) { renderer.setRenderTarget(t); renderer.clear(true, false, false); }
    for (const v of this.mat.uniforms.uOld.value) v.set(0, 0, -99, 0.001);
  }

  update(renderer: THREE.WebGLRenderer, dt: number) {
    const u = this.mat.uniforms, now = u.uNew.value as THREE.Vector4[], old = u.uOld.value as THREE.Vector4[];
    for (let i = this.used; i < BODIES; i++) now[i].set(0, 0, -99, 0.001);
    for (let i = this.jets; i < JETS; i++) u.uJet.value[i].w = 0;
    this.used = this.jets = 0;
    // A body that has just appeared or been moved elsewhere has not swept the water in between.
    now.forEach((n, i) => { if (Math.hypot(n.x - old[i].x, n.y - old[i].y, n.z - old[i].z) > 0.6) old[i].copy(n); });
    this.calm += dt;
    if (this.calm > 14) { now.forEach((n, i) => old[i].copy(n)); return; }        // long since flat: skip the work
    this.acc = Math.min(this.acc + dt, 0.05);
    const n = Math.floor(this.acc / STEP);
    if (!n) return;
    this.acc -= n * STEP;
    const target = now.map((v) => v.clone()), start = old.map((v) => v.clone());
    for (let k = 0; k < n; k++) {
      now.forEach((v, i) => v.lerpVectors(start[i], target[i], (k + 1) / n));
      u.tPrev.value = this.a.texture;
      renderer.setRenderTarget(this.b);
      this.quad.render(renderer);
      [this.a, this.b] = [this.b, this.a];
      now.forEach((v, i) => old[i].copy(v));
      u.uSplash.value.w = 0;
    }
    U.uRip.value = this.a.texture;
  }
}
