import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TILE_GLSL, underwater } from '../render/materials';
import { POOL, U } from '../render/uniforms';

const W = POOL.x1 - POOL.x0, D = POOL.y1 - POOL.y0, H = -POOL.floor;

/**
 * Artwork for the tiled decoration: a Matsya medallion for the floor, the
 * lettering for the end walls and the depth marks. The shader re-samples it one
 * mosaic tessera at a time, so it reads as laid tile rather than a sticker.
 */
function mosaicAtlas(): THREE.CanvasTexture {
  const S = 2048, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  // -- medallion, top-left 1024 square
  const navy = '#0b2f55', deep = '#0f5f8c', aqua = '#49b7c9', orange = '#f2661c', cream = '#f3ead3';
  g.save();
  g.translate(512, 512);
  const disc = (r: number, col: string) => { g.fillStyle = col; g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); };
  disc(505, navy); disc(478, cream); disc(460, navy);
  for (let i = 0; i < 48; i++) {
    g.save(); g.rotate((i / 48) * Math.PI * 2);
    g.fillStyle = i % 2 ? aqua : deep;
    g.beginPath(); g.moveTo(0, -452); g.lineTo(26, -396); g.lineTo(-26, -396); g.fill();
    g.restore();
  }
  disc(384, cream); disc(370, deep);
  g.save(); g.beginPath(); g.arc(0, 0, 370, 0, 7); g.clip();
  for (let y = -330; y < 400; y += 66) {
    for (let x = -420; x < 440; x += 92) {
      const ox = ((y / 66) & 1) * 46;
      g.lineWidth = 11; g.strokeStyle = y > 60 ? '#1b7ba8' : '#146c9a';
      g.beginPath(); g.arc(x + ox, y, 40, Math.PI, 0); g.stroke();
    }
  }
  g.restore();
  // the fish
  const body = () => {
    g.beginPath(); g.moveTo(-268, 12);
    g.bezierCurveTo(-190, -150, 40, -170, 168, -24);
    g.bezierCurveTo(205, -62, 250, -112, 296, -128);
    g.bezierCurveTo(270, -50, 270, 46, 300, 128);
    g.bezierCurveTo(250, 108, 206, 66, 168, 30);
    g.bezierCurveTo(40, 168, -190, 158, -268, 12); g.closePath();
  };
  g.fillStyle = cream; g.lineWidth = 34; g.strokeStyle = cream; body(); g.stroke(); g.fill();
  g.fillStyle = orange; body(); g.fill();
  g.save(); body(); g.clip();
  g.strokeStyle = cream; g.lineWidth = 9;
  for (let i = 0; i < 6; i++) for (let k = -4; k < 5; k++) {
    g.beginPath(); g.arc(-70 + i * 46, k * 44 + (i % 2) * 22, 26, -Math.PI / 2, Math.PI / 2); g.stroke();
  }
  g.fillStyle = navy; g.fillRect(-146, -200, 14, 400);
  g.restore();
  g.fillStyle = orange; g.strokeStyle = cream; g.lineWidth = 16;
  g.beginPath(); g.moveTo(-90, -112); g.bezierCurveTo(-40, -206, 60, -206, 92, -176);
  g.bezierCurveTo(66, -150, 60, -120, 66, -98); g.closePath(); g.stroke(); g.fill();
  g.fillStyle = cream; g.beginPath(); g.arc(-192, -22, 25, 0, 7); g.fill();
  g.fillStyle = navy; g.beginPath(); g.arc(-196, -22, 13, 0, 7); g.fill();
  g.restore();
  // -- wall lettering, strips in the lower half
  g.fillStyle = navy; g.textBaseline = 'middle'; g.textAlign = 'center';
  const strip = (row: number, text: string, font: string) => {
    g.font = font; g.save(); g.translate(S / 2, 1024 + row * 170 + 93);
    const w = g.measureText(text).width, m = Math.min(1, (S - 40) / w);
    g.scale(m, 1); g.fillText(text, 0, 6); g.restore();
  };
  strip(0, 'NIOT  AUV  COMPETITION', '700 205px Teko');
  strip(1, 'मत्स्य   MATSYA 7', '700 170px Teko');
  g.font = '700 190px Teko'; g.textAlign = 'left'; g.fillText('3.0 m', 1080, 130);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false;
  t.anisotropy = 8;
  return t;
}

const HEAD = /* glsl */`
uniform sampler2D uAtlas;
${TILE_GLSL}
float band(float v, float half_) { float w = fwidth(v) + 1e-4; return 1.0 - smoothstep(half_ - w, half_ + w, abs(v)); }
vec4 atlas(vec2 uv, vec2 uvq) { return textureGrad(uAtlas, uvq, dFdx(uv), dFdy(uv)); }
`;

// Runs once albedo, roughness and the view-space normal exist.
const SURFACE = /* glsl */`
{
  vec3 wn = inverseTransformDirection(normal, viewMatrix);
  vec2 p; vec3 tu, tv; float flr = step(0.5, wn.z);
  if (flr > 0.5) { p = vWP.xy - vec2(${POOL.x0}, ${POOL.y0}); tu = vec3(1,0,0); tv = vec3(0,1,0); }
  else if (abs(wn.x) > 0.5) { p = vec2(vWP.y - (${POOL.y0}), vWP.z + 3.0); tu = vec3(0,1,0); tv = vec3(0,0,1); }
  else { p = vec2(vWP.x - (${POOL.x0}), vWP.z + 3.0); tu = vec3(1,0,0); tv = vec3(0,0,1); }

  const float T = 0.124;
  float dark = 0.0;
  float lane = mod(p.y, 2.48) - 1.24;                       // floor lanes run down the course
  if (flr > 0.5) {
    float run = smoothstep(1.98, 2.0, p.x) * (1.0 - smoothstep(22.8, 22.82, p.x));
    dark = band(lane, T) * run;
    dark = max(dark, band(lane, 0.5) * max(band(p.x - 2.1, T), band(p.x - 22.7, T)));
  } else if (abs(wn.x) > 0.5) {                             // turn targets on the end walls
    float l = mod(p.x, 2.48) - 1.24;
    float letters = step(abs(vWP.y), 6.3);
    dark = max(band(l, T) * (1.0 - smoothstep(1.9, 1.91, p.y)), band(l, 0.5) * band(p.y - 1.55, T));
    if (letters > 0.5) dark = band(l, T) * (1.0 - smoothstep(0.86, 0.87, p.y));
  }

  // Mosaic decoration
  vec4 deco = vec4(0.0); const float M = 0.031;
  vec2 q = (floor(p / M) + 0.5) * M;
  if (flr > 0.5) {
    vec2 c = vec2(12.4, 12.4);
    vec2 uv = (p - c) / 4.6 + 0.5, uq = (q - c) / 4.6 + 0.5;
    uv = vec2(1.0 - uv.y, 1.0 - uv.x); uq = vec2(1.0 - uq.y, 1.0 - uq.x);
    if (all(greaterThan(uq, vec2(0.0))) && all(lessThan(uq, vec2(1.0)))) deco = atlas(uv * 0.5, uq * 0.5);
  } else if (abs(wn.x) > 0.5) {
    float s = -sign(wn.x);                                  // mirror so both ends read correctly
    vec2 uv = vec2(0.5 - s * (p.x - 12.4) / 11.6, (2.42 - p.y) / 0.96);
    vec2 uq = vec2(0.5 - s * (q.x - 12.4) / 11.6, (2.42 - q.y) / 0.96);
    if (all(greaterThan(uq, vec2(0.0))) && all(lessThan(uq, vec2(1.0)))) {
      float row = s > 0.0 ? 0.0 : 1.0;
      vec2 k = vec2(1.0, 170.0 / 2048.0), o = vec2(0.0, (1032.0 + row * 170.0) / 2048.0);
      deco = atlas(uv * k + o, uq * k + o);
    }
  } else {
    float s = sign(wn.y), m = mod(p.x, 6.2) - 3.1, mq = mod(q.x, 6.2) - 3.1;
    vec2 uv = vec2(0.5 - s * m / 1.1, (2.56 - p.y) / 0.36), uq = vec2(0.5 - s * mq / 1.1, (2.56 - q.y) / 0.36);
    if (all(greaterThan(uq, vec2(0.0))) && all(lessThan(uq, vec2(1.0))))
      deco = atlas(uv * vec2(0.24, 0.09) + vec2(0.52, 0.015), uq * vec2(0.24, 0.09) + vec2(0.52, 0.015));
  }

  // The waterline course and the decoration are laid in small tesserae.
  float line = (flr > 0.5) ? 0.0 : step(2.628, p.y);
  float fine = max(line, step(0.02, deco.a));
  float ts = mix(T, M, fine);
  vec2 g = p / ts, w = fwidth(p) / ts + 0.01;
  vec2 id = floor(g), f = fract(g) - 0.5;
  float near_ = 1.0 - smoothstep(0.15, 0.7, max(w.x, w.y));
  float grout = groutMask(g, w, mix(26.0, 11.0, fine));
  float rnd = h21(id + 7.0 * fine), rnd2 = h21(id.yx + 3.1);

  vec3 pale = mix(vec3(0.40, 0.54, 0.58), vec3(0.50, 0.62, 0.64), rnd);
  pale *= mix(1.0, 0.90 + 0.10 * vnoise(p * 0.9), 1.0);
  vec3 navy = mix(vec3(0.012, 0.045, 0.12), vec3(0.018, 0.065, 0.16), rnd);
  vec3 col = mix(pale, navy, dark);
  vec3 strip_ = mix(vec3(0.02, 0.13, 0.30), vec3(0.05, 0.36, 0.52), rnd * rnd);
  strip_ = mix(strip_, vec3(0.55, 0.78, 0.80), step(0.86, rnd2));
  col = mix(col, strip_, line);
  col = mix(col, deco.rgb * (0.82 + 0.3 * rnd), deco.a);
  // Silt gathers along the foot of the walls.
  float edge = (flr > 0.5) ? min(min(p.x, 24.8 - p.x), min(p.y, 24.8 - p.y)) : p.y;
  col *= mix(0.72, 1.0, smoothstep(0.0, 0.5, edge + 0.22 * vnoise(p * 3.0)));
  col = mix(col, vec3(0.42, 0.50, 0.50) * (0.8 + 0.2 * vnoise(p * 5.0)), grout * 0.85);
  diffuseColor.rgb = col;
  roughnessFactor = mix(0.16 + 0.14 * rnd2, 0.85, grout);

  // Pillowed edges and a slightly different tilt on every tile.
  vec2 e = sign(f) * smoothstep(0.40, 0.5, abs(f)) * 0.55;
  vec2 tilt = (vec2(rnd, rnd2) - 0.5) * 0.035;
  wn = normalize(wn + (tu * (e.x + tilt.x) + tv * (e.y + tilt.y)) * near_);
  normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
}
`;

function quad(o: number[], a: number[], b: number[]) {
  const g = new THREE.BufferGeometry();
  const O = new THREE.Vector3(...o), A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const n = new THREE.Vector3().crossVectors(A, B).normalize();
  const pts = [O, O.clone().add(A), O.clone().add(A).add(B), O.clone().add(B)];
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flatMap((p) => p.toArray()), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 2, 3].flatMap(() => n.toArray()), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** Everything that belongs to the pool itself. */
export function buildPool(): THREE.Group {
  const group = new THREE.Group();
  const { x0, x1, y0, y1, floor } = POOL;
  const shell = mergeGeometries([
    quad([x0, y0, floor], [W, 0, 0], [0, D, 0]),
    flip(quad([x1, y0, floor], [0, D, 0], [0, 0, H])),
    quad([x0, y0, floor], [0, D, 0], [0, 0, H]),
    flip(quad([x0, y0, floor], [W, 0, 0], [0, 0, H])),
    quad([x0, y1, floor], [W, 0, 0], [0, 0, H]),
  ]);
  const tiles = new THREE.Mesh(shell, underwater(new THREE.MeshStandardMaterial({ roughness: 0.25, envMapIntensity: 0.6 }), {
    spec: 0.45, head: HEAD, surface: SURFACE, uniforms: { uAtlas: { value: mosaicAtlas() } },
  }));
  tiles.receiveShadow = true;
  group.add(tiles);

  const steel = underwater(new THREE.MeshStandardMaterial({ color: 0xc3ccd0, metalness: 1, roughness: 0.24 }));
  const dark = underwater(new THREE.MeshStandardMaterial({ color: 0x1b2a30, roughness: 0.7 }));
  const white = underwater(new THREE.MeshStandardMaterial({ color: 0xe6ecec, roughness: 0.4 }));
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, cast = true) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z); o.castShadow = cast; o.receiveShadow = true;
    group.add(o);
    return o;
  };

  // Underwater lights, five down each side.
  const ring = new THREE.TorusGeometry(0.17, 0.022, 12, 40).rotateX(Math.PI / 2);
  const lens = new THREE.SphereGeometry(0.3, 32, 12, 0, Math.PI * 2, 0, 0.56).translate(0, -0.262, 0);
  const lensMat = new THREE.MeshStandardMaterial({ color: 0xcfeaf0, roughness: 0.08, emissive: 0xd8f4ff, emissiveIntensity: 0.12 });
  underwater(lensMat);
  group.userData.lens = lensMat;
  for (let i = 0; i < 10; i++) {
    const side = i < 5 ? 1 : -1, x = x0 + W * (((i % 5) + 0.5) / 5), y = side * 12.4, z = -1.15;
    add(ring, steel, x, y - side * 0.012, z, false);
    const l = add(lens, lensMat, x, y, z, false);
    if (side > 0) l.rotation.z = Math.PI;
    U.uLampPos.value[i].set(x, y - side * 0.1, z);
  }
  // Main drains and return inlets.
  const slat = new THREE.BoxGeometry(0.5, 0.018, 0.012);
  for (const [x, y] of [[6, 7.3], [6, -8.6], [19.4, 8.7], [13.8, -10.5]]) {
    add(new THREE.BoxGeometry(0.6, 0.6, 0.008), dark, x, y, floor + 0.004, false);
    const rim = new THREE.InstancedMesh(slat, steel, 15), m = new THREE.Matrix4();
    for (let i = 0; i < 15; i++) rim.setMatrixAt(i, m.makeTranslation(x, y - 0.25 + i * 0.0357, floor + 0.016));
    rim.receiveShadow = true;
    group.add(rim);
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(0.62, 0.03, 0.026), steel, x, y + s * 0.3, floor + 0.013, false);
      add(new THREE.BoxGeometry(0.03, 0.62, 0.026), steel, x + s * 0.3, y, floor + 0.013, false);
    }
  }
  const inlet = new THREE.CylinderGeometry(0.055, 0.065, 0.02, 24);
  const hole = new THREE.CylinderGeometry(0.028, 0.028, 0.024, 16);
  for (let i = 0; i < 12; i++) {
    const s = i % 2 ? 1 : -1, x = 1.3 + i * 1.95;
    add(inlet, white, x, s * 12.39, -2.3, false);
    add(hole, dark, x, s * 12.388, -2.3, false);
  }
  // Ladders.
  for (const [x, s] of [[1.2, 1], [22.4, 1], [1.2, -1], [22.4, -1]]) {
    const parts: THREE.BufferGeometry[] = [];
    for (const d of [-0.25, 0.25]) {
      const path = new THREE.CatmullRomCurve3([
        [d, 0.55, 0.22], [d, 0.5, 0.75], [d, 0.2, 0.98], [d, -0.12, 0.75], [d, -0.16, 0.2], [d, -0.16, -1.3], [d, -0.04, -1.42],
      ].map((p) => new THREE.Vector3(...(p as [number, number, number]))), false, 'catmullrom', 0.2);
      parts.push(new THREE.TubeGeometry(path, 60, 0.021, 10));
    }
    for (const z of [-0.3, -0.62, -0.94, -1.26]) parts.push(new THREE.BoxGeometry(0.5, 0.09, 0.028).translate(0, -0.16, z));
    const g = mergeGeometries(parts.map((p) => p.toNonIndexed()));
    const l = add(g, steel, x, s * 12.4, 0);
    if (s < 0) l.rotation.z = Math.PI;
  }
  group.add(laneRopes());
  return group;
}

function flip(g: THREE.BufferGeometry) {
  const i = g.index.array;
  for (let k = 0; k < i.length; k += 3) { const t = i[k]; (i as any)[k] = i[k + 1]; (i as any)[k + 1] = t; }
  const n = g.getAttribute('normal');
  for (let k = 0; k < n.count; k++) n.setXYZ(k, -n.getX(k), -n.getY(k), -n.getZ(k));
  return g;
}

/** Two racing lane ropes near the side walls, clear of everywhere the gate can spawn. */
function laneRopes() {
  const disc = new THREE.CylinderGeometry(0.062, 0.062, 0.085, 18).rotateZ(Math.PI / 2);
  const mat = underwater(new THREE.MeshStandardMaterial({ roughness: 0.35 }), { afloat: true });
  const n = 236, mesh = new THREE.InstancedMesh(disc, mat, n * 2), m = new THREE.Matrix4(), c = new THREE.Color();
  for (let i = 0; i < n * 2; i++) {
    const s = i < n ? 1 : -1, k = i % n, x = -0.8 + k * 0.1045;
    mesh.setMatrixAt(i, m.makeTranslation(x, s * 11.45, 0.005));
    const band = Math.floor(k / 12);
    c.set(k < 48 || k > n - 48 ? 0xf2661c : band % 2 ? 0xf4f6f2 : 0x1266b0);
    mesh.setColorAt(i, c);
  }
  mesh.castShadow = true;
  mesh.name = 'ropes';
  return mesh;
}
