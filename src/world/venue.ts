import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Parts, venue } from '../assets';
import { air, TILE_GLSL, underwater } from '../render/materials';
import { pick, POOL } from '../render/uniforms';

const X0 = -9, X1 = 32, Y = 19.6, DECK = 0.2;      // extent of the paving, and its height above the water
type P3 = [number, number, number];

/**
 * Photographed surroundings on a finite dome, so trees shift against the deck as
 * the camera moves. The image covers 99 degrees down from straight up, with its
 * range squeezed into 8 bits by tools/bake_venue.py.
 */
export function buildSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: { ...pick('uSunDir', 'uSunCol', 'uNight'), uMap: { value: venue.around } },
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */`
      varying vec3 vD; uniform sampler2D uMap; uniform vec3 uSunDir, uSunCol; uniform float uNight; ${TILE_GLSL}
      void main() {
        vec3 d = normalize(vD); float el = degrees(asin(clamp(d.z, -1.0, 1.0)));
        vec2 uv = vec2(0.829 - atan(d.y, d.x) / 6.2831853, (90.0 - el) / 99.0);
        vec3 e = textureLod(uMap, uv, 0.0).rgb; e *= e;
        vec3 c = e / max(1.0 - e, 0.04);
        float sd = max(dot(d, uSunDir), 0.0);
        c += uSunCol * vec3(1.0, 0.92, 0.78) * (pow(sd, 1500.0) * 4.0 + pow(sd, 90.0) * 0.06) * smoothstep(0.2, 0.6, c.b);
        c *= smoothstep(-9.0, -4.0, el) * 0.85 + 0.15;
        if (uNight > 0.01) {
          vec2 g = floor(vec2(uv.x * 900.0, uv.y * 450.0)); float sky = smoothstep(0.35, 0.8, c.b) * smoothstep(8.0, 30.0, el);
          vec3 n = c * vec3(0.016, 0.026, 0.052) + vec3(0.004, 0.008, 0.018) * smoothstep(0.0, 40.0, 60.0 - el);
          n += vec3(0.8, 0.9, 1.0) * step(0.9975, h21(g)) * h21(g + 3.0) * 0.7 * sky;
          n += vec3(0.85, 0.92, 1.0) * (smoothstep(0.9996, 0.9998, sd) * 5.0 + pow(sd, 60.0) * 0.06);
          c = mix(c, n, uNight);
        }
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(46, 64, 40), mat);
  m.position.set(POOL.cx, 0, 1.5); m.frustumCulled = false; m.renderOrder = -1;
  return m;
}

/** Plane-mapped texture coordinates in metres, so paving and planks keep their real size on any box. */
function metric(g: THREE.BufferGeometry, per: number, turn = false) {
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let a = p.getX(i), b = p.getY(i);
    if (ax > ay && ax > az) { a = p.getY(i); b = p.getZ(i); } else if (ay > az) { a = p.getX(i); b = p.getZ(i); }
    if (turn) [a, b] = [b, a];
    uv[i * 2] = a / per; uv[i * 2 + 1] = b / per;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
const post = (r: number, h: number, seg = 16) => new THREE.CylinderGeometry(r, r, h, seg).rotateX(Math.PI / 2).translate(0, 0, h / 2);

function sign(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const fit = (g: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, max: number, weight = 600) => {
  g.font = `${weight} ${px}px Teko`; const k = Math.min(1, max / g.measureText(s).width);
  g.save(); g.translate(x, y); g.scale(k, 1); g.fillText(s, 0, 0); g.restore();
};

/** Deck, planting, pavilion and the rest. `always` holds the bits that shade or float on the pool. */
export function buildVenue(plants: Parts) {
  const above = new THREE.Group(), always = new THREE.Group(), green: THREE.InstancedMesh[] = [];
  const { x0, x1, y0, y1 } = POOL;
  const add = (g: THREE.BufferGeometry, m: THREE.Material, p: number[] = [0, 0, 0], to: THREE.Object3D = above) => {
    const o = new THREE.Mesh(g, m); o.position.set(p[0], p[1], p[2]); o.castShadow = o.receiveShadow = true; to.add(o); return o;
  };
  const surf = (name: string, o: THREE.MeshStandardMaterialParameters = {}, nor = 1) =>
    air({ map: venue[`${name}_col`], normalMap: venue[`${name}_nor`], normalScale: new THREE.Vector2(nor, nor), roughness: 0.8, ...o });

  // -- ground ------------------------------------------------------------------
  // Pavers darken and shine where the pool has splashed them.
  const paving = air({ map: venue.paving_col, normalMap: venue.paving_nor, roughness: 0.85, color: 0xfff6e8 }, {
    head: TILE_GLSL,
    surface: /* glsl */`{
      float e = max(max(-0.9 - vWP.x, vWP.x - 23.9), abs(vWP.y) - 12.4);
      float damp = 1.0 - smoothstep(0.35, 1.9, e + (vnoise(vWP.xy * 1.6) - 0.5) * 2.2);
      float pud = damp * smoothstep(0.52, 0.66, vnoise(vWP.xy * 2.7 + 9.0));
      diffuseColor.rgb *= 1.28 * (0.86 + 0.28 * vnoise(vWP.xy * 0.45)) * (1.0 - damp * 0.42);
      roughnessFactor = mix(mix(0.82, 0.42, damp), 0.06, pud);
      normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz), pud * 0.9 * step(0.5, vWP.z * 4.0)));
    }`,
  });
  for (const [a, b, c, d] of [[X0, X1, y1, Y], [X0, X1, -Y, y0], [X0, x0, y0, y1], [x1, X1, y0, y1]])
    add(metric(at(new THREE.BoxGeometry(b - a, d - c, DECK), (a + b) / 2, (c + d) / 2, DECK / 2), 2.2), paving, [0, 0, 0], always);

  // Bull-nosed coping stones with open joints.
  const stone = surf('plaster', { color: 0xfffaf0, roughness: 0.55 }, 0.5), stones: THREE.BufferGeometry[] = [];
  const cope = (x: number, y: number, along: boolean) => stones.push(metric(at(new RoundedBoxGeometry(along ? 0.792 : 0.46, along ? 0.46 : 0.792, 0.07, 3, 0.03), x, y, DECK + 0.022), 1.6));
  for (let i = 0; i < 32; i++) { const x = -1.3 + (i + 0.5) * 0.8; cope(x, y1 + 0.17, true); cope(x, y0 - 0.17, true); }
  for (let i = 0; i < 31; i++) { const y = y0 + (i + 0.5) * 0.8; cope(x0 - 0.17, y, false); cope(x1 + 0.17, y, false); }
  stone.color.setRGB(1.5, 1.42, 1.27);
  add(mergeGeometries(stones), stone, [0, 0, 0], always);

  // Teak terraces down both long sides.
  const teak = surf('timber', { color: 0xd79a66, roughness: 0.62 }), boards: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) for (let i = 0; i < 22; i++) boards.push(metric(at(new RoundedBoxGeometry(22, 0.138, 0.06, 2, 0.008), 11.5, s * (15.1 + i * 0.145), DECK + 0.05), 1.7));
  add(mergeGeometries(boards), teak);

  // -- walls and planting ---------------------------------------------------------
  const render = surf('plaster', { color: 0xfffdf6, roughness: 0.9 }, 0.7), cap = surf('plaster', { color: 0xe9ddc8, roughness: 0.7 }, 0.5);
  render.color.setRGB(1.75, 1.66, 1.5); cap.color.setRGB(1.5, 1.36, 1.14);
  const soil = air({ color: 0x2a1c12, roughness: 1 }), walls: THREE.BufferGeometry[] = [], caps: THREE.BufferGeometry[] = [];
  const wall = (ax: number, ay: number, bx: number, by: number, h: number, t: number) => {
    const lx = Math.abs(bx - ax) + t, ly = Math.abs(by - ay) + t, cx = (ax + bx) / 2, cy = (ay + by) / 2;
    walls.push(metric(at(new THREE.BoxGeometry(lx, ly, h), cx, cy, DECK + h / 2), 2.4));
    caps.push(metric(at(new RoundedBoxGeometry(lx + 0.07, ly + 0.07, 0.07, 2, 0.02), cx, cy, DECK + h + 0.03), 1.6));
  };
  const ring = (i: number, h: number, t: number) => {
    const a = X0 - i, b = X1 + i, c = Y + i;
    wall(a, -c, a, c, h, t); wall(b, -c, b, c, h, t); wall(a, c, b, c, h, t); wall(a, -c, b, -c, h, t);
  };
  ring(0, 0.46, 0.16); ring(1.5, 1.55, 0.2);
  add(mergeGeometries(walls), render); add(mergeGeometries(caps), cap);
  const bed = 1.4;
  for (const [cx, cy, sx, sy] of [[(X0 + X1) / 2, Y + 0.75, X1 - X0 + 3, bed], [(X0 + X1) / 2, -Y - 0.75, X1 - X0 + 3, bed], [X0 - 0.75, 0, bed, Y * 2], [X1 + 0.75, 0, bed, Y * 2]])
    add(new THREE.BoxGeometry(sx, sy, 0.1), soil, [cx, cy, DECK + 0.36]);

  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const leaf = (name: string, o: THREE.MeshStandardMaterialParameters = {}, sway = 0.05) =>
    air({ map: venue[`${name}_col`], normalMap: venue[`${name}_nor`], roughness: 0.5, side: THREE.DoubleSide, alphaTest: 0.45, ...o }, { sway, leafy: true });
  const fern = leaf('fern', { color: 0xe2ffc8 }), anth = leaf('anthurium', { color: 0xe6ffd8, roughness: 0.32 }), pach = leaf('pachira', { alphaTest: 0, color: 0xe0ffc6, roughness: 0.36 });
  const pbark = surf('pachira_bark');
  // A spot somewhere along the planting bed, measured clockwise from the near left corner.
  const spot = (f: number, inset: number): [number, number] => {
    const L = X1 - X0, S = Y * 2, t = ((f % 1) + 1) % 1 * 2 * (L + S);
    if (t < L) return [X0 + t, Y + 0.75 + inset]; if (t < L + S) return [X1 + 0.75 + inset, Y - (t - L)];
    if (t < 2 * L + S) return [X1 - (t - L - S), -Y - 0.75 - inset]; return [X0 - 0.75 - inset, -Y + (t - 2 * L - S)];
  };
  const scatter = (parts: [string, THREE.Material][], n: number, size: [number, number], inset: number) => {
    const ms = Array.from({ length: n }, (_, i) => {
      const [x, y] = spot((i + rnd() * 0.8) / n, inset + (rnd() - 0.5) * 0.5), k = size[0] + rnd() * (size[1] - size[0]);
      return new THREE.Matrix4().compose(new THREE.Vector3(x, y, DECK + 0.40), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rnd() * 6.28), new THREE.Vector3(k, k, k * (0.9 + rnd() * 0.3)));
    });
    for (const [part, mat] of parts) {
      const m = new THREE.InstancedMesh(plants[part], mat, n); ms.forEach((q, i) => m.setMatrixAt(i, q));
      m.castShadow = m.receiveShadow = true; m.frustumCulled = false; m.userData.full = n; above.add(m); green.push(m);
    }
  };
  scatter([['fern_a', fern]], 66, [1.2, 2.0], -0.12); scatter([['fern_b', fern]], 52, [1.2, 1.9], 0.16); scatter([['fern_c', fern]], 60, [1.4, 2.1], -0.3);
  scatter([['anthurium_a', anth]], 18, [1.6, 2.4], 0.05); scatter([['anthurium_b', anth]], 14, [1.8, 2.6], 0.2);
  scatter([['pachira_l_leaves', pach], ['pachira_l_bark', pbark]], 12, [1.2, 1.7], 0.2); scatter([['pachira_s_leaves', pach], ['pachira_s_bark', pbark]], 14, [1.4, 2.0], 0.15);

  const palm = buildPalm();
  for (const [x, y, k, r] of [[X0 + 3, Y + 0.7, 1.0, 0.3], [4.5, Y + 0.75, 1.12, 2], [17.5, Y + 0.7, 0.95, 4], [X1 + 0.7, 13, 1.1, 1], [X1 + 0.75, -9.5, 1.0, 3], [21, -Y - 0.7, 1.15, 5], [7, -Y - 0.75, 0.92, 2.4], [X0 - 0.7, -12.5, 1.08, 0.8]]) {
    const g = palm.clone(); g.position.set(x, y, DECK + 0.35); g.rotation.z = r; g.scale.setScalar(k); above.add(g);
  }

  // -- pavilion, where the teams work ------------------------------------------------
  const white = air({ color: 0xf4f3ee, roughness: 0.45 }), steel = air({ color: 0xd9dee0, roughness: 0.22, metalness: 1 }), dark = air({ color: 0x15191b, roughness: 0.35 });
  const navy = air({ color: 0x0b2f55, roughness: 0.6 }), orange = air({ color: 0xee4f12, roughness: 0.42 });
  const pav = new THREE.Group(); pav.position.set(-6.4, 0.6, DECK); above.add(pav);
  add(new RoundedBoxGeometry(4.6, 12.6, 0.2, 3, 0.03), white, [0, 0, 3.12], pav);
  add(metric(new THREE.BoxGeometry(4.3, 12.3, 0.03), 1.7, true), teak, [0, 0, 3.0], pav);
  for (const x of [-1.95, 1.95]) for (const y of [-5.8, -1.95, 1.95, 5.8]) add(post(0.045, 3.02), steel, [x, y, 0], pav);
  add(metric(new THREE.BoxGeometry(0.14, 12.2, 2.95), 1.7), teak, [-2.02, 0, 1.5], pav);
  const banner = air({ roughness: 0.75, map: sign((g, w, h) => {
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#0b2f55'); gr.addColorStop(1, '#0f5f7c'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ff5d14'; g.fillRect(0, h * 0.86, w, h * 0.14); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ff7a3c'; fit(g, 'मत्स्य', w / 2, h * 0.24, h * 0.34, w * 0.8, 700); g.fillStyle = '#fff'; fit(g, 'NIOT AUV COMPETITION', w / 2, h * 0.60, h * 0.36, w * 0.92);
  }, 2048, 512) });
  add(new THREE.PlaneGeometry(7.6, 1.9).rotateX(Math.PI / 2).rotateZ(Math.PI / 2), banner, [-1.93, 0, 1.72], pav);
  const screen = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.2, emissive: 0xffffff, emissiveIntensity: 0.9, emissiveMap: sign((g, w, h) => {
    g.fillStyle = '#06202c'; g.fillRect(0, 0, w, h); g.strokeStyle = '#22e58f'; g.lineWidth = 5; g.beginPath(); for (let i = 0; i < 60; i++) g.lineTo(i * w / 60, h * 0.6 - Math.sin(i * 0.5) * h * 0.12 - Math.sin(i * 1.7) * h * 0.05); g.stroke();
    g.fillStyle = '#ff5d14'; for (let i = 0; i < 9; i++) g.fillRect(w * 0.06 + i * w * 0.1, h * 0.92 - (i * 37 % 60) * h / 320, w * 0.06, (i * 37 % 60) * h / 320);
  }, 256, 160) });
  for (const y of [-4.1, 0, 4.1]) {
    add(new RoundedBoxGeometry(0.85, 2.7, 0.05, 2, 0.015), white, [-0.5, y, 0.76], pav);
    for (const a of [-0.35, 0.35]) for (const b of [-1.2, 1.2]) add(post(0.02, 0.74), steel, [-0.5 + a, y + b, 0], pav);
    for (const b of [-0.75, 0.1]) {
      add(new RoundedBoxGeometry(0.035, 0.62, 0.38, 2, 0.01), dark, [-0.62, y + b, 1.08], pav); add(post(0.02, 0.14), dark, [-0.64, y + b, 0.78], pav);
      add(new THREE.PlaneGeometry(0.58, 0.34).rotateX(Math.PI / 2).rotateZ(Math.PI / 2), screen, [-0.6, y + b, 1.08], pav);
    }
    add(new RoundedBoxGeometry(0.5, 0.75, 0.42, 3, 0.04), y ? orange : dark, [0.9, y + 0.5, 0.21], pav);
    add(new RoundedBoxGeometry(0.36, 0.5, 0.2, 3, 0.03), dark, [-0.45, y + 0.95, 0.88], pav);
  }

  // -- poolside furniture ----------------------------------------------------------------
  const cloth = [0xf7f2e6, 0xee4f12, 0x0f6d94].map((c) => air({ color: c, roughness: 0.95, side: THREE.DoubleSide }, { leafy: true }));
  const canopy = parasol(), lounge = lounger();
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
    const x = 2.6 + i * 5.6, y = s * 16.2;
    const p = new THREE.Group(); p.position.set(x, y, DECK + 0.08); above.add(p);
    add(post(0.024, 2.5), steel, [0, 0, 0], p); add(new THREE.CylinderGeometry(0.26, 0.28, 0.07, 28).rotateX(Math.PI / 2), white, [0, 0, 0.035], p);
    add(canopy, cloth[(i + (s > 0 ? 0 : 1)) % 3], [0, 0, 2.28], p);
    for (const d of [-1.05, 1.05]) {
      const l = new THREE.Group(); l.position.set(d, -s * 0.25, 0); l.rotation.z = s > 0 ? 0 : Math.PI; p.add(l);
      add(lounge.frame, teak, [0, 0, 0], l); add(lounge.pad, cloth[0], [0, 0, 0], l); add(lounge.towel, cloth[1 + ((i + (d > 0 ? 1 : 0)) % 2)], [0, 0, 0], l);
    }
  }
  const tableMat = surf('cafe_table', { roughness: 0.55 }), chairMat = surf('cafe_chair', { roughness: 0.55 });
  for (const [x, y, r] of [[28.6, 14.6, 0.4], [28.9, -14.2, 2.2], [-4.6, 15.2, 1.1]]) {
    const g = new THREE.Group(); g.position.set(x, y, DECK); g.rotation.z = r; above.add(g);
    add(plants.cafe_table, tableMat, [0, 0, 0], g); add(plants.cafe_chair_a, chairMat, [0, 0, 0], g); add(plants.cafe_chair_b, chairMat, [0, 0, 0], g);
  }
  const potM = surf('pot_pot', { roughness: 0.85 }), potL = leaf('pot_leaves', { color: 0xe4ffd0, roughness: 0.35 }, 0.03);
  for (const [x, y, k] of [[-3.9, 7.4, 1.6], [-3.9, -6.2, 1.7], [25.6, 13.6, 1.8], [25.6, -13.6, 1.6], [-0.8, 14.0, 1.5], [24.2, 17.9, 1.9], [-0.8, -14.2, 1.7]]) {
    const g = new THREE.Group(); g.position.set(x, y, DECK); g.scale.setScalar(k); g.rotation.z = x + y; above.add(g);
    add(plants.pot_pot, potM, [0, 0, 0], g); add(plants.pot_leaves, potL, [0, 0, 0], g); add(new THREE.CircleGeometry(0.2, 24), soil, [0, 0, 0.31], g);
  }
  const buoy = surf('lifebuoy', { roughness: 0.6 });
  for (const [x, y, r] of [[6, 13.6, 0], [17, -13.6, Math.PI]]) {
    const g = new THREE.Group(); g.position.set(x, y, DECK); g.rotation.z = r; above.add(g);
    add(post(0.035, 1.55), white, [0, 0, 0], g); add(new RoundedBoxGeometry(0.5, 0.05, 0.5, 2, 0.02), white, [0, 0, 1.25], g); add(plants.lifebuoy, buoy, [0, -0.11, 1.3], g);
  }

  // Starting blocks, numbered, at the far end.
  for (let i = 0; i < 10; i++) {
    const y = y0 + 1.24 + i * 2.48, g = new THREE.Group(); g.position.set(24.62, y, DECK); above.add(g);
    add(new RoundedBoxGeometry(0.5, 0.5, 0.42, 3, 0.03), white, [0.06, 0, 0.25], g);
    add(new RoundedBoxGeometry(0.64, 0.56, 0.05, 3, 0.02), i % 2 ? navy : orange, [-0.02, 0, 0.5], g).rotation.y = -0.13;
    add(new THREE.PlaneGeometry(0.34, 0.34).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2), air({ roughness: 0.6, map: sign((c, w, h) => { c.fillStyle = '#f4f3ee'; c.fillRect(0, 0, w, h); c.fillStyle = '#0b2f55'; c.textAlign = 'center'; c.textBaseline = 'middle'; fit(c, String(10 - i), w / 2, h * 0.56, h * 1.05, w, 700); }, 96, 96) }), [-0.195, 0, 0.25], g);
  }
  // Scoreboard.
  const board = document.createElement('canvas'); board.width = 1024; board.height = 400;
  const boardTex = new THREE.CanvasTexture(board); boardTex.colorSpace = THREE.SRGBColorSpace; boardTex.anisotropy = 8;
  const led = new THREE.MeshStandardMaterial({ color: 0x020304, roughness: 0.35, emissive: 0xffffff, emissiveMap: boardTex, emissiveIntensity: 1.5 });
  const sb = new THREE.Group(); sb.position.set(30.4, 0, DECK); above.add(sb);
  add(new RoundedBoxGeometry(0.28, 6.7, 2.8, 3, 0.05), dark, [0, 0, 3.0], sb); for (const y of [-2.7, 2.7]) add(post(0.09, 1.8), steel, [0.05, y, 0], sb);
  add(new THREE.PlaneGeometry(6.4, 2.5).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2), led, [-0.15, 0, 3.0], sb);
  let shown = '';
  const score = (points: number, clock: string) => {
    const key = `${points}|${clock}`; if (key === shown) return; shown = key;
    const g = board.getContext('2d'), w = 1024, h = 400; g.fillStyle = '#02141d'; g.fillRect(0, 0, w, h); g.textBaseline = 'middle';
    g.textAlign = 'left'; g.fillStyle = '#ff6a22'; fit(g, 'MATSYA 7', 46, 82, 118, 560, 700); g.textAlign = 'right'; g.fillStyle = '#9fd8e6'; fit(g, clock, w - 46, 82, 118, 340);
    g.fillStyle = '#ffffff'; fit(g, String(points), w - 46, 268, 270, 900, 700); g.textAlign = 'left'; g.fillStyle = '#9fd8e6'; fit(g, 'SCORE', 46, 330, 92, 300);
    g.fillStyle = 'rgba(0,0,0,0.30)'; for (let i = 0; i < h; i += 5) g.fillRect(0, i, w, 1.6); for (let i = 0; i < w; i += 5) g.fillRect(i, 0, 1.6, h);
    boardTex.needsUpdate = true;
  };
  score(0, '5:00');

  // Backstroke flags over both ends.
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.Float32BufferAttribute([0, -0.13, 0, 0, 0.13, 0, 0, 0, -0.36], 3)); tri.setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
  const flags = new THREE.InstancedMesh(tri, air({ roughness: 0.9, side: THREE.DoubleSide }, { leafy: true }), 124), m4 = new THREE.Matrix4(), col = new THREE.Color(), hues = [0xee4f12, 0xf7f2e6, 0x0f6d94, 0xffb627];
  for (let k = 0; k < 2; k++) {
    const x = k ? 18.9 : 5.0, z = (y: number) => 1.85 + (y / 12.6) ** 2 * 0.45, pts: P3[] = Array.from({ length: 13 }, (_, i) => { const y = -13.2 + i * 2.2; return [x, y, z(y)]; });
    for (let i = 0; i < 62; i++) { const y = -12.2 + i * 0.4; flags.setMatrixAt(k * 62 + i, m4.makeRotationY((rnd() - 0.5) * 0.7).setPosition(x, y, z(y))); flags.setColorAt(k * 62 + i, col.set(hues[i % 4])); }
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 40, 0.006, 6), white, [0, 0, 0], always);
    for (const s of [-1, 1]) add(post(0.025, 2.15), steel, [x, s * 13.2, DECK], always);
  }
  flags.castShadow = true; always.add(flags);

  const crane = buildCrane(orange, steel, dark);
  above.add(crane.group);
  const thin = (f: number) => { for (const m of green) m.count = Math.max(1, Math.round(m.userData.full * f)); };
  return { above, always, crane, score, thin };
}

/** A date palm: ringed trunk and a crown of arching fronds, each with its own leaflets. */
function buildPalm() {
  const g = new THREE.Group(), H = 5.6, trunkG = new THREE.CylinderGeometry(0.15, 0.24, H, 20, 60, true).rotateX(Math.PI / 2).translate(0, 0, H / 2);
  const p = trunkG.getAttribute('position') as THREE.BufferAttribute, uv = trunkG.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i), t = z / H, k = 1 + 0.07 * Math.pow(Math.abs(Math.sin(z * 13)), 3) + (t < 0.08 ? (0.08 - t) * 4 : 0), bend = 0.55 * t * t;
    p.setXY(i, p.getX(i) * k + bend, p.getY(i) * k); uv.setXY(i, uv.getX(i) * 1.5, z / 1.6);
  }
  trunkG.computeVertexNormals();
  const trunk = new THREE.Mesh(trunkG, air({ map: venue.bark_col, normalMap: venue.bark_nor, roughness: 0.95, color: 0xd9c8ae }));
  const pos: number[] = [], nor: number[] = [], col: number[] = []; let s = 5; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const O = new THREE.Vector3(), T = new THREE.Vector3(), S = new THREE.Vector3(), U_ = new THREE.Vector3(), c = new THREE.Color(), n = new THREE.Vector3();
  const quad = (a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3, e: THREE.Vector3, q: THREE.Color) => {
    n.crossVectors(b.clone().sub(a), d.clone().sub(a)).normalize();
    for (const v of [a, b, d, b, e, d]) { pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z * 0.6 + 0.4); col.push(q.r, q.g, q.b); }
  };
  for (let f = 0; f < 30; f++) {
    const az = f * 2.39996 + r() * 0.3, age = f / 29, up = THREE.MathUtils.lerp(1.35, -0.35, Math.pow(age, 0.85)), L = 2.5 + r() * 0.7, droop = 0.9 + age * 0.55;
    const R = new THREE.Vector3(Math.cos(az), Math.sin(az), 0); S.set(-Math.sin(az), Math.cos(az), 0); O.set(0, 0, 0);
    const N = 34, tone = age > 0.86 ? new THREE.Color(0.24, 0.17, 0.06) : new THREE.Color().setHSL(0.25 + r() * 0.035, 0.56, 0.105 + (1 - age) * 0.045);
    for (let i = 0; i < N; i++) {
      const t = i / N, ang = up - droop * t * t * 1.7, next = O.clone().addScaledVector(T.copy(R).multiplyScalar(Math.cos(ang)).setZ(Math.sin(ang)), L / N);
      U_.crossVectors(T, S).normalize(); if (U_.z < 0) U_.negate();
      const w = 0.016 * (1 - t) + 0.003; c.copy(tone).multiplyScalar(1.25);
      quad(O.clone().addScaledVector(S, -w), O.clone().addScaledVector(S, w), next.clone().addScaledVector(S, -w), next.clone().addScaledVector(S, w), c);
      if (t > 0.10) for (const side of [-1, 1]) {
        const len = 0.62 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.14)), 0.6) * (0.85 + r() * 0.3), hang = 0.18 + age * 0.35 + r() * 0.12;
        const dir = S.clone().multiplyScalar(side * 0.86).addScaledVector(T, 0.52).addScaledVector(U_, 0.22).normalize();
        const a = O.clone(), m = a.clone().addScaledVector(dir, len * 0.5), e = a.clone().addScaledVector(dir, len); m.z -= hang * len * 0.18; e.z -= hang * len * 0.85;
        const wide = T.clone().multiplyScalar(0.025); c.copy(tone).multiplyScalar(0.8 + r() * 0.5);
        quad(a.clone().sub(wide.clone().multiplyScalar(0.5)), a.clone().add(wide.clone().multiplyScalar(0.5)), m.clone().sub(wide), m.clone().add(wide), c);
        quad(m.clone().sub(wide), m.clone().add(wide), e.clone(), e.clone().addScaledVector(T, 0.004), c.multiplyScalar(1.12));
      }
      O.copy(next);
    }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); cg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const crown = new THREE.Mesh(cg, air({ vertexColors: true, roughness: 0.42, side: THREE.DoubleSide }, { sway: 0.018, leafy: true }));
  crown.position.set(0.55, 0, H - 0.05);
  const boss = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12).scale(1, 1, 1.5), air({ color: 0x6b5230, roughness: 1 })); boss.position.set(0.54, 0, H - 0.1);
  for (const m of [trunk, crown, boss]) { m.castShadow = m.receiveShadow = true; g.add(m); }
  return g;
}

/** Eight-panel canopy with a sagging hem. */
function parasol() {
  const g = new THREE.BufferGeometry(), R = 1.7, N = 8, M = 7, v: number[] = [];
  const pt = (a: number, t: number): P3 => {
    const k = ((a / (Math.PI * 2)) * N) % 1, sag = Math.sin(k * Math.PI), rr = R * t * (1 - 0.055 * sag * t);
    return [Math.cos(a) * rr, Math.sin(a) * rr, 0.46 * (1 - Math.pow(t, 1.25)) - 0.045 * sag * t * t - (t > 0.97 ? 0.16 : 0)];
  };
  const A = N * 6, rows = [...Array.from({ length: M }, (_, i) => (i / M) * 0.965), 0.965, 0.9701];
  for (let i = 0; i < A; i++) for (let j = 0; j < rows.length - 1; j++) {
    const a = (i / A) * Math.PI * 2, b = ((i + 1) / A) * Math.PI * 2 - (i === A - 1 ? 1e-6 : 0), p = [pt(a, rows[j]), pt(b, rows[j]), pt(a, rows[j + 1]), pt(b, rows[j + 1])];
    v.push(...p[0], ...p[2], ...p[1], ...p[1], ...p[2], ...p[3]);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
  return g;
}

function lounger() {
  const f: THREE.BufferGeometry[] = [], box = (x: number, y: number, z: number, px: number, py: number, pz: number, rx = 0) => metric(at(new RoundedBoxGeometry(x, y, z, 2, 0.012).rotateX(rx), px, py, pz), 1.2, true);
  for (const s of [-0.3, 0.3]) { f.push(box(0.05, 1.95, 0.07, s, 0, 0.27)); for (const y of [-0.85, 0.75]) f.push(box(0.05, 0.06, 0.26, s, y, 0.13)); }
  for (let i = 0; i < 12; i++) f.push(box(0.6, 0.07, 0.02, 0, -0.9 + i * 0.1, 0.315));
  const pad = mergeGeometries([at(new RoundedBoxGeometry(0.6, 1.24, 0.075, 4, 0.035), 0, -0.34, 0.365), at(new RoundedBoxGeometry(0.6, 0.8, 0.075, 4, 0.035).rotateX(0.75), 0, 0.555, 0.635)]);
  const towel = at(new RoundedBoxGeometry(0.46, 0.5, 0.018, 2, 0.008), 0.02, -0.62, 0.41);
  return { frame: mergeGeometries(f), pad, towel };
}

/** The hoist that lowers Matsya into the water at the start of a run. */
function buildCrane(paint: THREE.Material, steel: THREE.Material, dark: THREE.Material) {
  const group = new THREE.Group();
  const add = (g: THREE.BufferGeometry, m: THREE.Material, p: P3) => { const o = new THREE.Mesh(g, m); o.position.set(...p); o.castShadow = o.receiveShadow = true; group.add(o); return o; };
  const beam = (a: P3, b: P3, w: number, h: number, m = paint) => {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), o = add(new RoundedBoxGeometry(d.length(), w, h, 2, 0.012), m, [0, 0, 0]);
    o.position.copy(A).addScaledVector(d, 0.5); o.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.normalize());
  };
  beam([-1.9, 0, DECK], [-1.9, 0, 2.85], 0.16, 0.16); beam([-2.05, 0, 2.78], [0.16, 0, 3.02], 0.12, 0.15); beam([-1.88, 0, 1.55], [-0.75, 0, 2.86], 0.07, 0.09);
  for (const s of [-1, 1]) { beam([-3.1, s * 0.62, DECK + 0.08], [-1.35, s * 0.62, DECK + 0.08], 0.1, 0.1); for (const x of [-3.0, -1.45]) add(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 20), dark, [x, s * 0.7, DECK + 0.07]); }
  beam([-3.0, -0.6, DECK + 0.1], [-3.0, 0.6, DECK + 0.1], 0.1, 0.1); beam([-1.9, -0.6, DECK + 0.1], [-1.9, 0.6, DECK + 0.1], 0.14, 0.12); beam([-2.95, 0, DECK + 0.1], [-1.95, 0, 2.1], 0.06, 0.06, steel);
  add(new RoundedBoxGeometry(0.34, 0.3, 0.3, 3, 0.03), dark, [-2.15, 0, 1.35]); add(new THREE.CylinderGeometry(0.1, 0.1, 0.24, 24), steel, [-2.15, 0, 1.62]);
  add(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 24), steel, [0.02, 0, 2.98]);
  for (let i = 0; i < 4; i++) add(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 24).rotateX(Math.PI / 2), dark, [-2.75, 0, DECK + 0.2 + i * 0.105]);
  const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 1, 6).rotateX(Math.PI / 2).translate(0, 0, -0.5), steel);
  cable.position.set(0, 0, 3.02);
  group.add(cable);
  return { group, cable };
}

/** A rubber duck. There is always one. */
export function buildDuck() {
  const y = underwater(new THREE.MeshStandardMaterial({ color: 0xffc310, roughness: 0.3 }), { spec: 0.6 });
  const o = underwater(new THREE.MeshStandardMaterial({ color: 0xf2661c, roughness: 0.35 })), k = underwater(new THREE.MeshStandardMaterial({ color: 0x0b1013, roughness: 0.15 }));
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, p: number[], s = [1, 1, 1]) => {
    const e = new THREE.Mesh(geo, m); e.position.set(p[0], p[1], p[2]); e.scale.set(s[0], s[1], s[2]); e.castShadow = true; g.add(e); return e;
  };
  const ball = new THREE.SphereGeometry(1, 28, 20);
  add(ball, y, [0, 0, 0.02], [0.17, 0.125, 0.095]);
  add(new THREE.ConeGeometry(0.07, 0.13, 20).rotateZ(Math.PI / 2), y, [-0.155, 0, 0.085]).rotation.y = 0.7;
  add(ball, y, [0.08, 0, 0.165], [0.085, 0.08, 0.08]);
  add(ball, o, [0.172, 0, 0.155], [0.04, 0.042, 0.014]);
  for (const s of [-1, 1]) { add(ball, k, [0.138, s * 0.046, 0.19], [0.012, 0.012, 0.015]); add(ball, y, [-0.03, s * 0.105, 0.05], [0.085, 0.03, 0.05]); }
  return g;
}
