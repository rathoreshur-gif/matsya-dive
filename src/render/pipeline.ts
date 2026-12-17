import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { Ripples } from './ripples';
import { Surface } from './surface';
import { pick, POOL, U, WATER_GLSL, WATER_UNIFORMS } from './uniforms';
import { Caustics, WaterField } from './water';

export interface Quality {
  name: string; scale: number; msaa: number; reflect: number; volume: number; steps: number;
  shadow: number; caustic: number; grid: number; ripple: number; surface: number; plants: number;
}
export const QUALITY: Quality[] = [
  { name: 'Low',    scale: 0.66, msaa: 0, reflect: 0.25, volume: 0.34, steps: 9,  shadow: 1536, caustic: 768,  grid: 240, ripple: 512, surface: 200, plants: 0.25 },
  { name: 'Medium', scale: 0.85, msaa: 2, reflect: 0.35, volume: 0.5,  steps: 13, shadow: 2048, caustic: 1024, grid: 420, ripple: 768, surface: 300, plants: 0.7 },
  { name: 'High',   scale: 1.0,  msaa: 4, reflect: 0.5,  volume: 0.5,  steps: 20, shadow: 4096, caustic: 2048, grid: 680, ripple: 1024, surface: 420, plants: 1 },
  { name: 'Ultra',  scale: 1.25, msaa: 4, reflect: 0.6,  volume: 0.5,  steps: 28, shadow: 4096, caustic: 2048, grid: 840, ripple: 1024, surface: 560, plants: 1 },
];

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const pass = (fragmentShader: string, uniforms: Record<string, any>, defines: Record<string, any> = {}) =>
  new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false });

const RECON = /* glsl */`
uniform sampler2D uDepth, uWave, uRip; uniform mat4 uInvVP; uniform vec3 uCam, uCamF; uniform float uLens, uTile;
vec3 worldAt(vec2 uv) { vec4 q = uInvVP * vec4(vec3(uv, texture2D(uDepth, uv).x) * 2.0 - 1.0, 1.0); return q.xyz / q.w; }
// How far below the water this pixel's patch of lens is. Negative means it is out in the air.
float sunk(vec3 ro, vec3 rd) {
  if (abs(ro.z) > 0.7) return -ro.z;
  vec3 p = ro + rd * uLens / max(dot(rd, uCamF), 0.2);
  if (p.x < -0.9 || p.x > 23.9 || abs(p.y) > 12.4) return -1.0;
  return texture2D(uWave, p.xy / uTile).x + texture2D(uRip, (p.xy - vec2(-0.9, -12.4)) / 24.8).x - p.z;
}
// The stretch of a view ray that this view has to look through water for. The
// surface itself is opaque in the depth buffer and shades whatever lies beyond it.
vec2 wet(vec3 ro, vec3 rd, float L) { return sunk(ro, rd) > 0.0 ? vec2(0.0, L) : vec2(0.0); }`;

/** Renders the whole scene: shadows, mirror, main view, water volume, post. */
export class Pipeline {
  q: Quality;
  readonly field = new WaterField();
  caustics: Caustics;
  ripples: Ripples;
  readonly surface = new Surface();
  /** Things only visible under water, skipped when mirroring the world above. */
  readonly underOnly: THREE.Object3D[] = [];
  readonly airSun = new THREE.DirectionalLight(0xffffff, 1);
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  /** Drawn over the fogged image with their own depth test: bubbles, beams, guides. */
  readonly fx = new THREE.Scene();
  readonly aboveOnly = new THREE.Group();
  exposure = 1; dof = 0; focus = 3; flash = 0; wet = 0; saturation = 1.16; blur = 0;
  onQuality: (q: Quality) => void = () => {};
  pip: { rect: DOMRect; cam: THREE.PerspectiveCamera } | null = null;

  private main: THREE.WebGLRenderTarget; private refl: THREE.WebGLRenderTarget; private refr: THREE.WebGLRenderTarget; private air: THREE.WebGLRenderTarget; private smallRefr: THREE.WebGLRenderTarget;
  private vol: THREE.WebGLRenderTarget; private volB: THREE.WebGLRenderTarget; private hdr: THREE.WebGLRenderTarget; private hdrB: THREE.WebGLRenderTarget;
  private small: THREE.WebGLRenderTarget; private smallHdr: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private fsq = new FullScreenQuad();
  private mirror = new THREE.PerspectiveCamera();
  private mVol: THREE.ShaderMaterial; private mBlur: THREE.ShaderMaterial; private mComp: THREE.ShaderMaterial; private mSimple: THREE.ShaderMaterial;
  private mDown: THREE.ShaderMaterial; private mUp: THREE.ShaderMaterial; private mFinal: THREE.ShaderMaterial; private mDof: THREE.ShaderMaterial; private mPip: THREE.ShaderMaterial;
  private size = new THREE.Vector2();
  readonly fxUniforms = { uDepth: { value: null as THREE.Texture }, uInvVP: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2() } };
  private frame = 0; private lastT = 0;

  constructor(readonly renderer: THREE.WebGLRenderer, readonly scene: THREE.Scene, q: Quality) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = true;
    renderer.info.autoReset = false;

    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.012; this.sun.shadow.radius = 2.2;
    const a = this.airSun; a.castShadow = true; a.shadow.autoUpdate = false;
    a.shadow.mapSize.set(4096, 4096); a.shadow.bias = -0.0005; a.shadow.normalBias = 0.02; a.shadow.radius = 2;
    scene.add(this.sun, this.sun.target, a, a.target, this.surface.mesh, this.aboveOnly);

    const common = { ...pick(...WATER_UNIFORMS, 'uExt', 'uFog') };
    const mk = () => ({ uDepth: { value: null as any }, uInvVP: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uCamF: { value: new THREE.Vector3() }, ...pick('uWave', 'uRip', 'uTile', 'uLens') });
    const recon = mk();
    this.mVol = pass(/* glsl */`
      #include <packing>
      varying vec2 vUv; ${WATER_GLSL} ${RECON.replace('uDepth, uWave, uRip;', 'uDepth, uWave;').replace('uLens, uTile;', 'uLens;')}
      uniform vec3 uExt, uFog; uniform sampler2D uShadow; uniform mat4 uShadowM; uniform vec2 uPx;
      uniform vec3 uHeadP[2], uHeadD; uniform float uHead;
      // 4x4 Bayer offsets: the 4x4 blur that follows then averages all sixteen exactly.
      float bayer(vec2 p) { ivec2 q = ivec2(p) & 3; int x = q.x ^ q.y, y = q.y;
        return (float(((x & 1) << 3) | ((y & 1) << 2) | ((x & 2)) | ((y & 2) >> 1)) + 0.5) / 16.0; }
      float lit(vec3 P) {
        vec4 s = uShadowM * vec4(P, 1.0);
        if (any(lessThan(s.xy, vec2(0.0))) || any(greaterThan(s.xy, vec2(1.0)))) return 1.0;
        return step(s.z - 0.002, unpackRGBAToDepth(texture2D(uShadow, s.xy)));
      }
      float occlusion(vec3 P, float dist, float j) {
        vec3 dx1 = worldAt(vUv + vec2(uPx.x, 0)) - P, dx2 = P - worldAt(vUv - vec2(uPx.x, 0));
        vec3 dy1 = worldAt(vUv + vec2(0, uPx.y)) - P, dy2 = P - worldAt(vUv - vec2(0, uPx.y));
        vec3 N = normalize(cross(dot(dx1, dx1) < dot(dx2, dx2) ? dx1 : dx2, dot(dy1, dy1) < dot(dy2, dy2) ? dy1 : dy2));
        float R = 0.42, occ = 0.0, px = min(R / dist * 0.85, 0.16);
        for (int i = 0; i < 11; i++) {
          float f = (float(i) + 0.5 + j * 0.8) / 11.8, a = (float(i) + j) * 2.399963;
          vec2 o = vec2(cos(a), sin(a) * uPx.y / uPx.x) * px * f;
          vec3 d = worldAt(vUv + o) - P; float l2 = dot(d, d);
          occ += max(dot(d, N) - 0.012 - dist * 0.002, 0.0) / (l2 + 0.012) * (1.0 - smoothstep(0.0, R * R, l2));
        }
        return clamp(1.0 - occ * 0.052, 0.0, 1.0);
      }
      void main() {
        vec3 P = worldAt(vUv), d = P - uCam; float L = length(d); vec3 rd = d / L;
        vec2 seg = wet(uCam, rd, min(L, 40.0));
        float j = bayer(gl_FragCoord.xy), ao = L < 30.0 ? occlusion(P, L, j) : 1.0;
        vec3 sum = vec3(0.0); float span = seg.y - seg.x;
        if (span > 0.01) {
          float mu = dot(rd, -uSunR), g = 0.62;                  // forward scattering towards the sun
          float ph = 0.22 + 0.78 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5) * 0.36;
          float prev = 0.0;
          for (int i = 0; i < STEPS; i++) {
            float f = (float(i) + j) / float(STEPS), e = (float(i) + 1.0) / float(STEPS);
            f = f * f * 0.45 + f * 0.55; e = e * e * 0.45 + e * 0.55;  // denser near the camera
            float dt = (e - prev) * span; prev = e;
            float t = seg.x + f * span; vec3 p = uCam + rd * t; float dep = max(-p.z, 0.0);
            vec2 c2 = textureLod(uCaustic, sunEntry(p), 2.2).rg;
            float c = mix(c2.g, c2.r, smoothstep(0.6, 2.4, dep));
            c = mix(1.0, c * c * 0.75 + c * 0.35, smoothstep(0.0, 0.7, dep));
            vec3 tr = exp(-uExt * (t - seg.x)) * dt;
            sum += tr * uSunCol * vec3(0.62, 0.96, 1.04) * exp(-uKd * dep / -uSunR.z) * (lit(p) * c * ph * 0.0098);
            sum += tr * uFog * uExt * mix(1.28, 0.62, smoothstep(0.0, 3.0, dep));
            for (int k = 0; k < 2; k++) {
              vec3 h = p - uHeadP[k]; float r = length(h) + 0.05;
              sum += tr * vec3(0.75, 0.92, 1.0) * uHead * smoothstep(0.90, 0.985, dot(h / r, uHeadD)) * exp(-r * 0.35) / (1.1 + r * r) * smoothstep(0.0, 0.8, r);
            }
          }
          if (uNight > 0.01) for (int i = 0; i < 10; i++) {       // closed-form glow around each lamp
            vec3 q = uLampPos[i] - uCam - rd * seg.x; float b = dot(q, rd), h = sqrt(max(dot(q, q) - b * b, 0.004));
            sum += uLampCol * vec3(0.5, 0.9, 1.0) * (atan((span - b) / h) + atan(b / h)) / h * 0.010 * exp(-uExt * max(min(b, span), 0.0) * 1.3);
          }
        }
        gl_FragColor = vec4(sum, ao);
      }`, {
      ...common, ...recon, uShadow: { value: null }, uShadowM: { value: new THREE.Matrix4() }, uPx: { value: new THREE.Vector2() },
      uHeadP: { value: [new THREE.Vector3(), new THREE.Vector3()] }, uHeadD: { value: new THREE.Vector3(1, 0, 0) }, uHead: { value: 0 },
    }, { STEPS: q.steps });

    this.mBlur = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn; uniform vec2 uPx; ${RECON}
      void main() {
        float d0 = distance(worldAt(vUv), uCam); vec4 s = vec4(0.0); float w = 0.0;
        for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
          vec2 uv = vUv + (vec2(x, y) + 0.5) * uPx;
          float k = exp(-abs(distance(worldAt(uv), uCam) - d0) / (0.08 + d0 * 0.07));
          s += texture2D(tIn, uv) * k; w += k;
        }
        gl_FragColor = w > 1e-3 ? s / w : texture2D(tIn, vUv);
      }`, { tIn: { value: null }, uPx: { value: new THREE.Vector2() }, ...recon });

    this.mComp = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tScene, tVol; uniform vec2 uVolPx; uniform vec3 uExt, uFog; uniform float uPixel; ${RECON}
      void main() {
        vec3 d = worldAt(vUv) - uCam; float L = length(d); vec2 seg = wet(uCam, d / L, L);
        vec4 v = vec4(0.0); float w = 0.0;
        vec2 base = (floor(vUv / uVolPx - 0.5) + 0.5) * uVolPx, f = (vUv - base) / uVolPx;
        for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
          vec2 uv = base + vec2(x, y) * uVolPx;
          float k = (x == 0 ? 1.0 - f.x : f.x) * (y == 0 ? 1.0 - f.y : f.y) + 0.002;
          k *= exp(-abs(distance(worldAt(uv), uCam) - L) / (0.03 + L * 0.02)) + 1e-4;
          v += texture2D(tVol, uv) * k; w += k;
        }
        v /= w;
        vec3 c = min(texture2D(tScene, vUv).rgb, 60.0) * mix(1.0, v.a, 0.85) * exp(-uExt * (seg.y - seg.x)) + v.rgb;
        // The meniscus: water climbing the lens where the surface crosses it.
        if (abs(uCam.z) < 0.6) {
          float m = sunk(uCam, d / L) / uPixel;
          c = mix(c, uFog * 0.55, 0.8 * (1.0 - smoothstep(2.0, 11.0, abs(m + 3.0))));
          c += uFog * 2.2 * (1.0 - smoothstep(0.0, 2.2, abs(m - 7.0)));
        }
        gl_FragColor = vec4(c, 1.0);
      }`, { tScene: { value: null }, tVol: { value: null }, uVolPx: { value: new THREE.Vector2() }, uPixel: { value: 1 }, ...pick('uExt', 'uFog'), ...recon });

    // Cheap analytic water for the little camera feed.
    this.mSimple = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tScene; uniform vec3 uExt, uFog; ${RECON}
      void main() {
        vec3 d = worldAt(vUv) - uCam; float L = length(d); vec2 seg = wet(uCam, d / L, L);
        vec3 a = exp(-uExt * (seg.y - seg.x));
        gl_FragColor = vec4(texture2D(tScene, vUv).rgb * a + uFog * (1.0 - a), 1.0);
      }`, { tScene: { value: null }, ...pick('uExt', 'uFog'), ...mk(), uLens: { value: 0.001 } });

    this.mDof = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn; uniform vec2 uPx; uniform float uFocus, uAmount; ${RECON}
      float coc(vec2 uv) { float d = distance(worldAt(uv), uCam); return clamp(abs(d - uFocus) / d * uAmount, 0.0, 1.0) * 15.0; }
      void main() {
        float c0 = coc(vUv); vec3 s = texture2D(tIn, vUv).rgb; float w = 1.0;
        for (int i = 1; i < 42; i++) {
          float r = sqrt(float(i) / 42.0), a = float(i) * 2.399963; vec2 o = vec2(cos(a), sin(a)) * r * 15.0;
          float c = min(coc(vUv + o * uPx), c0 * 2.2), k = smoothstep(r * 15.0 - 1.0, r * 15.0 + 1.0, c);
          s += min(texture2D(tIn, vUv + o * uPx).rgb, 9.0) * k; w += k;
        }
        gl_FragColor = vec4(s / w, 1.0);
      }`, { tIn: { value: null }, uPx: { value: new THREE.Vector2() }, uFocus: { value: 3 }, uAmount: { value: 0 }, ...recon });

    this.mDown = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn; uniform vec2 uPx; uniform float uFirst;
      vec3 t(float x, float y) { vec3 c = texture2D(tIn, vUv + vec2(x, y) * uPx).rgb;
        if (uFirst > 0.5) { float l = max(c.r, max(c.g, c.b)); c *= smoothstep(1.1, 2.9, l) / (1.0 + l * 0.04); } return c; }
      void main() {
        vec3 c = t(0., 0.) * 0.125;
        c += (t(-2., -2.) + t(2., -2.) + t(-2., 2.) + t(2., 2.)) * 0.03125 + (t(0., -2.) + t(0., 2.) + t(-2., 0.) + t(2., 0.)) * 0.0625;
        c += (t(-1., -1.) + t(1., -1.) + t(-1., 1.) + t(1., 1.)) * 0.125;
        gl_FragColor = vec4(c, 1.0);
      }`, { tIn: { value: null }, uPx: { value: new THREE.Vector2() }, uFirst: { value: 0 } });
    this.mUp = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn; uniform vec2 uPx;
      void main() {
        vec3 c = texture2D(tIn, vUv).rgb * 4.0;
        for (int i = -1; i < 2; i += 2) { float f = float(i);
          c += (texture2D(tIn, vUv + vec2(f, 0.) * uPx).rgb + texture2D(tIn, vUv + vec2(0., f) * uPx).rgb) * 2.0;
          c += texture2D(tIn, vUv + vec2(f, f) * uPx).rgb + texture2D(tIn, vUv + vec2(f, -f) * uPx).rgb; }
        gl_FragColor = vec4(c / 16.0, 1.0);
      }`, { tIn: { value: null }, uPx: { value: new THREE.Vector2() } });
    this.mUp.blending = THREE.AdditiveBlending; this.mUp.transparent = true;

    this.mFinal = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn, tBloom; uniform float uExposure, uTime, uFlash, uWet, uSat, uBelow, uAspect;
      vec3 aces(vec3 c) {                                          // Hill's fit of the ACES output transform
        c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
        vec3 a = c * (c + 0.0245786) - 0.000090537, b = c * (0.983729 * c + 0.4329510) + 0.238081;
        return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * (a / b), 0.0, 1.0);
      }
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      vec3 tap(vec2 uv) { return texture2D(tIn, uv).rgb; }
      void main() {
        vec2 c = vUv - 0.5; vec2 uv = vUv;
        // Water running down the lens for a moment after the camera goes under.
        if (uWet > 0.001) {
          vec2 q = vUv * vec2(uAspect, 1.0);
          // A film of water sheeting downwards, thinning from the top.
          float film = uWet * smoothstep(1.25 - uWet * 1.6, 0.2, vUv.y - 0.15 * (1.0 - uWet)) + uWet * 0.25;
          uv += film * 0.0065 * vec2(sin(q.x * 31.0 + sin(q.y * 7.0 + uTime * 5.0) * 2.0), 1.6 * sin(q.x * 23.0 + q.y * 9.0 + uTime * 11.0));
        }
        float r2 = dot(c, c);
        vec2 ca = c * r2 * 0.0065;
        vec3 col = vec3(tap(uv + ca).r, tap(uv).g, tap(uv - ca).b);
        col += texture2D(tBloom, uv).rgb * 0.095;
        col *= uExposure * (1.0 - smoothstep(0.18, 0.95, r2 * 1.7) * 0.55);
        col = aces(col);
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col = mix(vec3(l), col, uSat);
        col = mix(col, vec3(0.86, 0.97, 1.0), uFlash);
        col = mix(col * 12.92, 1.055 * pow(max(col, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));
        col += (hash(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * 0.016;
        gl_FragColor = vec4(col, 1.0);
      }`, {
      tIn: { value: null }, tBloom: { value: null }, uExposure: { value: 1 }, uTime: U.uTime, uFlash: { value: 0 }, uWet: { value: 0 },
      uSat: { value: 1 }, uBelow: { value: 1 }, uAspect: { value: 1 },
    });
    this.mPip = pass(/* glsl */`
      varying vec2 vUv; uniform sampler2D tIn; uniform float uExposure, uTime;
      void main() {
        vec3 c = texture2D(tIn, vUv).rgb * uExposure * 1.75; c = c / (c + 0.62); c = pow(c, vec3(0.80));
        c *= 0.94 + 0.06 * sin(vUv.y * 420.0); vec2 d = vUv - 0.5; c *= 1.0 - dot(d, d) * 0.7;
        gl_FragColor = vec4(c, 1.0);
      }`, { tIn: { value: null }, uExposure: { value: 1 }, uTime: U.uTime });

    this.setQuality(q);
  }

  /** Underwater sun: aim the shadow camera down the refracted ray and fit it to the pool. */
  aimSun() {
    const c = new THREE.Vector3(POOL.cx, POOL.cy, -1.5), L = this.sun;
    L.target.position.copy(c);
    L.position.copy(c).addScaledVector(U.uSunR.value, -26);
    L.updateMatrixWorld(); L.target.updateMatrixWorld();
    const cam = L.shadow.camera;
    cam.position.copy(L.position); cam.lookAt(c); cam.updateMatrixWorld(true);
    const inv = cam.matrixWorld.clone().invert(), b = new THREE.Box3(), v = new THREE.Vector3();
    for (const x of [POOL.x0 - 0.3, POOL.x1 + 0.3]) for (const y of [POOL.y0 - 0.3, POOL.y1 + 0.3]) for (const z of [-3, 0.1]) b.expandByPoint(v.set(x, y, z).applyMatrix4(inv));
    cam.left = b.min.x; cam.right = b.max.x; cam.bottom = b.min.y; cam.top = b.max.y;
    cam.near = 12; cam.far = -b.min.z + 1;
    cam.updateProjectionMatrix();
    const A = this.airSun;
    A.target.position.set(POOL.cx, 0, 0); A.position.copy(A.target.position).addScaledVector(U.uSunDir.value, 45);
    A.updateMatrixWorld(); A.target.updateMatrixWorld();
    const ac = A.shadow.camera; ac.left = ac.bottom = -27; ac.right = ac.top = 27; ac.near = 5; ac.far = 85; ac.updateProjectionMatrix();
    A.color.setRGB(U.uAirCol.value.x, U.uAirCol.value.y, U.uAirCol.value.z, THREE.LinearSRGBColorSpace);
    L.color.setRGB(U.uSunCol.value.x, U.uSunCol.value.y, U.uSunCol.value.z, THREE.LinearSRGBColorSpace);
  }

  setQuality(q: Quality) {
    this.q = q;
    this.caustics?.target.dispose();
    this.caustics = new Caustics(q.caustic, q.grid);
    this.ripples?.dispose();
    this.ripples = new Ripples(q.ripple);
    this.ripples.clear(this.renderer);
    this.surface.setDetail(q.surface);
    this.sun.shadow.mapSize.set(q.shadow, q.shadow);
    this.sun.shadow.map?.dispose(); this.sun.shadow.map = null;
    this.onQuality(q);
    this.mVol.defines.STEPS = q.steps; this.mVol.needsUpdate = true;
    this.resize();
  }

  resize(w = innerWidth, h = innerHeight) {
    const q = this.q, dpr = Math.min(devicePixelRatio || 1, 1.5) * q.scale;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w * Math.min(devicePixelRatio || 1, 1.5) | 0, h * Math.min(devicePixelRatio || 1, 1.5) | 0, false);
    const W = Math.max(2, (w * dpr) | 0), H = Math.max(2, (h * dpr) | 0);
    this.size.set(W, H);
    for (const t of [this.main, this.refl, this.refr, this.air, this.smallRefr, this.vol, this.volB, this.hdr, this.hdrB, this.small, this.smallHdr, ...this.mips]) { t?.depthTexture?.dispose(); t?.dispose(); }
    const rt = (s: number, depth = false, samples = 0) => {
      const a = Math.max(2, (W * s) | 0), b = Math.max(2, (H * s) | 0);
      const t = new THREE.WebGLRenderTarget(a, b, { type: THREE.HalfFloatType, samples, depthBuffer: depth });
      if (depth) t.depthTexture = new THREE.DepthTexture(a, b, THREE.UnsignedIntType);
      return t;
    };
    this.main = rt(1, true, q.msaa);
    this.refl = rt(q.reflect, true);
    this.refr = rt(1, true);
    this.air = rt(Math.min(1, q.reflect * 1.3), true); this.air.texture.generateMipmaps = true; this.air.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.vol = rt(q.volume); this.volB = rt(q.volume);
    this.hdr = rt(1); this.hdrB = rt(1);
    const pipRt = () => new THREE.WebGLRenderTarget(448, 256, { type: THREE.HalfFloatType });
    this.small = pipRt(); this.small.depthTexture = new THREE.DepthTexture(448, 256, THREE.UnsignedIntType);
    this.smallHdr = pipRt(); this.smallHdr.depthBuffer = false;
    this.smallRefr = pipRt(); this.smallRefr.depthTexture = new THREE.DepthTexture(448, 256, THREE.UnsignedIntType);
    this.mips = [0.5, 0.25, 0.125, 0.0625, 0.03125, 0.0156].map((s) => rt(s));
  }

  private draw(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.fsq.material = m;
    this.renderer.setRenderTarget(to);
    this.fsq.render(this.renderer);
  }
  private recon(m: THREE.ShaderMaterial, cam: THREE.Camera, depth: THREE.Texture) {
    m.uniforms.uDepth.value = depth;
    m.uniforms.uInvVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    m.uniforms.uCam.value.setFromMatrixPosition(cam.matrixWorld);
    m.uniforms.uCamF.value.set(0, 0, -1).transformDirection(cam.matrixWorld);
  }

  /**
   * Render the world mirrored in the still water plane. `below` mirrors the pool
   * for a camera under the surface, otherwise the poolside for one above it.
   */
  private renderMirror(cam: THREE.PerspectiveCamera, below: boolean) {
    const m = this.mirror, p = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const f = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld), u = new THREE.Vector3(0, 1, 0).transformDirection(cam.matrixWorld);
    m.position.set(p.x, p.y, -p.z); m.up.set(u.x, u.y, -u.z);
    m.lookAt(p.x + f.x, p.y + f.y, -p.z - f.z);
    m.projectionMatrix.copy(cam.projectionMatrix);
    m.updateMatrixWorld(true);
    const s = this.surface.mat.uniforms, bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    // Skew the near plane onto the water (Lengyel), so nothing on the wrong side is mirrored.
    const pl = new THREE.Plane(new THREE.Vector3(0, 0, below ? -1 : 1), Math.min(0.02, Math.abs(p.z) * 0.5)).applyMatrix4(m.matrixWorldInverse), e = m.projectionMatrix.elements;
    const c = new THREE.Vector4(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
    const q = new THREE.Vector4((Math.sign(c.x) + e[8]) / e[0], (Math.sign(c.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    c.multiplyScalar(2 / c.dot(q));
    e[2] = c.x; e[6] = c.y; e[10] = c.z + 1; e[14] = c.w;
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert();
    const vp = new THREE.Matrix4().multiplyMatrices(m.projectionMatrix, m.matrixWorldInverse);
    (below ? s.uReflM : s.uAirM).value.multiplyMatrices(bias, vp);
    if (below) s.uReflInv.value.copy(vp).invert();
    const above = this.aboveOnly.visible;
    this.aboveOnly.visible = !below; this.surface.mesh.visible = false;
    if (!below) for (const o of this.underOnly) o.visible = false;
    this.renderer.setRenderTarget(below ? this.refl : this.air);
    this.renderer.render(this.scene, m);
    this.surface.mesh.visible = true; this.aboveOnly.visible = above;
    for (const o of this.underOnly) o.visible = true;
    if (below) { s.uRefl.value = this.refl.texture; s.uReflDepth.value = this.refl.depthTexture; } else s.uAir.value = this.air.texture;
  }

  private view(cam: THREE.PerspectiveCamera, to: THREE.WebGLRenderTarget, refr: THREE.WebGLRenderTarget, reach: number) {
    const z = cam.matrixWorld.elements[14], s = this.surface.mat.uniforms, out = z > -reach;
    s.uCamF.value.set(0, 0, -1).transformDirection(cam.matrixWorld);
    this.aboveOnly.visible = out;
    if (out) {                                                        // some of this view is, or may be, from the air
      s.uInvVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
      s.uRes.value.set(to.width, to.height);
      this.surface.mesh.visible = false; this.aboveOnly.visible = false;   // only ever sampled for what lies under water
      this.renderer.setRenderTarget(refr);
      this.renderer.render(this.scene, cam);
      this.surface.mesh.visible = true; this.aboveOnly.visible = true;
      s.uRefr.value = refr.texture; s.uRefrDepth.value = refr.depthTexture;
    }
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, cam);
  }

  /** What is above the water, as seen through Snell's window. Static, so captured once. */
  captureAbove() {
    const rt = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const cube = new THREE.CubeCamera(0.05, 400, rt);
    cube.position.set(POOL.cx, 0, 0.6);
    this.scene.add(cube);
    this.aboveOnly.visible = true; this.surface.mesh.visible = false;
    this.renderer.shadowMap.needsUpdate = true; this.airSun.shadow.needsUpdate = true;
    cube.update(this.renderer, this.scene);
    this.surface.mesh.visible = true;
    this.scene.remove(cube);
    this.surface.mat.uniforms.uAbove.value?.dispose();
    this.surface.mat.uniforms.uAbove.value = rt.texture;
    return rt.texture;
  }

  head(p: THREE.SpotLight[], power: number) {
    const u = this.mVol.uniforms;
    p.forEach((l, i) => l.getWorldPosition(u.uHeadP.value[i]));
    u.uHeadD.value.copy(p[0].target.getWorldPosition(new THREE.Vector3())).sub(u.uHeadP.value[0]).normalize();
    u.uHead.value = power;
  }

  render(cam: THREE.PerspectiveCamera) {
    const r = this.renderer, { mVol, mBlur, mComp, mFinal } = this;
    r.info.reset();
    this.frame++;
    cam.updateMatrixWorld(true);
    this.field.update(r, U.uTime.value);
    this.ripples.update(r, Math.min(0.05, Math.max(0, U.uTime.value - this.lastT))); this.lastT = U.uTime.value;
    this.caustics.update(r);
    r.setClearColor(0x04141c, 1);
    r.shadowMap.needsUpdate = true;
    // Near the surface both sides can be in frame at once, each with its own mirror.
    const z = cam.matrixWorld.elements[14], half = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), reach = U.uLens.value * half * 1.25 + 0.08;
    if (z > -reach && this.frame % (this.q.msaa > 2 ? 2 : 4) === 0) this.airSun.shadow.needsUpdate = true;
    this.aboveOnly.visible = z > -reach;
    if (z < -0.004) this.renderMirror(cam, true);
    // On Low the poolside reflection comes from the one-off panorama instead of a live mirror.
    const live = z > 0.015 && this.q.reflect > 0.3;
    if (live) this.renderMirror(cam, false);
    this.surface.mat.uniforms.uHasAir.value = live ? 1 : 0;
    this.view(cam, this.main, this.refr, reach);

    const depth = this.main.depthTexture, vp = new THREE.Vector2(1 / this.vol.width, 1 / this.vol.height);
    this.recon(mVol, cam, depth);
    mVol.uniforms.uShadow.value = this.sun.shadow.map.texture;
    mVol.uniforms.uShadowM.value = this.sun.shadow.matrix;
    mVol.uniforms.uPx.value.copy(vp);
    this.draw(mVol, this.vol);
    this.recon(mBlur, cam, depth);
    mBlur.uniforms.tIn.value = this.vol.texture; mBlur.uniforms.uPx.value.copy(vp);
    this.draw(mBlur, this.volB);
    this.recon(mComp, cam, depth);
    mComp.uniforms.tScene.value = this.main.texture; mComp.uniforms.tVol.value = this.volB.texture; mComp.uniforms.uVolPx.value.copy(vp);
    mComp.uniforms.uPixel.value = U.uLens.value * 2 * half / this.size.y;
    this.draw(mComp, this.hdr);

    this.fxUniforms.uDepth.value = depth;
    this.fxUniforms.uInvVP.value.copy(mComp.uniforms.uInvVP.value);
    this.fxUniforms.uRes.value.copy(this.size);
    r.autoClear = false;
    r.setRenderTarget(this.hdr);
    r.render(this.fx, cam);
    let out = this.hdr;
    if (this.dof > 0.01 && this.q.reflect > 0.3) {
      this.recon(this.mDof, cam, depth);
      const u = this.mDof.uniforms;
      u.tIn.value = this.hdr.texture; u.uPx.value.set(1 / this.size.x, 1 / this.size.y); u.uFocus.value = this.focus; u.uAmount.value = this.dof;
      this.draw(this.mDof, this.hdrB); out = this.hdrB;
    }
    r.autoClear = true;
    let src = out;
    this.mips.forEach((m, i) => {
      this.mDown.uniforms.tIn.value = src.texture; this.mDown.uniforms.uPx.value.set(1 / src.width, 1 / src.height); this.mDown.uniforms.uFirst.value = i ? 0 : 1;
      this.draw(this.mDown, m); src = m;
    });
    r.autoClear = false;
    for (let i = this.mips.length - 1; i > 0; i--) {
      const m = this.mips[i];
      this.mUp.uniforms.tIn.value = m.texture; this.mUp.uniforms.uPx.value.set(1 / m.width, 1 / m.height);
      this.draw(this.mUp, this.mips[i - 1]);
    }
    r.autoClear = true;
    const f = mFinal.uniforms;
    f.tIn.value = out.texture; f.tBloom.value = this.mips[0].texture; f.uExposure.value = this.exposure; f.uFlash.value = this.flash;
    f.uWet.value = this.wet; f.uSat.value = this.saturation; f.uAspect.value = this.size.x / this.size.y;
    this.draw(mFinal, null);
    if (this.pip) this.renderPip();
  }

  private renderPip() {
    const { rect, cam } = this.pip, r = this.renderer;
    if (this.frame % 2 === 0 || !this.mPip.uniforms.tIn.value) {          // the robot's own camera runs at half rate
      cam.updateMatrixWorld(true);
      const keep = U.uLens.value, air = this.surface.mat.uniforms.uHasAir; U.uLens.value = 0.02; air.value = 0;
      this.view(cam, this.small, this.smallRefr, 0.02);
      U.uLens.value = keep;
      this.recon(this.mSimple, cam, this.small.depthTexture);
      this.mSimple.uniforms.tScene.value = this.small.texture;
      this.draw(this.mSimple, this.smallHdr);
      this.mPip.uniforms.tIn.value = this.smallHdr.texture;
    }
    this.mPip.uniforms.uExposure.value = this.exposure;
    const k = r.domElement.width / innerWidth, c = r.domElement;
    r.setRenderTarget(null);
    r.autoClear = false;
    r.setViewport(rect.left * k, c.height - rect.bottom * k, rect.width * k, rect.height * k);
    this.fsq.material = this.mPip;
    this.fsq.render(r);
    r.setViewport(0, 0, c.width, c.height);
    r.autoClear = true;
  }
}
