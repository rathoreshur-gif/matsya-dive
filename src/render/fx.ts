import * as THREE from 'three';
import type { Pipeline } from './pipeline';
import { pick, WATER_GLSL, WATER_UNIFORMS } from './uniforms';

const DEPTH = /* glsl */`
uniform sampler2D uDepth; uniform mat4 uInvVP; uniform vec2 uRes; uniform vec3 uExt;
float sceneDist() { vec2 uv = gl_FragCoord.xy / uRes; vec4 q = uInvVP * vec4(vec3(uv, texture2D(uDepth, uv).x) * 2.0 - 1.0, 1.0); return distance(q.xyz / q.w, cameraPosition); }
`;

/** Every bubble in the game: one draw call, motion solved in the vertex shader. */
export class Bubbles {
  private n = 3600; private head = 0;
  private geo = new THREE.InstancedBufferGeometry();
  private a: THREE.InstancedBufferAttribute; private b: THREE.InstancedBufferAttribute;

  constructor(pipe: Pipeline) {
    const quad = new THREE.PlaneGeometry(2, 2);
    this.geo.index = quad.index; this.geo.setAttribute('position', quad.getAttribute('position'));
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(this.n * 4).fill(-99), 4);   // origin, birth
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(this.n * 4), 4);             // velocity, size
    this.a.setUsage(THREE.DynamicDrawUsage); this.b.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aO', this.a); this.geo.setAttribute('aV', this.b);
    this.geo.instanceCount = this.n;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...pick(...WATER_UNIFORMS, 'uExt', 'uFog'), ...pipe.fxUniforms },
      vertexShader: /* glsl */`
        attribute vec4 aO, aV; uniform float uTime; varying vec2 vQ; varying vec3 vC; varying float vA; varying float vS;
        void main() {
          float age = uTime - aO.w, s = aV.w, seed = fract(aO.x * 17.31 + aO.y * 9.7 + aO.w * 3.3);
          float rise = 0.16 + 2.1 * sqrt(s);                     // bigger bubbles outrun small ones
          vec3 p = aO.xyz + aV.xyz * (1.0 - exp(-age * 2.6)) / 2.6;
          p.z += rise * (age - (1.0 - exp(-age * 3.0)) / 3.0);
          p.xy += vec2(sin(age * 7.0 + seed * 40.0), cos(age * 6.1 + seed * 23.0)) * s * 1.3 * min(age * 2.0, 1.0);
          float life = 2.6 + seed * 3.0;
          vA = step(0.0, age) * step(age, life) * (1.0 - smoothstep(life * 0.7, life, age)) * (1.0 - smoothstep(-0.04, 0.02, p.z));
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float px = s * (0.9 + 0.25 * sin(age * 18.0 + seed * 9.0));
          mv.xy += position.xy * vec2(px, s * s / px) * step(0.001, vA);
          vQ = position.xy; vC = p; vS = s;
          gl_Position = projectionMatrix * mv;
          if (vA <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */`
        varying vec2 vQ; varying vec3 vC; varying float vA, vS; uniform vec3 uFog; ${WATER_GLSL} ${DEPTH}
        void main() {
          float r2 = dot(vQ, vQ); if (r2 > 1.0) discard;
          float dist = distance(vC, cameraPosition); if (dist > sceneDist() + 0.02) discard;
          float z = sqrt(1.0 - r2), rim = pow(1.0 - z, 2.2);
          vec3 up = (viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz, n = vec3(vQ, z);
          float top = smoothstep(0.35, 0.95, dot(n, up)), low = smoothstep(0.55, 1.0, dot(n, -up)) * 0.4;
          vec3 c = uFog * 1.4 * rim + (uAmb * 1.1 + uSunCol * 0.10 * sunAtten(vC)) * (top * 0.75 + low + rim * 0.55);
          c += uSunCol * 0.9 * pow(max(dot(n, normalize((viewMatrix * vec4(-uSunR, 0.0)).xyz)), 0.0), 60.0);
          float a = clamp(rim * 0.85 + top * 0.45 + low * 0.4 + 0.05, 0.0, 1.0) * vA * smoothstep(0.12, 0.4, dist);
          vec3 e = exp(-uExt * dist);
          gl_FragColor = vec4(c * e + uFog * (1.0 - e), a);
        }`,
    });
    const m = new THREE.Mesh(this.geo, mat);
    m.frustumCulled = false; m.renderOrder = 4;
    pipe.fx.add(m);
  }

  emit(t: number, p: THREE.Vector3, count: number, o: { spread?: number; speed?: number; dir?: THREE.Vector3; size?: number; over?: number } = {}) {
    const { spread = 0.05, speed = 0.3, dir, size = 0.008, over = 0 } = o;
    const r = () => Math.random() * 2 - 1;
    for (let i = 0; i < count; i++) {
      const k = this.head++ % this.n;
      this.a.setXYZW(k, p.x + r() * spread, p.y + r() * spread, p.z + r() * spread, t + Math.random() * over);
      this.b.setXYZW(k, (dir?.x ?? 0) + r() * speed, (dir?.y ?? 0) + r() * speed, (dir?.z ?? 0) + r() * speed * 0.6, size * (0.35 + Math.pow(Math.random(), 2.4) * 1.9));
    }
    this.a.needsUpdate = this.b.needsUpdate = true;
  }
}

/** Fine suspended motes, a box that wraps around the camera. They sparkle inside the sun shafts. */
export function buildMotes(pipe: Pipeline) {
  const n = 2600, p = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) p[i] = Math.random();
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3));
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...pick(...WATER_UNIFORMS, 'uExt'), ...pipe.fxUniforms },
    vertexShader: /* glsl */`
      uniform float uTime; uniform vec2 uRes; varying vec3 vC; varying float vK;
      void main() {
        vec3 B = vec3(9.0, 9.0, 3.0), q = position * B + vec3(sin(uTime * 0.21 + position.y * 40.0), cos(uTime * 0.17 + position.x * 40.0), sin(uTime * 0.13 + position.z * 30.0)) * 0.12;
        q.xy = cameraPosition.xy + mod(q.xy - cameraPosition.xy, B.xy) - B.xy * 0.5; q.z = -mod(q.z, 3.0);
        vec4 mv = viewMatrix * vec4(q, 1.0); float d = -mv.z;
        gl_Position = projectionMatrix * mv; vC = q;
        float s = uRes.y * 0.0021 * (0.5 + position.x) / max(d, 0.3);
        gl_PointSize = clamp(s, 1.0, 7.0); vK = min(s, 1.0) * (1.0 - smoothstep(2.0, 4.6, d)) * smoothstep(0.25, 0.8, d);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vC; varying float vK; ${WATER_GLSL} ${DEPTH}
      void main() {
        float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard;
        float d = distance(vC, cameraPosition); if (d > sceneDist()) discard;
        vec3 c = causticAt(vC);
        gl_FragColor = vec4((uSunCol * c * c * 0.020 + uAmb * 0.05) * exp(-uExt * d) * (1.0 - smoothstep(0.1, 0.5, r)) * vK, 1.0);
      }`,
  }));
  m.frustumCulled = false;
  pipe.fx.add(m);
  return m;
}

/** Shader for flat guides and beams: unlit, depth tested by hand, fades into the water. */
export function guideMaterial(pipe: Pipeline, color: THREE.ColorRepresentation, frag: string, extra: Record<string, any> = {}) {
  return new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { ...pick('uExt', 'uTime'), ...pipe.fxUniforms, uColor: { value: new THREE.Color(color) }, uAlpha: { value: 1 }, uThrough: { value: 0 }, ...extra },
    vertexShader: 'varying vec2 vUv; varying vec3 vC; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vC = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying vec3 vC; uniform vec3 uColor; uniform float uAlpha, uTime, uThrough; ${DEPTH}
      ${Object.keys(extra).map((k) => `uniform ${typeof extra[k].value === 'number' ? 'float' : 'vec3'} ${k};`).join('\n')}
      void main() {
        float d = distance(vC, cameraPosition), vis = smoothstep(-0.03, 0.01, sceneDist() - d);
        float a = 0.0; ${frag}
        gl_FragColor = vec4(uColor * a * uAlpha * mix(uThrough, 1.0, vis) * exp(-uExt * d * 0.5), 1.0);
      }`,
  });
}
