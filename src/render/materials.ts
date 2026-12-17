import * as THREE from 'three';
import { pick, U, WATER_GLSL, WATER_UNIFORMS } from './uniforms';

export interface UnderwaterOptions {
  /** Dielectric highlights are much weaker in water than in air. */
  spec?: number;
  /** Dissolve when the camera gets this close, so props never block the view. */
  fade?: boolean;
  /** Extra GLSL: globals, then code run right after the albedo, roughness and normal are known. */
  head?: string;
  surface?: string;
  uniforms?: Record<string, { value: any }>;
  /** Lives above the water: plain skylight instead of pool light. */
  air?: boolean;
  /** Sways in the breeze: metres of movement per metre above `z`. */
  sway?: number;
  /** Leaves let some sun through from behind. */
  leafy?: boolean;
  /** Rides up and down on the water surface. */
  afloat?: boolean;
  /** Scales indirect light, to keep hero objects readable against the sun. */
  fill?: number;
}

/** Teach a standard material about caustics, depth attenuation and pool bounce light. */
export function underwater<T extends THREE.MeshStandardMaterial>(mat: T, opt: UnderwaterOptions = {}): T {
  const { spec = 0.35, fade = false, head = '', surface = '', air = false, fill = 1, sway = 0, leafy = false, afloat = false } = opt;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, pick(...WATER_UNIFORMS), { uFade: U.uFade, uWave: U.uWave, uAirCol: U.uAirCol, uSunDir: U.uSunDir }, opt.uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nuniform float uTime, uTile; uniform sampler2D uWave, uRip;')
      .replace('#include <project_vertex>', /* glsl */`#include <project_vertex>
        vec4 uwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          uwp = instanceMatrix * uwp;
        #endif
        vWP = (modelMatrix * uwp).xyz;
        ${sway || afloat ? `
        vec3 off = vec3(0.0);
        ${sway ? `float sw = max(position.z, 0.0) * ${sway.toFixed(3)}, ph = dot(modelMatrix[3].xy, vec2(0.7, 1.3)) + vWP.x * 0.35 + vWP.y * 0.3;
        off += vec3(sin(uTime * 1.1 + ph) + 0.5 * sin(uTime * 2.7 + ph * 2.0), cos(uTime * 0.9 + ph * 1.3) + 0.4 * sin(uTime * 3.4 + ph * 2.6), 0.25 * sin(uTime * 2.1 + ph * 3.0)) * sw;` : ''}
        ${afloat ? 'off.z += textureLod(uWave, vWP.xy / uTile, 0.0).x + textureLod(uRip, (vWP.xy - vec2(-0.9, -12.4)) / 24.8, 0.0).x;' : ''}
        vWP += off; gl_Position = projectionMatrix * viewMatrix * vec4(vWP, 1.0);` : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWP;\nuniform float uFade; uniform vec3 uAirCol, uSunDir;\n${WATER_GLSL}\n${head}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        ${fade ? /* glsl */`{
          float nd = smoothstep(uFade * 0.5, uFade, distance(vWP, cameraPosition));
          if (nd < fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
        }` : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${surface}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        if (vWP.z < 0.0) material.specularColor = mix(material.specularColor * ${spec.toFixed(3)}, material.specularColor, metalnessFactor);`)
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        `getDirectionalLightInfo( directionalLight, directLight );
 // light 0 is the sun as refracted into the pool, light 1 the same sun in open air
 directLight.color *= (UNROLLED_LOOP_INDEX == 0) ? sunAtten(vWP) * step(vWP.z, 0.0) : vec3(step(0.0, vWP.z));`)
        + (air
          ? `\n if (uNight > 0.01) { for (int i = 0; i < 4; i++) {          // warm lights round the deck after dark
 vec3 L = vec3(i == 0 ? vec2(-5.6, -3.4) : i == 1 ? vec2(-5.6, 4.6) : i == 2 ? vec2(11.5, 16.5) : vec2(11.5, -16.5), 2.9) - vWP; float r2 = dot(L, L);
 irradiance += vec3(3.4, 2.1, 1.05) * uNight * (max(dot(inverseTransformDirection(geometryNormal, viewMatrix), normalize(L)), 0.0) * 0.8 + 0.2) / (0.7 + r2 * (i < 2 ? 0.16 : 0.07)); } }`
          : '\n irradiance += ambientAt(vWP, inverseTransformDirection(geometryNormal, viewMatrix)) * ' + fill.toFixed(3) + ';'));
    if (leafy) sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.15, 1.3, 0.55) * uAirCol * max(dot(-inverseTransformDirection(geometryNormal, viewMatrix), uSunDir), 0.0) * 0.13;`);
  };
  mat.customProgramCacheKey = () => `uw|${spec}|${fade}|${air}|${fill}|${sway}|${leafy}|${afloat}|${head.length}|${surface.length}|${hash(head + surface)}`;
  return mat;
}

/** Materials on the deck, which reflect the sky rather than the pool. */
export const airMaterials: THREE.MeshStandardMaterial[] = [];
export function air(p: THREE.MeshStandardMaterialParameters, opt: UnderwaterOptions = {}) {
  const m = underwater(new THREE.MeshStandardMaterial(p), { ...opt, air: true });
  airMaterials.push(m);
  return m;
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

export const TILE_GLSL = /* glsl */`
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// Box-filtered grid lines (after iq): exact at any distance, so tiles never shimmer.
float groutMask(vec2 p, vec2 w, float N) {
  vec2 a = p + 0.5 * w, b = p - 0.5 * w;
  vec2 i = (floor(a) + min(fract(a) * N, 1.0) - floor(b) - min(fract(b) * N, 1.0)) / (N * w);
  return 1.0 - (1.0 - i.x) * (1.0 - i.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
`;
