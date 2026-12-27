# Divinity Box print jig (3D-printed, interlocking)

A UV-flatbed fixture that holds a **folded** Divinity Box lying on a big face,
so face A and then face B are printed, instead of printing the flat blank. Two
jigs lock together for two boxes per pass, and any number chain the same way.

![Two jigs locked together](preview-assembly.png)

## What the box is, as the jig sees it

The box flat is 300 × 575 mm: panels 45 / 210 / 45 / 208 / 45 along the
folds. Folded up it is a tube **300 long** (along the folds), **210 wide**
(the big faces, old panels B and D) and **45 thick** (the narrow sides, old
panels A and C). The tool now calls the printed faces:

| Printed face | Old panel | Size on the box | How it lies in the jig |
|---|---|---|---|
| **A** | B | 300 × 210 | face jig, box lying flat, A up |
| **B** | D | 300 × 208 | face jig, box turned over, B up |

Neither 45 mm side (old panels A and C) is printed; they take a sheet of
stickers. E is the glue tab. So the jig is one fixture, the face jig.

**Measure a real folded box before printing the jig** (outside length, width
and thickness, with a caliper) and regenerate the files with those numbers.
The defaults are the panel sizes, 300 × 210 × 45, with 1 mm clearance per
side; the board thickness and the rounded folds add to the real outside size.

## Parts

Every part is a tile that prints flat on a bed of at least **170 × 125 mm**.
Tiles lock to each other through **bowtie keys** dropped into slots on the
underside, so a tile mates with any tile, turned or mirrored, and two
finished jigs mate wall to wall the same way.

![Underside of a tile with the keys](preview-tile-underside.png)

| File | Print | What it is |
|---|---|---|
| `stl/face-tile-a.stl` | 2 per jig | corner tile of the face jig |
| `stl/face-tile-b.stl` | 2 per jig | its mirror image |
| `stl/key.stl` | 8 per jig, 4 per joint between jigs | bowtie key, 20 × 12 × 4 mm |

For **two boxes at a time** print 4 × tile a, 4 × tile b, 20 keys (16 inside
the jigs, 4 to lock the two together).

Sizes with the default parameters (`stl/jig-report.json` has the numbers for
whatever you generate):

| | Outer | Pocket | Tile | Height | Print surface above the bed |
|---|---|---|---|---|---|
| Face jig | 326 × 236 × 21 | 302 × 212, walls 15 high | 163 × 118 | 21 | 6 + 45 = **51 mm** |

(`make_jig.py --with-spine-tray` also writes a tray that stands the box on
its side, 216 mm tall under the heads. It is not part of the workflow.)

## Assembly

1. Turn the four face tiles over. Tile a goes at the front-left and the
   back-right (turned 180°); tile b at the front-right and back-left (turned
   180°). The pocket corner of each tile points to the middle.
2. Push a key into every slot that straddles a joint, 8 in all. They are a
   light press fit; a tap with a mallet seats them. Turn the jig over.
3. For two boxes, butt the second jig against the first, long side to long
   side or end to end, and key the two walls together with 4 keys. The slots
   on every outer wall line up whichever way the jigs meet.
4. The dimple on top of the wall at one corner is the **origin corner**. Put
   that corner at the flatbed's origin (or measure from it) and set the RIP's
   image origin from the table below.

## Placing the files in the RIP

The pocket starts 12 mm (one wall) in from the origin corner; the box sits
in it with 1 mm clearance. The TIFFs from the tool are 306 mm wide (300 trim
+ 3 mm bleed each side) unless *Keep the 3 mm side bleed* is turned off.

| Face | File from the tool | Image origin from the jig's origin corner | Image size |
|---|---|---|---|
| A | `divinity-box-panel-A.tif` | x = 10 mm (13 − 3 bleed), y = 13 mm | 306 × 210 |
| B | `divinity-box-panel-B.tif` | x = 10 mm, y = 13 mm | 306 × 208 |

With the bleed off the images are 300 wide and start at x = 13. For the
second jig add its pitch: 326 mm along X when the jigs are end to end, 236 mm
along Y when they are side by side.

The first print on a new jig is a test: print face A, check that the art
reaches both ends of the box by the 3 mm bleed and sits square on the face,
and put any offset into the RIP origin, not into the file.

## Printing the tiles

- Flat, as the files come: bottom on the bed, the key slots print as 12 mm
  bridges at 4 mm height, no supports.
- PLA or PETG, 0.2 mm layers, 3 perimeters, 15–20 % infill. A tile is about
  106 cm³ solid (≈ 55 g at 20 % infill).
- Keys: print several, flat. If they are loose, regenerate with `--key-fit
  0.1`; if they will not go in, `--key-fit 0.2`.
- Print **one tile a, one tile b and two keys first**, join them, and check
  the pocket corner against a real box before printing the rest.

## Regenerating

```
pip install manifold3d numpy
python3 make_jig.py --box 300 210 45 --clearance 1.0 --out stl
python3 make_jig.py --help          # every size is a parameter
python3 render_preview.py          # the two preview pictures (needs trimesh, pillow)
```

Useful parameters:

| Flag | Default | Meaning |
|---|---|---|
| `--box L W H` | 300 210 45 | outside size of the folded box |
| `--clearance` | 1.0 | gap between box and wall, per side |
| `--wall` | 12 | pocket wall thickness |
| `--floor` | 6 | floor under the box |
| `--face-wall-height` | 15 | wall height above the floor |
| `--with-spine-tray` | off | also write the side-standing tray |
| `--key LEN END NECK THK` | 20 12 8 4 | bowtie key |
| `--key-fit` | 0.15 | slot oversize per side |

The generator builds each jig as one solid, cuts it into tiles along the
joints and checks that a tile and its 180° twin match, so a change to any
parameter keeps the tiles interchangeable.
