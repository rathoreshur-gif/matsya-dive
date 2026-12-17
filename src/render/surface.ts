import * as THREE from 'three';
import { TILE_GLSL } from './materials';
import { pick, POOL } from './uniforms';

/**
 * The air-water interface, shaded from whichever side a pixel sees it.
 *
 * From below you see the sky squeezed into Snell's window (about 97 degrees
 * across) and, outside it, total internal reflection: a wobbling mirror image
 * of the pool. From above, Fresnel reflection of everything round the pool over
 * a refracted view into it. Both can be on screen at once when the camera is
 * half under.
 */
export class Surface {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;

  constructor(segments = 400) {
    this.mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: {
        ...pick('uWave', 'uTile', 'uSunDir', 'uSunCol', 'uExt', 'uFog', 'uTime', 'uNight', 'uRip', 'uRipPx', 'uLens', 'uAirCol', 'uAirAmb', 'uAmb'),
        uAbove: { value: null }, uRefl: { value: null }, uReflDepth: { value: null },
        uReflM: { value: new THREE.Matrix4() }, uReflInv: { value: new THREE.Matrix4() },
        uAir: { value: null }, uAirM: { value: new THREE.Matrix4() }, uHasAir: { value: 0 },
        uRefr: { value: null }, uRefrDepth: { value: null }, uInvVP: { value: new THREE.Matrix4() },
        uRes: { value: new THREE.Vector2() }, uCamF: { value: new THREE.Vector3() },
      },
      vertexShader: /* glsl */`
        uniform sampler2D uWave, uRip; uniform float uTile;
        varying vec3 vP;
        void main() {
          vP = position;
          vP.z += textureLod(uWave, position.xy / uTile, 0.0).x + textureLod(uRip, (position.xy - vec2(-0.9, -12.4)) / 24.8, 0.0).x;
          gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D uWave, uRip, uRefl, uReflDepth, uAir, uRefr, uRefrDepth;
        uniform samplerCube uAbove;
        uniform mat4 uReflM, uReflInv, uAirM, uInvVP;
        uniform vec3 uSunDir, uSunCol, uExt, uFog, uCamF, uAirCol, uAirAmb, uAmb;
        uniform vec2 uRes; uniform float uTile, uTime, uNight, uRipPx, uLens, uHasAir;
        varying vec3 vP;
        ${TILE_GLSL}
        vec3 sky(vec3 P, vec3 d, float lod) { return textureLod(uAbove, (P - vec3(11.5, 0.0, 0.6)) / 34.0 + d, lod).rgb; }
        vec3 unproject(mat4 inv, vec2 uv, float z) { vec4 q = inv * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0); return q.xyz / q.w; }
        void main() {
          vec3 toP = vP - cameraPosition;
          if (dot(toP, uCamF) < uLens) discard;                   // the dome port holds the water off the lens
          float dist = length(toP); vec3 V = toP / dist;
          vec2 slope = texture2D(uWave, vP.xy / uTile).yz;
          vec2 fine = texture2D(uWave, vP.yx / uTile * 2.6 + 0.37).zy;
          vec2 ruv = (vP.xy - vec2(-0.9, -12.4)) / 24.8, e = vec2(uRipPx, 0.0);
          vec2 rip = vec2(texture2D(uRip, ruv + e.xy).r - texture2D(uRip, ruv - e.xy).r, texture2D(uRip, ruv + e.yx).r - texture2D(uRip, ruv - e.yx).r) / (2.0 * uRipPx * 24.8);
          float foam = texture2D(uRip, ruv).b;
          slope = slope * 0.9 + fine * 0.34 * exp(-dist * 0.06) + clamp(rip, -0.9, 0.9) * exp(-dist * 0.03);
          vec3 N = normalize(vec3(-slope, 1.0));
          vec2 fp = vP.xy + slope * 0.04;
          // Foam is lace, not paint: bright cell walls around holes that close up as it thickens.
          vec2 fw = fp + 0.05 * vec2(vnoise(fp * 9.0 + uTime * 0.2), vnoise(fp.yx * 9.0 - uTime * 0.17));
          float cell = 1.0 - abs(vnoise(fw * 26.0) * 2.0 - 1.0), cell2 = 1.0 - abs(vnoise(fw * 61.0 + 5.0) * 2.0 - 1.0);
          float lace = cell * cell * 0.62 + cell2 * cell2 * 0.38;
          float froth = smoothstep(1.02 - foam * 1.05, 1.34 - foam * 1.0, lace + 0.18 * vnoise(fp * 140.0)) * smoothstep(0.03, 0.25, foam);
          vec3 col;
          if (!gl_FrontFacing) {
            float ci = max(dot(V, N), 0.02);
            vec3 T = refract(V, -N, 1.333);
            float F = 1.0; vec3 through = vec3(0.0);
            if (dot(T, T) > 0.0) {
              float ct = max(dot(T, N), 0.0);
              float rs = (1.333 * ci - ct) / (1.333 * ci + ct), rp = (ci - 1.333 * ct) / (ci + 1.333 * ct);
              F = clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
              through = min(sky(vP, T, 0.4), 6.0);
              float sd = dot(normalize(T), uSunDir);
              through += uSunCol * (smoothstep(0.9965, 0.9998, sd) * 34.0 + pow(max(sd, 0.0), 60.0) * 0.9);
            }
            vec4 q = uReflM * vec4(vP, 1.0);
            vec2 uv = clamp(q.xy / q.w + slope * vec2(0.20, 0.26) * mix(0.5, 1.0, exp(-dist * 0.12)), 0.002, 0.998);
            vec3 mirrored = texture2D(uRefl, uv).rgb;
            vec3 hit = unproject(uReflInv, uv, texture2D(uReflDepth, uv).x);
            float path = min(distance(hit, vec3(vP.xy, 0.0)), 30.0);
            vec3 a = exp(-uExt * path);
            mirrored = mirrored * a + uFog * (1.0 - a) * 0.9;
            col = mix(through, mirrored, F);
            col = mix(col, uAmb * 1.9 + uSunCol * 0.10, froth * 0.75);   // foam seen from underneath glows
          } else {
            vec2 uv = gl_FragCoord.xy / uRes;
            float ci = max(dot(-V, N), 0.0);
            float F = 0.02 + 0.98 * pow(1.0 - ci, 5.0) / (1.0 + dist * 0.018);
            vec2 uv2 = uv - slope * 0.11 / (1.0 + dist * 0.12);
            vec3 hit = unproject(uInvVP, uv2, texture2D(uRefrDepth, uv2).x);
            if (hit.z > vP.z - 0.01) { uv2 = uv; hit = unproject(uInvVP, uv, texture2D(uRefrDepth, uv).x); }
            float path = min(distance(hit, vP), 30.0) * 0.8;
            vec3 a = exp(-uExt * path * 1.15);
            vec3 under = texture2D(uRefr, uv2).rgb * a + uFog * (1.0 - a);
            vec3 R = reflect(V, N); R.z = abs(R.z);
            vec3 refl = min(sky(vP, R, 1.0 + min(dist * 0.06, 2.0)), 6.0);
            if (uHasAir > 0.5) {
              vec4 q = uAirM * vec4(vP.xy, 0.0, 1.0);
              vec2 ruv2 = q.xy / q.w + slope * vec2(0.16, 0.30) * (0.35 + 0.65 * exp(-dist * 0.10));
              vec2 m = smoothstep(vec2(0.0), vec2(0.04), ruv2) * (1.0 - smoothstep(vec2(0.96), vec2(1.0), ruv2));
              refl = mix(refl, min(textureLod(uAir, clamp(ruv2, 0.0, 1.0), clamp(log2(1.0 + dist * 0.22), 0.0, 3.0)).rgb, 6.0), m.x * m.y);
            }
            float sd = max(dot(normalize(R), uSunDir), 0.0);
            vec3 glint = uAirCol * (pow(sd, 1400.0) * 70.0 + pow(sd, 120.0) * 0.35);
            col = mix(under, refl, clamp(F, 0.0, 1.0)) + glint * mix(0.25, 1.0, F);
            col += uFog * vec3(0.5, 1.0, 0.9) * max(vP.z - 0.01, 0.0) * 5.0 * (1.0 - uNight);  // light through the crests
            vec3 white = (uAirCol * max(dot(N, uSunDir), 0.0) + uAirAmb) * 0.25;
            col = mix(col, white, froth * 0.92);
          }
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(this.grid(segments), this.mat);
    this.mesh.frustumCulled = false;
  }
  private grid(n: number) { return new THREE.PlaneGeometry(POOL.x1 - POOL.x0, POOL.y1 - POOL.y0, n, n).translate(POOL.cx, POOL.cy, 0); }
  setDetail(n: number) { this.mesh.geometry.dispose(); this.mesh.geometry = this.grid(n); }
}
