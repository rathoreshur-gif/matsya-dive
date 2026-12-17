#!/usr/bin/env python3
"""Bake the Gazebo models into small, game-ready GLBs.

Reads simulator/auv_worlds/models (never writes there) and produces
src/assets/{matsya,props}.glb plus the prop artwork as resized WebP.

Everything is baked into the frame the competition config uses: metres, Z up,
each prop about its own SDF model origin. The game therefore places props with
the poses from competition_config.yaml unchanged.

    python3 tools/bake_assets.py        needs trimesh, fast_simplification, scipy, pillow
"""
import json
import os
from pathlib import Path
import subprocess

import fast_simplification
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation as R
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

HERE = Path(__file__).resolve().parent.parent
# The NIOT_comp checkout: the folder above this one, unless NIOT_COMP says otherwise.
MODELS = Path(os.environ.get('NIOT_COMP', HERE.parent)) / 'simulator/auv_worlds/models'
OUT = HERE / 'src/assets'
CREASE = np.radians(38)


def tf(xyz, rpy=(0, 0, 0), scale=1.0):
    t = np.eye(4)
    t[:3, :3] = R.from_euler('xyz', rpy).as_matrix() * scale
    t[:3, 3] = xyz
    return t


def decimate(part, density):
    """Reduce one connected component, keeping detail proportional to its size."""
    size = np.linalg.norm(part.extents)
    target = int(np.clip(density * size ** 1.25, 28, 9000))
    if len(part.faces) <= target * 1.15:
        return part
    v, f = fast_simplification.simplify(
        part.vertices.astype(np.float32), part.faces.astype(np.int32),
        target_count=target, agg=4)
    out = trimesh.Trimesh(v, f, process=True)
    return out if len(out.faces) > 8 else part


def shade(mesh):
    """Split at hard edges so machined parts keep crisp corners."""
    return trimesh.graph.smooth_shade(mesh, angle=CREASE)


def strip(mesh, name):
    out = trimesh.Trimesh(mesh.vertices, mesh.faces,
                          vertex_normals=mesh.vertex_normals, process=False)
    out.visual = TextureVisuals(material=PBRMaterial(name=name))
    return out


# --------------------------------------------------------------------- vehicle

M7 = MODELS / 'm7urdfnew_sdf_package/meshes'
# file -> (pose from model.sdf, triangle density)
HULL = {
    'base_link.STL':        ((0.687, -1.259, -0.766), (0, 0, 3.14159), 22000),
    'black.STL':            ((0.33235, -0.2427, 0.21488), (-1.5708, -0.81214, 1.57079), 16000),
    'delrin.STL':           ((-0.3595, -0.2514, -0.20762), (1.5708, 0, 0.785393), 16000),
    'steelbar.STL':         ((-0.00765, 0.1538, -0.01012), (0, 0, 1.57079), 12000),
    'transparent.STL':      ((0.01235, -0.0007, 0.19538), (-1.5708, 0, 0), 30000),
    'aluminium.STL':        ((0.29881, -0.1047, 0.05038), (1.5708, 0, 1.57079), 7000),
    'red handle.STL':       ((0.24209, 0.0749, 0.22744), (1.5708, -1.4184, 0), 9000),
    'black Lconector.STL':  ((-0.05215, 0.1933, -0.02517), (1.5708, 0, 1.57079), 6000),
    'yellow killswitch.STL': ((-0.3595, 0.252, 0.13638), (0, 0, -0.523393), 12000),
    'green elec.STL':       ((0.00044, 0.0671, 0.06738), (-3.14159, 0, 1.57079), 30000),
    'blue thruster.STL':    ((-0.3595, -0.2514, 0.01367), (0, 0, 0), 26000),
    'light red.STL':        ((-0.0462984, 0.163819, -0.0681183), (1.5708, 0, -1.57079), 12000),
}
GRIP = {
    'gripper steel.STL':     ((-0.31265, -0.56018, -0.33016), (1.5708, 0, -1.57079), 14000),
    'gripper aluminium.STL': ((-0.3471, 0.014, -0.28211), (1.5929, 0, -1.57079), 20000),
}
FINGERS = {
    'fingre blue left.stl':  (-0.4021, 0.1000, -0.2831),
    'fingre blue right.stl': (-0.4021, -0.0667, -0.2831),
}
FINGER_POSE = ((-0.3918, 0.0667, -0.41806), (1.5932, 0.16115, -1.56719))


def slug(name):
    return name.rsplit('.', 1)[0].replace(' ', '_').lower()


def bake_vehicle():
    scene, meta, total = trimesh.Scene(), {'props': []}, 0

    def add(mesh, name, pivot=None):
        nonlocal total
        total += len(mesh.faces)
        t = np.eye(4)
        if pivot is not None:
            mesh = mesh.copy()
            mesh.apply_translation(-np.asarray(pivot))
            t[:3, 3] = pivot
        scene.add_geometry(strip(shade(mesh), name), node_name=name,
                           geom_name=name, transform=t)

    for group, prefix in ((HULL, 'hull_'), (GRIP, 'grip_')):
        for fname, (xyz, rpy, density) in group.items():
            mesh = trimesh.load(M7 / fname)
            mesh.apply_transform(tf(xyz, rpy))
            keep, pieces = [], list(mesh.split(only_watertight=False))
            if 'thruster' in fname:
                # The CAD export only drew seven of the eight thrusters: the
                # rear right surge one is missing. Mirror its rear left twin.
                for part in list(pieces):
                    centre = part.bounds.mean(0)
                    if centre[0] < -0.3 and centre[1] > 0.15:
                        twin = part.copy()
                        twin.apply_transform(np.diag([1, -1, 1, 1]))
                        twin.fix_normals()
                        pieces.append(twin)
            for part in pieces:
                ext = np.sort(part.extents)
                # The eight propellers are their own components: pull them out
                # so the game can spin them.
                if 'thruster' in fname and len(part.faces) == 2040:
                    centre = part.bounds.mean(0)
                    heave = abs(abs(centre[1]) - 0.301) < 0.02
                    axis = ([0, 0, 1] if heave else
                            [0.7071, -0.7071 * np.sign(centre[0] * centre[1]), 0])
                    name = f'prop_{len(meta["props"])}'
                    meta['props'].append({'name': name, 'axis': [float(a) for a in axis],
                                          'pos': [round(float(c), 4) for c in centre]})
                    add(part, name, centre)
                    continue
                # Fasteners under 5 mm are invisible at any camera distance.
                if ext[-1] < 0.005:
                    continue
                keep.append(decimate(part, density))
            add(trimesh.util.concatenate(keep), prefix + slug(fname))
    for fname, pivot in FINGERS.items():
        mesh = trimesh.load(M7 / fname)
        mesh.apply_transform(tf(*FINGER_POSE))
        add(mesh, 'finger_' + ('left' if 'left' in fname else 'right'), pivot)

    b = scene.bounds
    meta['bounds'] = b.round(3).tolist()
    for n in scene.graph.nodes_geometry:
        t, g = scene.graph[n]
        bb = trimesh.transform_points(scene.geometry[g].bounds, t)
        print(f'  {n:26s}{len(scene.geometry[g].faces):7d}  {bb.round(3).tolist()}')
    print('vehicle triangles', total, 'bounds', b.round(3).tolist())
    scene.export(OUT / 'matsya.glb')
    return meta


# ----------------------------------------------------------------------- props

def parts(path, transform):
    """Yield (geometry name, mesh in prop frame, uv or None)."""
    loaded = trimesh.load(path)
    if isinstance(loaded, trimesh.Trimesh):
        loaded.apply_transform(transform)
        yield path.stem, loaded, None
        return
    for node in loaded.graph.nodes_geometry:
        t, g = loaded.graph[node]
        mesh = loaded.geometry[g].copy()
        uv = getattr(mesh.visual, 'uv', None)
        uv = None if uv is None else np.array(uv)
        mesh.apply_transform(transform @ t)
        yield g, mesh, uv


def bake_props():
    scene, total = trimesh.Scene(), 0

    def add(mesh, name, uv=None, crease=True):
        nonlocal total
        if uv is None:
            mesh = trimesh.Trimesh(mesh.vertices, mesh.faces, process=True)
            out = strip(shade(mesh) if crease else mesh, name)
        else:
            flat = trimesh.Trimesh(mesh.vertices, mesh.faces, process=False)
            out = trimesh.Trimesh(mesh.vertices, mesh.faces,
                                  vertex_normals=flat.vertex_normals, process=False)
            out.visual = TextureVisuals(uv=uv, material=PBRMaterial(name=name))
        total += len(out.faces)
        print(f'  {name:26s}{len(out.faces):7d}  {out.bounds.round(3).tolist()}')
        scene.add_geometry(out, node_name=name, geom_name=name)

    for g, mesh, uv in parts(MODELS / 'rs2026_gate/meshes/base_link.dae', np.eye(4)):
        if 'SearchRescue' in g:
            add(mesh, 'gate_sign_rescue', uv)
        elif 'SurveyRepair' in g:
            add(mesh, 'gate_sign_survey', uv)
        else:
            add(mesh, 'gate_frame')

    t = tf((-1.071211, -0.126489, 1.696842)) @ tf((0, 0, 0), (3.14159, 0, 1.5708))
    for g, mesh, uv in parts(MODELS / 'rs2026_torpedo/meshes/base_link.glb', t):
        if g.startswith('f9f5'):
            add(mesh, 'torpedo_art', uv)
        else:
            small = trimesh.util.concatenate(
                [decimate(p, 9000) for p in mesh.split(only_watertight=False)])
            add(small, 'torpedo_board')

    up = tf((0, 0, 0), (1.570796, 0, 0))
    names = {'Cube.006': 'octagon_pad_a', 'Cube.005': 'octagon_pad_b', 'Cube': 'octagon_table'}
    for g, mesh, uv in parts(MODELS / 'rs2026_octogon/meshes/ocatgon_table.glb', up):
        add(mesh, names[g], uv if g != 'Cube' else None)

    b = MODELS / 'rs2026_bin_urdf/meshes'
    for _, mesh, _ in parts(b / 'base_link.STL', np.eye(4)):
        small = trimesh.util.concatenate(
            [decimate(p, 6000) for p in mesh.split(only_watertight=False)])
        add(small, 'bins_stand')
    boxes = {
        'box_1': ((0.81131, -0.64469, 1.2801), 'box_1', 0.0),
        'box_2': ((1.5566, -0.38765, 1.3134), 'box_2', 0.0),
        'box_3': ((0.48431, 0.0, 1.4793), 'box_2', -0.109776),
        'box_4': ((1.2296, 0.0, 1.612), 'box_1', -0.326476),
    }
    for name, (xyz, mesh_name, dz) in boxes.items():
        pose = tf(xyz, (1.5708, 0, 0)) @ tf((0, 0, dz))
        for _, mesh, _ in parts(b / f'{name}.STL', tf(xyz, (1.5708, 0, 0))):
            add(mesh, f'bins_{name}')
        for g, mesh, uv in parts(b / f'{mesh_name}.dae', pose):
            if g.endswith('_1') and len(mesh.faces) == 2:
                add(mesh, f'bins_{name}_art', uv)
    add(next(parts(b / 'greenbar_1.STL', tf(
        (1.2157, -1.0792, 1.1928),
        (-1.5707926535764, -1.5707926536058, 3.1415926535898))))[1], 'bins_green_1')
    add(next(parts(b / 'greenbar_2.STL', tf(
        (0.37519, 0.38798, 1.6905), (1.5708, 1.5708, 0))))[1], 'bins_green_2')

    o = MODELS / 'rs2026_octogon/meshes'
    for name, xyz, s in (('bandaid', (0.131375, 0.109708, -0.030292), 0.416667),
                         ('plug', (-0.134708, -0.040167, -0.031), 0.416667),
                         ('capsule', (-0.085, 0.17, -0.045), 0.5),
                         ('screw', (0.085, -0.15, -0.045), 0.5)):
        for _, mesh, uv in parts(o / f'{name}_pickup_obj.glb',
                                 tf(xyz, (1.570796, 0, 0)) @ np.diag([s, s, s, 1])):
            add(mesh, f'pickup_{name}', uv)

    # Payloads are drawn at 3x in the simulator too; see payload_*/model.sdf.
    add(next(parts(MODELS / 'marker/meshes/base_link.STL',
                   tf((-1.9614, 3.8442, -2.5641)) @ np.diag([3, 3, 3, 1])))[1], 'payload_marker')
    add(next(parts(MODELS / 'torPEDO/meshes/base_link.STL',
                   tf((0.35, 0, 0), (3.14159, 0, 3.14159)) @ tf((-0.35, 0, 0)) @ tf((0.35, 0, 0))
                   @ tf((-2.0196, 3.7998, -2.5842)) @ np.diag([3, 3, 3, 1])))[1], 'payload_torpedo')
    print('prop triangles', total)
    scene.export(OUT / 'props.glb')


ART = {
    'gate_rescue': 'rs2026_gate/meshes/Task1_SearchRescue_Fixed.png',
    'gate_survey': 'rs2026_gate/meshes/Task1_SurveyRepair_Fixed.png',
    'bin_fire': 'rs2026_bin_urdf/meshes/Task3_Fire.png',
    'bin_blood': 'rs2026_bin_urdf/meshes/bin_blood.png',
    'torpedo': 'rs2026_torpedo/meshes/f9f56d69-75f4-4541-ab38-9738eeac5871.png',
    'pad_rescue': 'rs2026_octogon/meshes/Task5_RedCross.png',
    'pad_warning': 'rs2026_octogon/meshes/Task5_Warning.png',
    'pick_bandaid': 'rs2026_octogon/meshes/Task5_BandAid.png',
    'pick_plug': 'rs2026_octogon/meshes/Task5_Electric.png',
    'pick_screw': 'rs2026_octogon/meshes/Task5_NutBolt.png',
    'pick_capsule': 'rs2026_octogon/meshes/Task5_Pill.png',
}


def bake_art():
    (OUT / 'art').mkdir(exist_ok=True)
    for name, src in ART.items():
        im = Image.open(MODELS / src).convert('RGBA')
        if name != 'torpedo':          # only the board has real cut-outs
            im = Image.alpha_composite(Image.new('RGBA', im.size, 'white'), im).convert('RGB')
        im.thumbnail((1024, 1024) if name == 'torpedo' else (512, 512), Image.LANCZOS)
        im.save(OUT / f'art/{name}.webp', quality=88)


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    meta = bake_vehicle()
    bake_props()
    bake_art()
    (OUT / 'matsya.json').write_text(json.dumps(meta, indent=1) + '\n')
    subprocess.run(['node', str(HERE / 'tools/pack_glb.mjs'),
                    str(OUT / 'matsya.glb'), str(OUT / 'props.glb')], check=True)
