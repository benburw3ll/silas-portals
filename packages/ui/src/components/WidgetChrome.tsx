import { createContext } from 'react'

/**
 * The compact line's state for a frame (#295). The scene's focus view sets it, always open
 * (apps/ui/src/widget/focus.ts); without it (the widget page's plain body, the gallery's other
 * samples, tests) a frame is always full size.
 */
export interface WidgetCompact {
  /** The owner's per-widget choice; null: none saved, so the default applies. */
  setting: 'on' | 'off' | null
  /** The home's default, applied only to a widget that declares a compact line. */
  defaultOn: boolean
  /** Show the body under the line. */
  expanded: boolean
  /** prefers-reduced-motion: the body appears with no transition. */
  reducedMotion: boolean
}

export const WidgetCompactContext = createContext<WidgetCompact | null>(null)
