#!/usr/bin/env python3
"""Divinity Box print jig — parametric generator.

A UV-flatbed fixture that holds a FOLDED Divinity Box (300 x 210 x 45 mm) lying
on a big face, so faces A and B are printed one at a time (pocket 300 x 210).
The 45 mm sides are not printed — they take stickers — so there is no fixture
for them. (`--with-spine-tray` still generates a tray that stands the box on
its side, should that ever change.)

Every part is a TILE that interlocks with every other through bowtie (double
dovetail) KEYS dropped into slots cut from the UNDERSIDE, so:
  - one jig is four tiles that fit any 3D printer bed >= 170 x 125 mm;
  - two jigs lock side by side for two boxes per bed pass (any number, really);
  - the spine tray locks onto a face jig's long side the same way.

Units are millimetres. Z is up; the jig sits on the flatbed with Z = 0 on the
bed. Everything is a parameter — MEASURE THE REAL BOX and regenerate:

  python3 make_jig.py --box 300 210 45 --clearance 1.0 --out stl

Needs: pip install manifold3d numpy
"""
from __future__ import annotations
import argparse, json, math, os, struct
import numpy as np
from manifold3d import Manifold, CrossSection

# ── Parameters ──────────────────────────────────────────────────────────────
def params(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--box', nargs=3, type=float, default=[300, 210, 45], metavar=('L', 'W', 'H'),
                    help='outside size of the FOLDED box: length along the folds, width of the big face, thickness (default 300 210 45)')
    ap.add_argument('--clearance', type=float, default=1.0, help='gap between box and pocket wall, per side (default 1.0)')
    ap.add_argument('--wall', type=float, default=12.0, help='pocket wall thickness (default 12)')
    ap.add_argument('--floor', type=float, default=6.0, help='floor thickness under the box (default 6)')
    ap.add_argument('--face-wall-height', type=float, default=15.0, help='how far the face jig\'s walls rise above the floor (default 15)')
    ap.add_argument('--spine-wall-height', type=float, default=50.0, help='how far the spine tray\'s walls rise above the floor (default 50)')
    ap.add_argument('--ledge', type=float, default=15.0, help='solid floor kept along the pocket walls before the lightening window (default 15)')
    ap.add_argument('--joint-strip', type=float, default=16.0, help='solid floor kept along a tile joint, for the keys (default 16)')
    ap.add_argument('--key', nargs=4, type=float, default=[20, 12, 8, 4], metavar=('LEN', 'END', 'NECK', 'THK'),
                    help='bowtie key: total length, end width, neck width, thickness (default 20 12 8 4)')
    ap.add_argument('--key-fit', type=float, default=0.15, help='slot oversize per side around the key (default 0.15)')
    ap.add_argument('--with-spine-tray', action='store_true', help='also generate the tray that stands the box on its side (the sides are not printed; off by default)')
    ap.add_argument('--out', default='stl', help='output folder for the STL files')
    return ap.parse_args(argv)

# ── Mesh output ─────────────────────────────────────────────────────────────
def write_stl(man: Manifold, path: str) -> None:
    mesh = man.to_mesh()
    v = np.asarray(mesh.vert_properties, dtype=np.float64)[:, :3]
    t = np.asarray(mesh.tri_verts, dtype=np.int64)
    tri = v[t]                                   # (n, 3, 3)
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    with open(path, 'wb') as f:
        f.write(b'Divinity Box jig'.ljust(80, b'\0'))
        f.write(struct.pack('<I', len(t)))
        rec = np.zeros((len(t), 12), dtype='<f4')
        rec[:, 0:3] = n; rec[:, 3:12] = tri.reshape(-1, 9)
        buf = np.zeros(len(t), dtype=[('d', '<f4', (12,)), ('a', '<u2')])
        buf['d'] = rec
        f.write(buf.tobytes())

def box(x0, y0, z0, x1, y1, z1) -> Manifold:
    return Manifold.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0])

# ── The bowtie key and its slot ─────────────────────────────────────────────
def bowtie(length, end, neck, thk) -> CrossSection:
    """Double dovetail centred on the origin, long axis along X."""
    h = length / 2
    pts = [(-h, -end / 2), (0, -neck / 2), (h, -end / 2), (h, end / 2), (0, neck / 2), (-h, end / 2)]
    return CrossSection([pts])

def key_solid(p) -> Manifold:
    L, E, N, T = p.key
    return Manifold.extrude(bowtie(L, E, N, T), T)

def slot_solid(p) -> Manifold:
    """The pocket a key drops into, cut from the underside: key + fit, a hair
    deeper than the key so the jig still sits flat on the bed."""
    L, E, N, T = p.key
    cs = bowtie(L, E, N, T).offset(p.key_fit, join_type=__import__('manifold3d').JoinType.Miter)
    return Manifold.extrude(cs, T + 0.2).translate([0, 0, -0.1])   # from z = -0.1 (below the bed) up to T + 0.1

# ── A jig body (before it is cut into tiles) ────────────────────────────────
def jig_body(p, pocket_l, pocket_w, wall_h, tiles_x, tiles_y, window=True):
    """Outer block minus the pocket, the lightening windows and the key slots.
    Returns (body, outer_x, outer_y, joints_x, joints_y)."""
    W, F = p.wall, p.floor
    ox, oy = pocket_l + 2 * W, pocket_w + 2 * W
    H = F + wall_h
    body = box(0, 0, 0, ox, oy, H)
    body -= box(W, W, F, W + pocket_l, W + pocket_w, H + 1)             # the pocket
    # 1 mm 45° lead-in chamfer round the pocket's top edge so the box drops in.
    ch = 1.0
    cx, cy = W + pocket_l / 2, W + pocket_w / 2                           # extrude scales about the origin
    lead = Manifold.extrude(CrossSection([[(-pocket_l / 2 - ch, -pocket_w / 2 - ch), (pocket_l / 2 + ch, -pocket_w / 2 - ch), (pocket_l / 2 + ch, pocket_w / 2 + ch), (-pocket_l / 2 - ch, pocket_w / 2 + ch)]]),
                            ch, scale_top=(pocket_l / (pocket_l + 2 * ch), pocket_w / (pocket_w + 2 * ch)))
    lead = lead.mirror([0, 0, 1]).translate([cx, cy, H])                  # wide at the top, narrowing down to the pocket
    body -= lead
    # Tile joints: equal tiles.
    joints_x = [ox * i / tiles_x for i in range(1, tiles_x)]
    joints_y = [oy * j / tiles_y for j in range(1, tiles_y)]
    # Lightening windows through the floor, one per tile, inside the ledge and
    # clear of the joint strips.
    if window:
        xs = [W + p.ledge] + [v for j in joints_x for v in (j - p.joint_strip, j + p.joint_strip)] + [W + pocket_l - p.ledge]
        ys = [W + p.ledge] + [v for j in joints_y for v in (j - p.joint_strip, j + p.joint_strip)] + [W + pocket_w - p.ledge]
        for i in range(0, len(xs), 2):
            for j in range(0, len(ys), 2):
                x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
                if x1 - x0 > 30 and y1 - y0 > 30:
                    body -= box(x0, y0, -1, x1, y1, F + 1)
    # Key slots, from the underside. Two per tile edge, symmetric about the
    # edge's midpoint (so any tile mates with any tile, rotated or mirrored, and
    # two jigs mate wall to wall). A key straddles a joint line; on an outer
    # edge the half outside the body simply falls away.
    slot = slot_solid(p)
    tx, ty = ox / tiles_x, oy / tiles_y
    cuts = []
    for xl in [0.0] + joints_x + [ox]:                       # lines parallel to Y
        for j in range(tiles_y):
            mid = ty * (j + 0.5)
            for yy in (mid - ty / 4, mid + ty / 4):
                cuts.append(slot.translate([xl, yy, 0]))
    for yl in [0.0] + joints_y + [oy]:                       # lines parallel to X
        for i in range(tiles_x):
            mid = tx * (i + 0.5)
            for xx in (mid - tx / 4, mid + tx / 4):
                cuts.append(slot.rotate([0, 0, 90]).translate([xx, yl, 0]))
    body -= Manifold.batch_boolean(cuts, __import__('manifold3d').OpType.Add)
    # Origin mark: a 4 mm dimple on top of the wall at the (0, 0) corner — the
    # corner the RIP's image origin is measured from.
    body -= Manifold.cylinder(2, 2).translate([W / 2, W / 2, H - 1])
    return body, ox, oy, joints_x, joints_y

def cut_tiles(body, ox, oy, joints_x, joints_y):
    xs = [0.0] + joints_x + [ox]; ys = [0.0] + joints_y + [oy]
    tiles = {}
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            tiles[(i, j)] = body ^ box(xs[i], ys[j], -1, xs[i + 1], ys[j + 1], 200)
    return tiles

# ── Main ────────────────────────────────────────────────────────────────────
def main(argv=None):
    p = params(argv)
    L, Wb, Hb = p.box
    c = p.clearance
    os.makedirs(p.out, exist_ok=True)
    report = {'box': p.box, 'clearance': c, 'wall': p.wall, 'floor': p.floor, 'key': p.key, 'parts': {}}

    # Face jig: the box on a big face (A or B up). 2 x 2 tiles.
    fl, fw = L + 2 * c, Wb + 2 * c
    face, ox, oy, jx, jy = jig_body(p, fl, fw, p.face_wall_height, 2, 2)
    tiles = cut_tiles(face, ox, oy, jx, jy)
    # Quadrant (0,0) and its X-mirror (1,0) are the two distinct prints; (1,1)
    # is (0,0) turned 180°, (0,1) is (1,0) turned 180°.
    write_stl(tiles[(0, 0)], os.path.join(p.out, 'face-tile-a.stl'))
    write_stl(tiles[(1, 0)].translate([-ox / 2, 0, 0]), os.path.join(p.out, 'face-tile-b.stl'))
    # (the 25 mm³ origin dimple is the only difference between a tile and its 180° twin)
    assert abs(tiles[(0, 0)].volume() - tiles[(1, 1)].volume()) < 50 and abs(tiles[(1, 0)].volume() - tiles[(0, 1)].volume()) < 50
    report['parts']['face jig'] = {
        'outer': [ox, oy, p.floor + p.face_wall_height], 'pocket': [fl, fw, p.face_wall_height],
        'pocket origin from jig corner': [p.wall, p.wall], 'tiles': {'face-tile-a.stl': 2, 'face-tile-b.stl': 2},
        'tile size': [ox / 2, oy / 2, p.floor + p.face_wall_height],
        'keys per jig': 8, 'keys to join two jigs': 4,
        'print surface height above bed': p.floor + Hb,
    }

    # Optional spine tray: the box standing on its narrow side. Not part of the
    # shop's workflow (the sides take stickers) — generated only on request.
    stiles = None
    if p.with_spine_tray:
        sl, sw = L + 2 * c, Hb + 2 * c
        spine, sx, sy, sjx, sjy = jig_body(p, sl, sw, p.spine_wall_height, 2, 1, window=False)
        stiles = cut_tiles(spine, sx, sy, sjx, sjy)
        write_stl(stiles[(0, 0)], os.path.join(p.out, 'spine-tile-a.stl'))
        write_stl(stiles[(1, 0)].translate([-sx / 2, 0, 0]), os.path.join(p.out, 'spine-tile-b.stl'))
        report['parts']['spine tray'] = {
            'outer': [sx, sy, p.floor + p.spine_wall_height], 'pocket': [sl, sw, p.spine_wall_height],
            'pocket origin from tray corner': [p.wall, p.wall], 'tiles': {'spine-tile-a.stl': 1, 'spine-tile-b.stl': 1},
            'tile size': [sx / 2, sy, p.floor + p.spine_wall_height],
            'keys per tray': 2, 'print surface height above bed': p.floor + Wb,
        }

    # The key.
    write_stl(key_solid(p), os.path.join(p.out, 'key.stl'))
    report['parts']['key'] = {'file': 'key.stl', 'size': p.key, 'slot fit per side': p.key_fit}

    # Material estimate (PLA 1.24 g/cm3, solid).
    vol = {'face-tile-a': tiles[(0, 0)].volume(), 'face-tile-b': tiles[(1, 0)].volume(), 'key': key_solid(p).volume()}
    if stiles: vol.update({'spine-tile-a': stiles[(0, 0)].volume(), 'spine-tile-b': stiles[(1, 0)].volume()})
    report['solid volume cm3'] = {k: round(v / 1000, 1) for k, v in vol.items()}
    with open(os.path.join(p.out, 'jig-report.json'), 'w') as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))

if __name__ == '__main__':
    main()
