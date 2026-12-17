import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import matsyaUrl from './assets/matsya.glb?url&inline';
import propsUrl from './assets/props.glb?url&inline';
import plantsUrl from './assets/venue/plants.glb?url&inline';

const artUrls = import.meta.glob('./assets/art/*.webp', { eager: true, query: '?url&inline', import: 'default' }) as Record<string, string>;

const venueUrls = import.meta.glob('./assets/venue/*.webp', { eager: true, query: '?url&inline', import: 'default' }) as Record<string, string>;

export type Parts = Record<string, THREE.BufferGeometry>;
export const art: Record<string, THREE.Texture> = {};
/** Poolside textures: `<name>_col`, `<name>_nor`, and `around`, the photographed surroundings. */
export const venue: Record<string, THREE.Texture> = {};

/** data: URL -> bytes, without fetch, so the game also runs from file://. */
async function bytes(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith('data:')) return (await fetch(url)).arrayBuffer();
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Unpack a quantized mesh into plain float attributes with its node transform applied. */
function flatten(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry, g = new THREE.BufferGeometry();
  const copy = (name: string, size: number) => {
    const a = src.getAttribute(name);
    if (!a) return;
    const out = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      out[i * size] = a.getX(i);
      out[i * size + 1] = a.getY(i);
      if (size > 2) out[i * size + 2] = a.getZ(i);
    }
    g.setAttribute(name, new THREE.BufferAttribute(out, size));
  };
  copy('position', 3); copy('normal', 3); copy('uv', 2);
  if (src.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(src.index.array), 1));
  mesh.updateWorldMatrix(true, false);
  g.applyMatrix4(mesh.matrixWorld);
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

async function loadParts(url: string): Promise<Parts> {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(await bytes(url), '');
  const out: Parts = {};
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) out[(m.material as THREE.Material).name || m.name] = flatten(m);
  });
  return out;
}

export async function loadAssets(progress: (f: number) => void) {
  let done = 0;
  const names = Object.keys(artUrls);
  const places = Object.keys(venueUrls), total = names.length + places.length + 3;
  const tick = <T>(v: T) => { progress(++done / total); return v; };
  const tl = new THREE.TextureLoader();
  const [vehicle, props, plants] = await Promise.all([
    loadParts(matsyaUrl).then(tick), loadParts(propsUrl).then(tick), loadParts(plantsUrl).then(tick),
    ...names.map(async (p) => {
      const key = p.split('/').pop().replace('.webp', '');
      const t = await tl.loadAsync(artUrls[p]);
      t.colorSpace = THREE.SRGBColorSpace;
      t.flipY = false;
      t.anisotropy = 8;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      art[key] = t;
      tick(0);
    }),
    ...places.map(async (p) => {
      const key = p.split('/').pop().replace('.webp', ''), t = await tl.loadAsync(venueUrls[p]);
      t.flipY = false;
      if (key === 'around') { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; } else {
        if (key.endsWith('_col')) t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
      }
      venue[key] = t;
      tick(0);
    }),
  ]);
  return { vehicle: vehicle as Parts, props: props as Parts, plants: plants as Parts };
}
