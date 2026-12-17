import * as THREE from 'three';

/** Pool box, straight from robosub.sdf. Metres, Z up, water surface at z = 0. */
export const POOL = { x0: -0.9, x1: 23.9, y0: -12.4, y1: 12.4, floor: -3, cx: 11.5, cy: 0 };

/** The wave field and the caustics repeat with this period, seamlessly. */
export const TILE = 12.4;

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const u = <T>(value: T) => ({ value });

/** Uniforms shared by reference between every underwater shader. */
export const U = {
  uTime: u(0),
  uWave: u<THREE.Texture>(null),
  uCaustic: u<THREE.Texture>(null),
  uTile: u(TILE),
  uSunDir: u(v3(0, 0, 1)),          // unit vector towards the sun, in air
  uSunR: u(v3(0, 0, -1)),           // unit travel direction of sunlight, in water
  uSunCol: u(v3(1, 1, 1)),
  uKd: u(v3(0.085, 0.032, 0.022)),   // downwelling attenuation, 1/m
  uExt: u(v3(0.125, 0.050, 0.038)),   // extinction along the view ray, 1/m
  uFog: u(v3(0.035, 0.30, 0.42)),   // colour the water column converges to
  uAmb: u(v3(0.40, 0.72, 0.85)),    // skylight arriving through the surface
  uBounce: u(v3(0.36, 0.56, 0.56)), // light coming back up off the floor tiles
  uCausticGain: u(1),
  uNight: u(0),
  uLampPos: u(Array.from({ length: 10 }, () => v3(0, 0, 0))),
  uLampCol: u(v3(0, 0, 0)),
  uRip: u<THREE.Texture>(null),     // live ripples: height, velocity, foam, focus
  uRipPx: u(1 / 1024),
  uAirCol: u(v3(1, 1, 1)),          // direct sun above the surface
  uAirAmb: u(v3(1, 1, 1)),          // open sky above the surface
  uLens: u(0.32),                   // distance to the dome port: where air meets water on screen
  uFade: u(0.55),                   // props closer to the camera than this dissolve
};

export const IOR = 1.333;

export function setSun(azimuthDeg: number, elevationDeg: number) {
  const a = THREE.MathUtils.degToRad(azimuthDeg), e = THREE.MathUtils.degToRad(elevationDeg);
  U.uSunDir.value.set(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
  const s = Math.cos(e) / IOR;                                   // Snell at a flat surface
  U.uSunR.value.set(-s * Math.cos(a), -s * Math.sin(a), -Math.sqrt(1 - s * s));
}

/** GLSL shared by everything that receives sunlight under water. */
export const WATER_GLSL = /* glsl */`
uniform float uTime;
uniform sampler2D uCaustic;
uniform float uTile;
uniform vec3 uSunR;
uniform vec3 uSunCol;
uniform vec3 uKd;
uniform vec3 uAmb;
uniform vec3 uBounce;
uniform float uCausticGain;
uniform float uNight;
uniform vec3 uLampPos[10];
uniform vec3 uLampCol;
uniform sampler2D uRip;
uniform vec3 uAirAmb;
vec2 ripUv(vec2 p) { return (p - vec2(-0.9, -12.4)) / 24.8; }

// Trace a point back up the refracted sun direction to where its light entered.
vec2 sunEntry(vec3 P) {
  return (P.xy - uSunR.xy / -uSunR.z * max(-P.z, 0.0)) / uTile;
}
// R holds the pattern focused on the floor, G the softer one half way down.
// Three taps, because water disperses and real caustics have coloured edges.
vec3 causticAt(vec3 P) {
  float d = max(-P.z, 0.0);
  vec2 s = sunEntry(P), e = vec2(0.00055, 0.00035);
  vec2 a = texture2D(uCaustic, s - e, 0.9).rg, b = texture2D(uCaustic, s, 0.9).rg, c = texture2D(uCaustic, s + e, 0.9).rg;
  float k = smoothstep(1.2, 2.8, d);
  vec3 v = mix(vec3(a.g, b.g, c.g), vec3(a.r, b.r, c.r), k);
  // Ripples overhead are lenses too: rings on the surface throw rings of light.
  v *= clamp(1.0 + texture2D(uRip, ripUv(s * uTile)).a * smoothstep(0.1, 2.2, d), 0.3, 3.2);
  return max(mix(vec3(1.0), v, smoothstep(0.0, 0.8, d) * uCausticGain), 0.0);
}
vec3 sunAtten(vec3 P) {
  float d = max(-P.z, 0.0);
  return causticAt(P) * exp(-uKd * d / -uSunR.z);
}
// Skylight from above, bounce from the tiles below, and the pool lamps at night.
vec3 ambientAt(vec3 P, vec3 N) {
  float d = max(-P.z, 0.0);
  float up = N.z * 0.5 + 0.5;
  vec3 sky = uAmb * exp(-uKd * d * 1.3) * mix(0.30, 1.0, up * up);
  float h = clamp(P.z + 3.0, 0.0, 3.0);
  float dapple = textureLod(uCaustic, sunEntry(vec3(P.xy, -3.0)) + N.xy * 0.02, 3.0).r;
  vec3 bounce = uBounce * (1.0 - up) * (0.55 + 0.45 * dapple) * exp(-h * 0.30);
  vec3 lamps = vec3(0.0);
  if (uNight > 0.01) {
    for (int i = 0; i < 10; i++) {
      vec3 L = uLampPos[i] - P; float r2 = dot(L, L), r = sqrt(r2);
      vec3 inward = vec3(0.0, -sign(uLampPos[i].y), 0.0);
      float beam = smoothstep(-0.1, 0.75, dot(-L / r, inward));
      lamps += uLampCol * (max(dot(N, L / r), 0.0) * 0.85 + 0.15) * beam * exp(-vec3(0.17, 0.06, 0.045) * r) / (0.6 + r2 * 0.5);
    }
  }
  vec3 wet = sky + bounce + lamps;
  if (P.z < -0.04) return wet;
  vec3 dry = uAirAmb * mix(vec3(0.42, 0.44, 0.42), vec3(1.0), up);          // out in the open
  return mix(wet, dry, smoothstep(-0.04, 0.05, P.z));
}
`;

export const WATER_UNIFORMS = ['uTime', 'uCaustic', 'uTile', 'uSunR', 'uSunCol', 'uKd', 'uAmb',
  'uBounce', 'uCausticGain', 'uNight', 'uLampPos', 'uLampCol', 'uRip', 'uAirAmb'] as const;

export function pick(...names: string[]) {
  return Object.fromEntries(names.map((n) => [n, (U as any)[n]]));
}
