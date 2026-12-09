// The widget page loads widget.html#/<plugin>; this picks the plugin's UI from the generated
// list and loads only that one. The scene's focus view loads widget.html#/<plugin>?view=focus:
// the body expanded with a close control (#392), in the console's pane with `&place=pane` (#699)
// or with no place, in the grown console with `&place=grown` (ADR-0069), under a slot with
// `&place=slot` (#472) and kept open with `&place=kept` (#700); it fits its window itself
// (focus.ts), and offers Expand by its portal's `sizes.wide` (WIDE). A body with no `view=focus`
// draws plainly, with no window chrome (ADR-0039): no pin, no drag and no compact line, and its
// window takes the body's size. A card slot's window loads
// widget.html#/<plugin>?view=slot&card=<view> (ADR-0032): the plugin's card in the slot's frame,
// filling a window the shell sizes to the slot (slot.tsx), so it never asks for a fit. On a screen
// (#99) the focus view is the portal's page instead (screen.tsx).
import '@silas/ui/styles.css'
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { fitWindowTo } from '../shell.ts'
import { WIDE, WIDGETS } from '../widgets.gen.ts'
import { viewOf } from './focus.ts'
import { FocusView } from './screen.tsx'
import { NO_CARD, SlotCard } from './slot.tsx'
import styles from '../Booted.module.css'

const { plugin, focus, place, card } = viewOf(location.hash)
const load = Object.hasOwn(WIDGETS, plugin) ? WIDGETS[plugin] : undefined

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
if (card !== null) {
  // The slot's window, edge to edge: its size is the shell's, never the page's.
  root.style.width = '100vw'
  root.style.height = '100vh'
} else if (!focus || load === undefined) {
  fitWindowTo(root)
}

if (load === undefined) {
  createRoot(root).render(
    <div className={styles.error} role="alert">
      <strong>No portal called “{plugin}”.</strong>
    </div>,
  )
} else if (card !== null) {
  createRoot(root).render(
    <StrictMode>
      <Booted plugin={plugin}>
        {card === '' ? (
          <p className={styles.error}>{NO_CARD}</p>
        ) : (
          <SlotCard plugin={plugin} card={card} load={load} />
        )}
      </Booted>
    </StrictMode>,
  )
} else {
  const Widget = lazy(load)
  const body = (
    <Suspense fallback={null}>
      <Widget />
    </Suspense>
  )
  createRoot(root).render(
    <StrictMode>
      <Booted plugin={plugin}>
        {focus ? (
          <FocusView
            plugin={plugin}
            root={root}
            place={place ?? 'pane'}
            wide={Object.hasOwn(WIDE, plugin) ? WIDE[plugin] : undefined}
          >
            {body}
          </FocusView>
        ) : (
          body
        )}
      </Booted>
    </StrictMode>,
  )
}
