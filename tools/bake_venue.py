#!/usr/bin/env python3
"""Fetch and bake the poolside: surroundings, deck materials, plants, furniture.

Everything comes from Poly Haven and is CC0 (public domain). Raw downloads are
about 130 MB and live in a cache directory outside the repository; the baked
results go to src/assets/venue.

    python3 tools/bake_venue.py [cache dir]
"""
import json
from pathlib import Path
import subprocess
import sys
import urllib.request

import cv2
import numpy as np
from PIL import Image
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / 'src/assets/venue'
CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / '.cache/matsya-dive-venue')
MODELS = ('fern_02', 'anthurium_botany_01', 'pachira_aquatica_01', 'outdoor_table_chair_set_01',
          'lifebuoy', 'potted_plant_02')
SURFACES = {'paving': 'concrete_pavement', 'timber': 'brown_planks_09',
            'plaster': 'white_plaster_02', 'bark': 'palm_tree_bark'}
ALPHA = {'fern_02': 'Alpha', 'anthurium_botany_01': 'Alpha', 'potted_plant_02': 'leaves_alpha'}


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    return urllib.request.urlopen(req, timeout=180).read()


def need(url, path):
    path = CACHE / path
    if not path.exists():
        print('fetching', path.name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(get(url))
    return path


def files(asset):
    return json.loads(need(f'https://api.polyhaven.com/files/{asset}', f'api/{asset}.json').read_text())


def hdri(name, res):
    return cv2.imread(str(need(f'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/{res}/{name}_{res}.hdr', f'{name}_{res}.hdr')),
                      cv2.IMREAD_UNCHANGED)[..., ::-1].astype(np.float32)


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def bake_surroundings():
    """One panorama from two: an open sky, with a garden's trees set round it.

    The trees come from a photograph taken inside a small garden pool, where they
    tower overhead. Matted out against their sky, shrunk to 60% and mirrored once
    round, they sit where trees behind a 25 m pool ought to. Covers +90 to -9
    degrees; the range is squeezed into 8 bits and undone by the sky shader.
    """
    w, h = 6144, round(6144 * 99 / 360)
    u, el = np.meshgrid((np.arange(w) + 0.5) / w, 90 - (np.arange(h) + 0.5) / h * 99)
    u, el = u.astype(np.float32), el.astype(np.float32)

    def sample(im, su, sel):
        ih, iw = im.shape[:2]
        pad = np.concatenate([im, im[:, :8]], axis=1)          # wrap round the seam
        return cv2.remap(pad, np.mod(su, 1) * iw, (90 - sel) / 180 * ih - 0.5, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)

    sky = sample(hdri('sunny_rose_garden', '4k'), u - 0.090, el) * 1.05       # puts its sun at azimuth 50
    grey = sky.mean(2, keepdims=True)
    sky = np.clip(grey + (sky - grey) * 1.55, 0.02, 12) * 1.12

    garden, k = hdri('pool', '8k'), 0.6
    t = np.mod(u - 0.329, 1) * 2
    seg = np.where(t < 1, t, 2 - t)
    trees = np.clip(sample(garden, 0.03 + seg * 0.81, np.clip(el / k, -89, 89.5)), 0, 30)
    alpha = (1 - smooth(0.60, 1.25, trees[..., 2])) * (el / k < 86)
    lit = np.minimum(trees, 0.62)
    luma = lit.mean(2, keepdims=True)
    lit = lit * (0.30 * 2.9) * (luma + 0.02) ** -0.16 * np.array([1.12, 1.10, 0.86], np.float32)      # open the shade
    haze = smooth(14, 0, el)[..., None] * 0.10
    lit = lit * (1 - haze) + np.array([0.42, 0.52, 0.60], np.float32) * haze
    out = sky * (1 - alpha[..., None]) + lit * alpha[..., None]
    v = np.clip(out, 0, 24)
    e = np.sqrt(v / (1 + v))
    Image.fromarray((e * 255 + 0.5).astype(np.uint8)).save(OUT / 'around.webp', quality=91, method=6)


def bake_surfaces():
    for name, asset in SURFACES.items():
        f = files(asset)
        for kind, tag, q in (('Diffuse', 'col', 82), ('nor_gl', 'nor', 84)):
            src = need(f[kind]['2k']['jpg']['url'], f't/{asset}_{kind}.jpg')
            Image.open(src).convert('RGB').resize((1024, 1024), Image.LANCZOS).save(OUT / f'{name}_{tag}.webp', quality=q, method=6)


def bake_models():
    scene, total = trimesh.Scene(), 0
    up = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1.0]])
    wanted = {
        'fern_02_b': 'fern_a', 'fern_02_c': 'fern_b', 'fern_02_a': 'fern_c',
        'anthurium_botany_01_c': 'anthurium_a', 'anthurium_botany_04_d': 'anthurium_b',
        'pachira_aquatica_01_leaves_c': 'pachira_s_leaves', 'pachira_aquatica_01_bark_c': 'pachira_s_bark',
        'pachira_aquatica_01_leaves_d': 'pachira_l_leaves', 'pachira_aquatica_01_bark_d': 'pachira_l_bark',
        'outdoor_table_chair_set_01_table': 'cafe_table',
        'outdoor_table_chair_set_01_chair_01': 'cafe_chair_a', 'outdoor_table_chair_set_01_chair_02': 'cafe_chair_b',
        'lifebuoy': 'lifebuoy', 'potted_plant_02_leaves': 'pot_leaves', 'potted_plant_02_pot': 'pot_pot',
    }
    # Plants are laid out in rows in their source files; pull each back to its own origin.
    home = {'fern_a': (-0.03, 0.02), 'fern_b': (1.0, -0.03), 'fern_c': (-0.02, 1.0), 'anthurium_a': (1.08, 0),
            'anthurium_b': (-1.01, -0.98), 'pachira_s': (2.0, 0), 'pachira_l': (4.0, 0)}
    for asset in MODELS:
        g = files(asset)['gltf']['1k']['gltf']
        path = need(g['url'], f'm/{asset}/{asset}.gltf')
        for rel, v in g['include'].items():
            if '..' not in rel and not rel.startswith('/'):
                need(v['url'], f'm/{asset}/{rel}')
        s = trimesh.load(path)
        for node in s.graph.nodes_geometry:
            if node not in wanted:
                continue
            t, k = s.graph[node]
            m, name = s.geometry[k].copy(), wanted[node]
            uv = np.array(m.visual.uv)
            m.apply_transform(t)
            x, z = next((v for n, v in home.items() if name.startswith(n)), (0, 0))
            m.apply_translation([-x, 0, -z])
            m.apply_transform(up)
            out = trimesh.Trimesh(m.vertices, m.faces, vertex_normals=m.vertex_normals, process=False)
            out.visual = TextureVisuals(uv=uv, material=PBRMaterial(name=name))
            scene.add_geometry(out, node_name=name, geom_name=name)
            total += len(out.faces)
            print(f'  {name:20s}{len(out.faces):7d} {out.bounds.round(2).tolist()}')
    scene.export(OUT / 'plants.glb')
    print('venue triangles', total)

    def skin(dst, asset, stem, size, alpha=None):
        tex = CACHE / f'm/{asset}/textures'
        col = Image.open(tex / f'{stem}_diff_1k.jpg').convert('RGB')
        if alpha:
            a = np.asarray(Image.open(need(files(asset)[alpha]['1k']['png']['url'], f't/{asset}_{alpha}.png'))).astype(float)
            col.putalpha(Image.fromarray((a / a.max() * 255).astype(np.uint8)))
        col.resize((size, size), Image.LANCZOS).save(OUT / f'{dst}_col.webp', quality=84, method=6)
        nor = tex / f'{stem}_nor_gl_1k.jpg'
        Image.open(nor).convert('RGB').resize((size // 2, size // 2), Image.LANCZOS).save(OUT / f'{dst}_nor.webp', quality=82, method=6)

    skin('fern', 'fern_02', 'fern_02', 1024, ALPHA['fern_02'])
    skin('anthurium', 'anthurium_botany_01', 'anthurium_botany_01', 1024, ALPHA['anthurium_botany_01'])
    skin('pachira', 'pachira_aquatica_01', 'pachira_aquatica_01_leaves', 512)
    skin('pachira_bark', 'pachira_aquatica_01', 'pachira_aquatica_01_bark', 512)
    skin('cafe_table', 'outdoor_table_chair_set_01', 'outdoor_table_chair_set_01_table', 512)
    skin('cafe_chair', 'outdoor_table_chair_set_01', 'outdoor_table_chair_set_01_chair', 512)
    skin('lifebuoy', 'lifebuoy', 'lifebuoy', 512)
    skin('pot_leaves', 'potted_plant_02', 'potted_plant_02_leaves', 512, ALPHA['potted_plant_02'])
    skin('pot_pot', 'potted_plant_02', 'potted_plant_02_pot', 512)


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    bake_surroundings()
    bake_surfaces()
    bake_models()
    subprocess.run(['node', str(HERE / 'tools/pack_glb.mjs'), str(OUT / 'plants.glb')], check=True)
