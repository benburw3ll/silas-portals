# The scene's image layers

These WebP files are the desktop scene's default art (#435, `docs/design/desktop-scene.md` section 11). They are cut from the owner's own rendered concepts of the scene, and the owner owns them: they are not covered by the repository's code licence, and they are not to be reused outside Silas Portals without the owner's permission.

The renders themselves stay with the owner's files and never enter the repository; only these cut, compressed layers do. Each layer carries no text and no sample data. `packages/ui/src/art/layers.ts` lists them with their sizes, and `apps/ui/src/scene/assets.test.ts` keeps them WebP, under 5 MB together and at least twice the size they are drawn at.

| File               | Slot              | What it is                                                     |
| ------------------ | ----------------- | -------------------------------------------------------------- |
| `gate-ring.webp`   | `gate.ring`       | The iron and brass ring with its studs, transparent inside     |
| `gate-field.webp`  | `gate.background` | The violet energy disc inside the ring (the one pulsing layer) |
| `gate-wall.webp`   | `gate.wall`       | The ember circuits and arches up the left edge                 |
| `figure.webp`      | `gate.bench`      | The small figure at the logic panel, with blank plates         |
| `orb-sphere.webp`  | `orb.sphere`      | One glass sphere with a warm, empty interior                   |
| `slot-frame.webp`  | `slot.frame`      | The dark glass card edge, a nine-slice for the glance slots    |
| `focus-frame.webp` | `focus.frame`     | The same edge, larger, for the focus view                      |
| `door-jambs.webp`  | (the door)        | Derived: the ring's and field's rims unrolled, see below       |

`door-jambs.webp` is not cut from a render: it is the tower door's jambs (#595), the lower half of `gate-ring.webp` and the rim of `gate-field.webp` unrolled straight, baked once by `apps/ui/src/prototype/gate-door/bake-jambs.mjs`. Bake it again whenever either of those layers changes.
