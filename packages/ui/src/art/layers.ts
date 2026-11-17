// The scene's image layers (#435): cut from the owner's renders and served by the UI from
// apps/ui/public/scene as /scene/<name>.webp. Each is at least twice the largest logical size it
// is drawn at, so it stays sharp on a 150% monitor; apps/ui/src/scene/assets.test.ts holds that.

/** The gate's transparent border, which the ring is drawn over (Scene.module.css). */
export const RING_BORDER = 14
/** The ring's and the field's largest box: the gate's own rect (its 14 px border included), for
 * the default idle gate (620 logical px) at the default entry cap (1.11), 688 px, rounded up. */
export const RING_BOX = 720
/** The wall's height and the figure's width, as fractions of the gate's box (Art.module.css). */
export const WALL_HEIGHT = 1.3
export const FIGURE_WIDTH = 0.6
/** An orb at its hover size: 72 logical px, brought forward 1.12 times. */
export const ORB_BOX = 81
/** The tower door's jambs (#595): 620 logical px tall under the crown at the door's full size. */
export const DOOR_JAMB = 620

export interface ImageLayer {
  src: string
  /** The file's own size, in px. */
  width: number
  height: number
  /** The largest logical px its longer side is drawn at. */
  drawn: number
}

/** A nine-slice frame: `slice` image px at each edge, drawn `border` logical px wide. */
export interface FrameLayer {
  src: string
  width: number
  height: number
  slice: number
  border: number
}

export const SCENE_LAYERS = {
  ring: { src: '/scene/gate-ring.webp', width: 1440, height: 1440, drawn: RING_BOX },
  field: { src: '/scene/gate-field.webp', width: 1440, height: 1440, drawn: RING_BOX },
  wall: { src: '/scene/gate-wall.webp', width: 844, height: 1876, drawn: WALL_HEIGHT * RING_BOX },
  figure: { src: '/scene/figure.webp', width: 880, height: 745, drawn: FIGURE_WIDTH * RING_BOX },
  orb: { src: '/scene/orb-sphere.webp', width: 192, height: 192, drawn: ORB_BOX },
  // Derived, not cut from a render (#595): the ring's lower half and the field's rim unrolled
  // straight, baked once from gate-ring.webp and gate-field.webp by
  // apps/ui/src/prototype/gate-door/bake-jambs.mjs. Four strips side by side (the ring's left and
  // right, 185 px wide, then the field's, 317), each as long as twice a jamb (620 at the door's
  // full size).
  doorJambs: { src: '/scene/door-jambs.webp', width: 1004, height: 1240, drawn: DOOR_JAMB },
} satisfies Record<string, ImageLayer>

export const SCENE_FRAMES = {
  slot: { src: '/scene/slot-frame.webp', width: 96, height: 96, slice: 24, border: 12 },
  focus: { src: '/scene/focus-frame.webp', width: 128, height: 128, slice: 32, border: 16 },
} satisfies Record<string, FrameLayer>
