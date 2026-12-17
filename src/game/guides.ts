import * as THREE from 'three';
import { guideMaterial } from '../render/fx';
import type { Pipeline } from '../render/pipeline';
import { pick } from '../render/uniforms';
import { CRADLE, TUBE } from './vehicle';
import type { Game } from './game';

const ORANGE = new THREE.Color(1.6, 0.36, 0.03), MINT = new THREE.Color(0.15, 1.8, 0.85);

/** Aim line, drop column, gripper bracket and the rings that mark a score. */
export class Guides {
  private line: THREE.Mesh; private spot: THREE.Mesh; private column: THREE.Mesh; private landing: THREE.Mesh;
  private bracket: THREE.Mesh; private trays: THREE.Mesh[] = [];
  private rings: { mesh: THREE.Mesh; t: number }[] = [];
  private drops: THREE.Points; private dropT = -9;

  constructor(pipe: Pipeline, private game: Game) {
    const add = (g: THREE.BufferGeometry, frag: string, extra = {}) => {
      const m = new THREE.Mesh(g, guideMaterial(pipe, 0xffffff, frag, extra));
      m.visible = false; m.frustumCulled = false; pipe.fx.add(m);
      return m;
    };
    this.line = add(new THREE.CylinderGeometry(0.006, 0.006, 1, 8, 1, true).rotateZ(-Math.PI / 2).translate(0.5, 0, 0),
      'float L = uLen; a = step(0.42, fract(vUv.y * L * 5.0 - uTime * 2.2)) * smoothstep(0.0, 0.12, vUv.y) * 0.75;', { uLen: { value: 1 } });
    (this.line.material as THREE.ShaderMaterial).uniforms.uThrough.value = 0.3;
    this.spot = add(new THREE.PlaneGeometry(0.5, 0.5).rotateY(-Math.PI / 2),
      `vec2 q = vUv * 2.0 - 1.0; float r = length(q), w = fwidth(r) * 1.5; a = (1.0 - smoothstep(0.02, 0.02 + w, abs(r - 0.30))) + (1.0 - smoothstep(0.035, 0.035 + w, r));
       vec2 c = abs(q); a += (1.0 - smoothstep(0.012, 0.012 + w, min(c.x, c.y))) * step(0.34, r) * step(r, 0.52);`);
    this.column = add(new THREE.CylinderGeometry(0.035, 0.035, 1, 20, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5),
      'a = 0.16 + 0.35 * step(0.6, fract(vUv.y * uLen * 4.0 + uTime * 1.6));', { uLen: { value: 1 } });
    this.landing = add(new THREE.PlaneGeometry(0.5, 0.5),
      'vec2 q = vUv * 2.0 - 1.0; float r = length(q), w = fwidth(r) * 1.5, p = fract(uTime * 0.8); a = (1.0 - smoothstep(0.03, 0.03 + w, abs(r - 0.42))) + (1.0 - smoothstep(0.02, 0.02 + w, abs(r - p * 0.42))) * (1.0 - p) + (1.0 - smoothstep(0.05, 0.05 + w, r));');
    this.bracket = add(new THREE.PlaneGeometry(0.34, 0.34),
      'vec2 q = abs(vUv * 2.0 - 1.0); float m = max(q.x, q.y), w = fwidth(m) * 1.5; a = (1.0 - smoothstep(0.05, 0.05 + w, abs(m - 0.86))) * step(0.48, min(q.x, q.y) + 0.0) + 0.06;');
    for (let i = 0; i < 2; i++) this.trays.push(add(new THREE.BoxGeometry(0.54, 0.366, 0.9).translate(0, 0, 0.45),
      'a = 0.30 * pow(1.0 - vUv.y, 2.5) * (0.75 + 0.25 * sin(uTime * 4.0)) * step(0.001, abs(dFdx(vC.z)) + abs(dFdy(vC.z)));'));
    for (let i = 0; i < 5; i++) this.rings.push({
      t: 9, mesh: add(new THREE.PlaneGeometry(3, 3),
        'float r = length(vUv * 2.0 - 1.0), e = 1.0 - pow(1.0 - uK, 2.6); a = (1.0 - smoothstep(0.0, 0.10 * (1.0 - uK) + 0.012, abs(r - e * 0.95))) * pow(1.0 - uK, 1.4) * 1.6;', { uK: { value: 1 } }),
    });
    // Splash droplets above the surface.
    const n = 2600, v = new Float32Array(n * 3), s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 7, k = Math.random();
      v[i * 3] = Math.cos(a) * (0.5 + k * 2.6); v[i * 3 + 1] = Math.sin(a) * (0.5 + k * 2.6); v[i * 3 + 2] = (1.2 + Math.random() * 4.6) * (1.15 - k * 0.6); s[i] = i < 160 ? 5 + Math.random() * 9 : 0.16 + Math.pow(Math.random(), 4) * 0.9;
      if (i < 160) { v[i * 3] *= 0.45; v[i * 3 + 1] *= 0.45; v[i * 3 + 2] *= 0.5; }
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(v, 3)).setAttribute('aS', new THREE.BufferAttribute(s, 1));
    this.drops = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, uniforms: { ...pick('uTime', 'uNight'), uT0: { value: 0 }, uPow: { value: 1 }, uP: { value: new THREE.Vector3() }, uRes: pipe.fxUniforms.uRes },
      vertexShader: `attribute float aS; uniform float uTime, uT0, uPow; uniform vec3 uP; uniform vec2 uRes; varying float vA, vS;
        void main() { vS = aS; float t = uTime - uT0; vec3 p = uP + position * uPow * t * 0.8 + vec3(position.xy * 0.12, 0.0); p.z -= 4.9 * t * t;
          vec4 mv = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = uRes.y * 0.022 * aS / -mv.z; vA = min(1.0, uPow * 1.4) * step(-0.02, p.z) * (1.0 - smoothstep(0.7, 1.4, t)); }`,
      fragmentShader: 'varying float vA, vS; uniform float uNight; void main() { float r = length(gl_PointCoord - 0.5); if (r > 0.5 || vA <= 0.0) discard; gl_FragColor = vec4(vec3(0.95, 1.1, 1.2) * mix(1.2, 0.15, uNight), vA * (vS > 3.0 ? pow(1.0 - r * 2.0, 2.0) * 0.16 : (1.0 - smoothstep(0.15, 0.5, r)) * 0.8)); }',
    }));
    this.drops.visible = false; this.drops.frustumCulled = false; pipe.fx.add(this.drops);
  }

  splash(x: number, y: number, power = 1) {
    const u = (this.drops.material as THREE.ShaderMaterial).uniforms;
    u.uP.value.set(x, y, 0.02); u.uT0.value = u.uTime.value; u.uPow.value = power; this.dropT = u.uTime.value;
  }
  ring(at: THREE.Vector3, good = true) {
    const r = this.rings.sort((a, b) => b.t - a.t)[0];
    r.t = 0; r.mesh.position.copy(at); (r.mesh.material as THREE.ShaderMaterial).uniforms.uColor.value.copy(good ? MINT : ORANGE);
  }

  update(dt: number, cam: THREE.Camera, show: boolean) {
    const g = this.game, sub = g.world.sub, col = (m: THREE.Mesh, ok: boolean) => (m.material as THREE.ShaderMaterial).uniforms.uColor.value.copy(ok ? MINT : ORANGE);
    const set = (m: THREE.Mesh, k: string, v: number) => { (m.material as THREE.ShaderMaterial).uniforms[k].value = v; };
    for (const r of this.rings) { r.t += dt / 1.1; r.mesh.visible = r.t < 1; if (r.t < 1) { set(r.mesh, 'uK', r.t); r.mesh.quaternion.copy(cam.quaternion); } }
    const now = (this.drops.material as THREE.ShaderMaterial).uniforms.uTime.value;
    this.drops.visible = now - this.dropT < 1.5 && cam.position.z > -0.05;

    const aim = show && g.aim && g.torpedo.ready && !g.taskDone('torpedo') ? g.aim : null;
    this.line.visible = this.spot.visible = !!aim;
    if (aim) {
      const a = sub.hull.localToWorld(TUBE.clone().setX(0.5)), d = aim.point.clone().sub(a);
      this.line.position.copy(a); this.line.scale.set(d.length(), 1, 1); this.line.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.clone().normalize());
      set(this.line, 'uLen', d.length()); this.spot.position.copy(aim.point); this.spot.rotation.z = g.layout.torpedo.yaw;
      col(this.line, aim.on); col(this.spot, aim.on);
    }
    const drop = show && g.drop && g.marker.ready && !g.held && g.drop.over < 0.7 && !g.taskDone('bins') ? g.drop : null;
    this.column.visible = this.landing.visible = !!drop;
    if (drop) {
      const p = sub.point(CRADLE), h = p.z - 0.05 - drop.point.z;
      this.column.position.set(p.x, p.y, p.z - 0.05); this.column.scale.z = h; set(this.column, 'uLen', h);
      this.landing.position.set(drop.point.x, drop.point.y, drop.point.z + 0.02); col(this.column, drop.bin >= 0); col(this.landing, drop.bin >= 0);
    }
    const near = show && !g.held && !g.taskDone('octagon'), tgt = g.target;
    this.bracket.visible = near && !!tgt;
    if (tgt) { this.bracket.position.copy(tgt.pos).setZ(tgt.pos.z + tgt.h / 2 + 0.015); this.bracket.rotation.z = tgt.yaw + now * 0.9; col(this.bracket, true); this.bracket.scale.setScalar(1 + 0.08 * Math.sin(now * 8)); }
    this.trays.forEach((t, i) => { t.visible = show && !!g.held; if (t.visible) { const c = g.world.course.padCentre(i); t.position.set(c[0], c[1], c[2]); t.rotation.z = g.layout.octagon.yaw; col(t, false); } });
  }
}
