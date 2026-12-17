import * as THREE from 'three';
import type { Parts } from '../assets';
import { Vehicle } from '../game/vehicle';
import { Bubbles, buildMotes } from '../render/fx';
import { airMaterials } from '../render/materials';
import { Pipeline, Quality } from '../render/pipeline';
import { pick, setSun, U } from '../render/uniforms';
import { Course } from './course';
import { buildPool } from './pool';
import { buildDuck, buildSky, buildVenue } from './venue';

/** The complete visible world, assembled once. */
export class World {
  readonly scene = new THREE.Scene();
  readonly pipe: Pipeline;
  readonly course: Course;
  readonly sub: Vehicle;
  readonly bubbles: Bubbles;
  readonly ducks: THREE.Group[] = [];
  readonly crane: { group: THREE.Group; cable: THREE.Mesh };
  night = false;
  /** Updates the poolside scoreboard. */
  readonly score: (points: number, clock: string) => void;
  private glare = { under: 1, air: 1 };
  private drift = [0, 1].map(() => ({ x: 0, y: 0, vx: 0, vy: 0 }));
  private pool: THREE.Group;

  constructor(renderer: THREE.WebGLRenderer, vehicle: Parts, props: Parts, plants: Parts, q: Quality) {
    this.pipe = new Pipeline(renderer, this.scene, q);
    this.pool = buildPool();
    const venue = buildVenue(plants);
    this.crane = venue.crane; this.score = venue.score;
    this.pipe.onQuality = (v) => venue.thin(v.plants); venue.thin(q.plants);
    this.course = new Course(props);
    this.sub = new Vehicle(vehicle, props);
    this.scene.add(this.pool, venue.always, this.course.group, this.sub.group);
    this.pipe.aboveOnly.add(buildSky(), venue.above);
    for (let i = 0; i < 2; i++) { const d = buildDuck(); d.scale.setScalar(i ? 0.8 : 1.15); this.ducks.push(d); this.scene.add(d); }
    this.bubbles = new Bubbles(this.pipe);
    buildMotes(this.pipe);
    this.pipe.underOnly.push(this.pool, this.course.group);
  }

  /** Switch between the afternoon and the floodlit night dive. */
  setNight(on: boolean) {
    this.night = on;
    U.uNight.value = on ? 1 : 0;
    const set = (k: keyof typeof U, x: number, y: number, z: number) => (U[k].value as THREE.Vector3).set(x, y, z);
    if (on) {
      setSun(50, 62);
      set('uSunCol', 0.16, 0.22, 0.32); set('uAmb', 0.045, 0.085, 0.13); set('uBounce', 0.045, 0.10, 0.12);
      set('uFog', 0.004, 0.030, 0.052); set('uLampCol', 4.6, 8.0, 8.8);
      set('uAirCol', 0.20, 0.27, 0.40); set('uAirAmb', 0.035, 0.05, 0.09);
      this.glare = { under: 1.45, air: 2.0 };
    } else {
      setSun(50, 49);
      set('uSunCol', 4.5, 4.05, 3.4); set('uAmb', 0.34, 0.60, 0.76); set('uBounce', 0.38, 0.60, 0.64);
      set('uFog', 0.010, 0.170, 0.280); set('uLampCol', 0, 0, 0);
      set('uAirCol', 7.4, 6.7, 5.5); set('uAirAmb', 1.45, 1.8, 2.25);
      this.glare = { under: 0.97, air: 0.98 };
    }
    (this.pool.userData.lens as THREE.MeshStandardMaterial).emissiveIntensity = on ? 14 : 0.25;
    for (const h of this.sub.head) h.intensity = on ? 9 : 2.5;
    this.pipe.aimSun();
    this.bakeEnvironment();
  }

  /** Camera height, set by the app. */
  eye = -1;

  headPower() { return this.night ? 0.5 : 0.012; }

  /** Reflections: a pool-like gradient for wet things, the real sky for dry ones. */
  private bakeEnvironment() {
    const r = this.pipe.renderer, pm = new THREE.PMREMGenerator(r), s = new THREE.Scene();
    s.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.ShaderMaterial({
      side: THREE.BackSide, uniforms: pick('uFog', 'uAmb', 'uBounce', 'uSunR', 'uSunCol'),
      vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */`varying vec3 d; uniform vec3 uFog, uAmb, uBounce, uSunR, uSunCol;
        void main() { vec3 n = normalize(d);
          vec3 c = mix(uFog * 1.3, uBounce * 0.75, smoothstep(0.0, -0.5, n.z));
          c = mix(c, uFog * 1.7, smoothstep(0.05, 0.45, n.z));
          c = mix(c, uAmb * 2.4, smoothstep(0.62, 0.74, n.z));             // Snell's window
          c += uSunCol * smoothstep(0.93, 0.995, dot(n, -uSunR)) * 2.2;
          gl_FragColor = vec4(c, 1.0); }`,
    })));
    this.scene.environment?.dispose();
    this.scene.environment = pm.fromScene(s, 0, 0.1, 50).texture;
    this.recapture();
    const sky = pm.fromCubemap(this.pipe.surface.mat.uniforms.uAbove.value).texture;
    for (const m of airMaterials) { m.envMap = sky; m.envMapIntensity = 1; m.needsUpdate = true; }
    pm.dispose();
  }
  /** The sky seen from below includes the crane, so refresh it when that moves. */
  recapture() { this.pipe.captureAbove(); }

  update(dt: number) {
    const t = U.uTime.value;
    const f = this.pipe.field, rip = this.pipe.ripples, sub = this.sub;
    Object.assign(sub.sea, f.at(sub.group.position.x, sub.group.position.y));
    // The hull and the thrusters work on the water; the simulation does the rest.
    const lift = sub.group.position.z - sub.pos.z;                       // during the drop the model is above its pose
    sub.bodies((x, y, z, r) => rip.body(x, y, z + lift - sub.sea.h, r));
    if (!lift) sub.jets((x, y, z, p) => rip.jet(x, y, 0.16 + Math.max(0, -z) * 0.3, p * Math.exp(Math.min(0, z) * 3.6)));
    this.ducks.forEach((d, i) => {
      // Ducks wander, bob, and get shoved aside by passing submarines.
      const a = t * 0.035 * (i ? -1 : 1) + i * 2.4, hx = i ? 15 + Math.cos(a) * 4 : 7 + Math.cos(a) * 4.5, hy = (i ? 8.4 : -9) + Math.sin(a * 1.3) * 1.6, s = this.drift[i];
      const dx = hx + s.x - sub.pos.x, dy = hy + s.y - sub.pos.y, near = Math.hypot(dx, dy) || 1;
      if (near < 0.62 && sub.pos.z > -0.42) { const k = (0.62 - near) * 26 * dt; s.vx += (dx / near) * k; s.vy += (dy / near) * k; }
      s.vx += -s.x * 0.05 * dt; s.vy += -s.y * 0.05 * dt; const q = Math.exp(-dt * 0.8); s.vx *= q; s.vy *= q; s.x += s.vx * dt; s.y += s.vy * dt;
      const w = f.at(hx + s.x, hy + s.y);
      d.position.set(THREE.MathUtils.clamp(hx + s.x, -0.6, 23.6), THREE.MathUtils.clamp(hy + s.y, -12.1, 12.1), w.h - 0.005);
      d.rotation.set(w.sy * 0.8, -w.sx * 0.8, a * 3 + i + (s.x + s.y) * 1.2);
      rip.body(d.position.x, d.position.y, w.h * 0.6, 0.12 * d.scale.x);
    });
    // Eyes adjust between the glare of the deck and the pool below it.
    const open = THREE.MathUtils.smoothstep(this.eye, -0.1, 0.35), want = THREE.MathUtils.lerp(this.glare.under, this.glare.air, open);
    this.pipe.exposure += (want - this.pipe.exposure) * Math.min(1, dt * 4.5);
    this.course.update(dt, t);
    this.pipe.head(this.sub.head, this.headPower());
  }
}
