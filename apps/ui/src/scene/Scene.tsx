// The desktop scene (ADR-0030, ADR-0039; docs/design/desktop-console.md): the console is the
// scene page's only look, at the shell's rects or placed by itself with no shell. The page writes
// nothing.
import { useEffect, useState, type CSSProperties } from 'react'
import { Console } from './Console.tsx'
import { useSceneData } from './data.ts'
import type { FocusShell } from './focus.ts'
import type { ConsoleRects } from './rects.ts'
import type { Rect } from './slots/SlotRail.tsx'
import type { Motion } from './spring.ts'
import type { SlotCore } from './slots/useSlotViews.ts'

/** What the shell says (scene_rects and the wb:scene event), in logical px of the window. */
export interface Rects {
  /** The console's own rects (#695, #697); none from a shell that sent none, or unreadable ones. */
  console?: ConsoleRects | undefined
  focusOpen: string | null
  /** Where the open body is (the shell's `focusPlace`): "pane", "grown" or "slot". */
  focusPlace?: string | null | undefined
  /** The hub is open on the hub screen (ADR-0031), its own window beside the console. */
  hubOpen: boolean
  /** How the change moves (ADR-0069); none is a jump. */
  motion?: Motion | undefined
}

/** The shell's scene commands; no-ops outside the app. */
export interface SceneShell extends FocusShell {
  /** Enters on a hub page or leaves (null); `keyboard`: the hub window takes the keyboard. */
  enter(page: string | null, keyboard?: boolean): unknown
  /** Opens or closes the console's body (#695, `scene_console`); closing closes a body in it. */
  console?(open: boolean): unknown
  /** Gives the prompt the keyboard (#695 and #974, `scene_bar`), while the owner's click gives the scene the keys. */
  bar?(): unknown
}

const REDUCED = '(prefers-reduced-motion: reduce)'

export const place = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
})

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia(REDUCED).matches)
  useEffect(() => {
    const query = matchMedia(REDUCED)
    const change = () => {
      setReduced(query.matches)
    }
    query.addEventListener('change', change)
    return () => {
      query.removeEventListener('change', change)
    }
  }, [])
  return reduced
}

interface SceneProps {
  rects: Rects | null
  shell: SceneShell
  core?: SlotCore | undefined
  /** The console's clock (#697), for tests; the time now otherwise. */
  clock?: (() => Date) | undefined
}

const systemClock = () => new Date()

/**
 * The console (ADR-0039), whatever style core or the shell names: at the shell's rects, or placed
 * by itself when there is no shell (`rects` null). `core` is for tests; the page boots the
 * window's own for the glance reads (the tiles and the console).
 */
export function Scene({ rects, shell, core, clock }: SceneProps) {
  const data = useSceneData()
  return (
    <Console
      rects={{
        focusOpen: rects?.focusOpen ?? null,
        focusPlace: rects?.focusPlace ?? null,
        hubOpen: rects?.hubOpen ?? false,
        console: rects?.console ?? null,
        motion: rects?.motion,
      }}
      data={data}
      shell={shell}
      core={core}
      clock={clock ?? systemClock}
    />
  )
}
