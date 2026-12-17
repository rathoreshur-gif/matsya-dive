import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { IOR, TILE, U } from './uniforms';

const WAVES = 44;

/**
 * The pool surface: a periodic sum of small gravity-capillary waves travelling
 * in every direction, the way chop bounces around between four walls. Rendered
 * to a texture of (height, dh/dx, dh/dy) that the surface and caustics share.
 */
export class WaterField {
  readonly target: THREE.WebGLRenderTarget;
  private waves: THREE.Vector4[] = [];
  private omega: number[] = [];
  private phase: number[] = [];
  private quad: FullScreenQuad;
  private mat: THREE.ShaderMaterial;

  constructor(size = 512) {
    let s = 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const k0 = (2 * Math.PI) / TILE;
    for (let i = 0; i < WAVES; i++) {
      const lambda = 0.30 * Math.pow(2.7 / 0.30, Math.pow((i + 0.5) / WAVES, 1.25));
      const n = TILE / lambda, a = rnd() * Math.PI * 2;
      let nx = Math.round(Math.cos(a) * n), ny = Math.round(Math.sin(a) * n);
      if (!nx && !ny) nx = 1;
      const kx = nx * k0, ky = ny * k0, k = Math.hypot(kx, ky);
      this.waves.push(new THREE.Vector4(kx, ky, Math.pow((2 * Math.PI) / k, 1.72) * (0.6 + 0.8 * rnd()), 0));
      this.omega.push(Math.sqrt(9.81 * k + 7.3e-5 * k * k * k));
      this.phase.push(rnd() * Math.PI * 2);
    }
    // Normalise on RMS curvature: that, not height, is what sets where the
    // surface focuses sunlight. ~1 puts the sharpest caustics on a 3 m floor.
    const rms = Math.sqrt(this.waves.reduce((t, w) => t + (w.z * (w.x * w.x + w.y * w.y)) ** 2 / 2, 0));
    for (const w of this.waves) w.z *= 0.86 / rms;

    this.target = new THREE.WebGLRenderTarget(size, size, {
      type: THREE.HalfFloatType, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: true, depthBuffer: false,
    });
    this.target.texture.anisotropy = 8;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uW: { value: this.waves }, uTile: U.uTile },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        uniform vec4 uW[${WAVES}]; uniform float uTile; varying vec2 vUv;
        void main() {
          vec2 p = vUv * uTile; vec3 o = vec3(0.0);
          for (int i = 0; i < ${WAVES}; i++) {
            float a = dot(uW[i].xy, p) + uW[i].w;
            o += vec3(sin(a), uW[i].xy * cos(a)) * uW[i].z;
          }
          gl_FragColor = vec4(o, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.mat);
    U.uWave.value = this.target.texture;
  }

  /** Height and slope of the background chop at a point, for things that float on it. */
  at(x: number, y: number) {
    let h = 0, sx = 0, sy = 0;
    for (const w of this.waves) { const a = w.x * x + w.y * y + w.w, c = Math.cos(a) * w.z; h += Math.sin(a) * w.z; sx += w.x * c; sy += w.y * c; }
    return { h, sx, sy };
  }

  update(renderer: THREE.WebGLRenderer, t: number) {
    for (let i = 0; i < WAVES; i++) this.waves[i].w = (this.phase[i] - this.omega[i] * t) % (Math.PI * 2);
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
  }
}

/**
 * Caustics by light-mesh projection: refract a grid of sun rays through the
 * wave field, land them on a plane, and add up how tightly they bunched. Run
 * once for the floor (red) and once for mid water (green).
 */
export class Caustics {
  readonly target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private meshes: THREE.Mesh[] = [];

  constructor(size = 1024, grid = 420) {
    this.target = new THREE.WebGLRenderTarget(size, size, {
      type: THREE.HalfFloatType, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: true, depthBuffer: false,
    });
    this.target.texture.anisotropy = 16;
    const margin = 0.09, geo = new THREE.PlaneGeometry(1 + 2 * margin, 1 + 2 * margin, grid, grid);
    geo.translate(0.5, 0.5, 0);
    for (const [depth, mask] of [[2.95, [1, 0]], [1.5, [0, 1]]] as const) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uWave: U.uWave, uSunDir: U.uSunDir, uSunR: U.uSunR, uTile: U.uTile, uD: { value: depth }, uMask: { value: new THREE.Vector2(...mask) } },
        vertexShader: /* glsl */`
          uniform sampler2D uWave; uniform vec3 uSunDir, uSunR; uniform float uTile, uD;
          varying vec2 vOld, vNew;
          void main() {
            vec2 s = position.xy;
            vec3 w = textureLod(uWave, s, 0.0).xyz;
            vec3 r = refract(-uSunDir, normalize(vec3(-w.yz, 1.0)), ${(1 / IOR).toFixed(5)});
            vOld = s;
            vNew = s + (r.xy / -r.z - uSunR.xy / -uSunR.z) * (uD + w.x) / uTile;
            gl_Position = vec4(vNew * 2.0 - 1.0, 0.0, 1.0);
          }`,
        fragmentShader: /* glsl */`
          uniform vec2 uMask; varying vec2 vOld, vNew;
          void main() {
            float a = length(dFdx(vOld)) * length(dFdy(vOld));
            float b = length(dFdx(vNew)) * length(dFdy(vNew));
            gl_FragColor = vec4(uMask * min(a / max(b, 1e-9), 14.0), 0.0, 1.0);
          }`,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      this.meshes.push(m);
      this.scene.add(m);
    }
    U.uCaustic.value = this.target.texture;
  }

  update(renderer: THREE.WebGLRenderer) {
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, false, false);
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, this.cam);
    renderer.autoClear = auto;
  }
}
