import { createContext } from 'react'

/**
 * What a widget's window lets it do about its place, for WidgetFrame's pin and dragging. The
 * app sets it around each widget from the desktop shell (apps/ui/src/widget/ShellChrome.tsx);
 * without it (the gallery, a browser, tests) a frame has no pin and doesn't move.
 */
export interface WidgetChrome {
  /** Edit mode (the tray's "Arrange widgets"): every widget can be dragged, locked or not. */
  editing: boolean
  /** v0.1's pin: a locked widget is dragged only in edit mode. */
  locked: boolean
  onToggleLock: () => void
  /** The mouse went down where the widget can be dragged from; the shell runs the drag. */
  onDragStart: () => void
}

export const WidgetChromeContext = createContext<WidgetChrome | null>(null)

/**
 * The compact line's state for a widget's window (#295). The app sets it around each widget
 * (apps/ui/src/widget/CompactChrome.tsx), outside the shell too, so a browser shows the same
 * swap; without it (the gallery's other samples, tests) a frame is always full size.
 */
export interface WidgetCompact {
  /** The owner's per-widget choice; null: none saved, so the default applies. */
  setting: 'on' | 'off' | null
  /** The home's default, applied only to a widget that declares a compact line. */
  defaultOn: boolean
  /** The mouse is over the window (or the widgets are being arranged): show the body. */
  expanded: boolean
  /** prefers-reduced-motion: the body appears with no transition. */
  reducedMotion: boolean
}

export const WidgetCompactContext = createContext<WidgetCompact | null>(null)
