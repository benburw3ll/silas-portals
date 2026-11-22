// The shell's answer (scene_rects and the wb:scene event), as the page reads it: the console's
// parts and what is open. The shell's other keys (its plan's gate, orbs, slots and style) are
// read by nothing here (ADR-0039).
import { z } from 'zod'

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

/**
 * The console's own rects (#695, scene.rs `console_rects`): `panel` and `tiles` where they are
 * now; `strip`, `body`, `rail` and `pane` always the open state's; `prompt` the row under them;
 * `open` which one it is.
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
})
export type ConsoleRects = z.infer<typeof ConsoleAnswer>

export const RectsAnswer = z.object({
  /** The console's parts (#697); parts it cannot read are dropped, and the page places itself. */
  console: ConsoleAnswer.optional().catch(undefined),
  focusOpen: z.string().nullable(),
  /** Where the open body is: "pane", "stage" (wider than the pane), "page" or "slot". */
  focusPlace: z.string().nullable().optional().catch(undefined),
  hubOpen: z.boolean(),
})
