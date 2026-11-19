// The shell's answer (scene_rects and the wb:scene event), as the page reads it. The door style
// (#594, #595) adds `style` and `door`; a shell from before them sends neither, and the page draws
// the classic gate exactly as before.
import { z } from 'zod'

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

/** The door's own rects (layout.rs, `DoorParts`), in logical px of the window. */
export const DoorAnswer = z.object({
  /** The door's size against 760 by 1000: its art and the board are drawn at this scale. */
  scale: z.number().positive(),
  /** The crown's circle, of which the top half shows. */
  crown: Box,
  /** The clear opening between the jambs, under the crown's spring line. */
  opening: Box,
  /** The live board hung in the crown. */
  board: Box,
  /** Where a portal's body opens inside the doorway. */
  body: Box,
  controls: z.object({ hub: Box, all: Box }),
  shelf: Box,
  /** Sockets per tier, top tier first. */
  tiers: z.array(z.number().int().nonnegative()),
  /** Every socket's orb box in belt order, empty ones included: the first `orbs` hold an orb. */
  sockets: z.array(Box),
})
export type DoorRects = z.infer<typeof DoorAnswer>

/**
 * The console's own rects (#695, scene.rs `console_rects`): `panel` and `tiles` where they are
 * now; `strip`, `body`, `rail` and `pane` always the open state's; `open` which one it is.
 */
export const ConsoleAnswer = z.object({
  panel: Box,
  strip: Box,
  body: Box,
  rail: Box,
  pane: Box,
  tiles: z.array(Box),
  open: z.boolean(),
})
export type ConsoleRects = z.infer<typeof ConsoleAnswer>

export const RectsAnswer = z.object({
  /** The gate's style; any other word, or none, is the classic gate. */
  style: z.string().optional(),
  /** A door the page cannot read is dropped, never the whole answer: the classic gate is drawn. */
  door: DoorAnswer.optional().catch(undefined),
  /** The console's parts (#697), sent with its style; parts it cannot read are dropped. */
  console: ConsoleAnswer.optional().catch(undefined),
  gate: Box,
  entered: Box,
  orbs: z.array(Box),
  labels: z.array(Box).optional(),
  slots: z.array(Box),
  focusOpen: z.string().nullable(),
  focusInRing: z.boolean().optional(),
  focusPlace: z.string().nullable().optional(),
  focusSlot: z.number().int().nullable().optional(),
  focusFromSlot: z.boolean().optional(),
  hubOpen: z.boolean(),
  collection: Box.optional(),
  collectionOpen: z.boolean().optional(),
})
