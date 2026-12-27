#!/usr/bin/env python3
"""Flat-shaded isometric previews of the jig STLs (no GPU needed)."""
import numpy as np, trimesh
from PIL import Image, ImageDraw, ImageFont

def load(n): return trimesh.load(f'stl/{n}.stl')

def place(mesh, rot_deg=0, dx=0, dy=0, dz=0, flip=False):
    m = mesh.copy()
    if flip:   # show the underside: turn over about X
        m.apply_transform(trimesh.transformations.rotation_matrix(np.pi, [1, 0, 0]))
    if rot_deg:
        m.apply_transform(trimesh.transformations.rotation_matrix(np.radians(rot_deg), [0, 0, 1]))
    m.apply_translation([dx, dy, dz])
    return m

def render(parts, path, size=(1600, 1100), title=''):
    """parts: list of (mesh, rgb). Isometric camera, painter's algorithm."""
    # view direction: from (+1, -1, +0.8) looking at the origin
    az, el = np.radians(-35), np.radians(30)
    right = np.array([np.cos(az), np.sin(az), 0])
    fwd = np.array([-np.sin(az) * np.cos(el), np.cos(az) * np.cos(el), -np.sin(el)])  # into the screen
    up = np.cross(right, fwd); up /= np.linalg.norm(up)
    light = np.array([0.4, -0.6, 1.0]); light /= np.linalg.norm(light)
    tris, cols, depth = [], [], []
    for m, rgb in parts:
        m = m.subdivide_to_size(max_edge=18)        # small triangles so the painter's sort holds up
        v = m.vertices; f = m.faces
        n = m.face_normals
        shade = 0.55 + 0.45 * np.clip(n @ light, 0, 1)
        p = v @ np.stack([right, up], 1)            # (nv, 2)
        d = v @ fwd
        tri2 = p[f]; dep = d[f].mean(1)
        for i in range(len(f)):
            if n[i] @ fwd > 0: continue              # back face
            tris.append(tri2[i]); depth.append(dep[i])
            cols.append(tuple(int(c * shade[i]) for c in rgb))
    order = np.argsort(-np.array(depth))             # far first
    allp = np.concatenate(tris)
    mn, mx = allp.min(0), allp.max(0)
    W, H = size; pad = 70
    sc = min((W - 2 * pad) / (mx[0] - mn[0]), (H - 2 * pad - 40) / (mx[1] - mn[1]))
    img = Image.new('RGB', size, (250, 248, 244)); dr = ImageDraw.Draw(img)
    def px(pt): return (pad + (pt[0] - mn[0]) * sc, H - pad - (pt[1] - mn[1]) * sc)
    for i in order:
        pts = [px(q) for q in tris[i]]
        dr.polygon(pts, fill=cols[i])
    try: font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 26)
    except Exception: font = ImageFont.load_default()
    dr.text((pad, 20), title, fill=(40, 40, 40), font=font)
    img.save(path)
    print('wrote', path)

A, B, SA, SB, K = load('face-tile-a'), load('face-tile-b'), load('spine-tile-a'), load('spine-tile-b'), load('key')
ox, oy = 326.0, 236.0          # face jig outer (from jig-report.json)
sx, sy = 326.0, 71.0
grey, dark, blue, brass = (205, 205, 200), (150, 150, 146), (90, 120, 200), (210, 170, 70)

def face_jig(x0, y0):
    return [(place(A, 0, x0, y0), grey), (place(B, 0, x0 + ox / 2, y0), dark),
            (place(B, 180, x0 + ox / 2, y0 + oy), grey), (place(A, 180, x0 + ox, y0 + oy), dark)]

# 1. Two face jigs locked side by side, boxes in them, a spine tray locked on the long side with a box standing in it.
box_mesh = trimesh.creation.box([300, 210, 45]); box_mesh.apply_translation([150, 105, 22.5])
parts = face_jig(0, 0) + face_jig(ox, 0)
for x0 in (0, ox):
    parts.append((place(box_mesh, 0, x0 + 13, 13, 6), (40, 40, 40)))
parts += [(place(SA, 0, 0, oy), grey), (place(SB, 0, sx / 2, oy), dark)]
stand = trimesh.creation.box([300, 45, 210]); stand.apply_translation([150, 22.5, 105])
parts.append((place(stand, 0, 13, oy + 13, 6), (40, 40, 40)))
render(parts, 'preview-assembly.png', title='Two face jigs (A/B up) locked together, spine tray (C up) on the long side — boxes in black')

# 2. One face tile seen from below with keys hovering over its slots.
tx, ty = ox / 2, oy / 2
tile = place(A, 0, 0, ty, 0, flip=True)                  # turned over about X, shifted back into +y
kk = place(K, 0, 0, 0, 0, flip=True)                      # the key turned over the same way (z 0 .. -4)
parts = [(tile, grey)]
for xl in (0, tx):
    for yy in (ty / 4, 3 * ty / 4):
        parts.append((place(kk, 0, xl, yy, 7), brass))
for yl in (0, ty):
    for xx in (tx / 4, 3 * tx / 4):
        parts.append((place(kk, 90, xx, yl, 7), brass))
render(parts, 'preview-tile-underside.png', title='One face tile turned over: the bowtie keys drop into the slots on the underside')
