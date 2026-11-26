// The shell's answer (scene_rects and the wb:scene event), as the page reads it: the console's
// parts, what is open and how the change moves. The shell's other keys (its plan's gate, orbs,
// slots and style) are read by nothing here (ADR-0039).
import { z } from 'zod'

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

/**
 * The console's own rects (#695, scene.rs `console_rects`): `panel` and `tiles` where they are
 * now (the strip alone while closed, the open console, or the grown one, ADR-0069); `strip`,
 * `body`, `rail` and `pane` the grown console's while grown, else always the open state's;
 * `prompt` the row under them; `open` and `grown` which one it is. The tiles are anywhere and any
 * width: the shell packs them.
 */
export const ConsoleAnswer = z.object({
  panel: Box,
  strip: Box,
  body: Box,
  rail: Box,
  pane: Box,
  tiles: z.array(Box),
  /** The prompt's row at the console's foot (#974); the bar's own window fills it. A shell from before it sends none. */
  prompt: Box.optional(),
  open: z.boolean(),
  /** Grown round a body (ADR-0069 decision 2); a shell from before it sends none. */
  grown: z.boolean().default(false),
})
export type ConsoleRects = z.infer<typeof ConsoleAnswer>

/**
 * How the change moves (ADR-0069 decisions 5 and 8): `ms` 0 jumps; a tile `i` starts
 * `min(i × stagger, most)` ms late; `seq` grows with every change.
 */
export const MotionAnswer = z.object({
  ms: z.number(),
  stagger: z.number(),
  most: z.number(),
  seq: z.number(),
})

export const RectsAnswer = z.object({
  /** The console's parts (#697); parts it cannot read are dropped, and the page places itself. */
  console: ConsoleAnswer.optional().catch(undefined),
  focusOpen: z.string().nullable(),
  /** Where the open body is: "pane", "grown" or "slot" (before the console is placed). */
  focusPlace: z.string().nullable().optional().catch(undefined),
  hubOpen: z.boolean(),
  /** How this answer moves; none (a shell from before it, or one unread) is a jump. */
  motion: MotionAnswer.optional().catch(undefined),
})
