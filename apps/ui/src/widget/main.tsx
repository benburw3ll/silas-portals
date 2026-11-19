// Every widget window loads widget.html#/<plugin>; this picks the plugin's UI from the
// generated list and loads only that one. The window takes the size of whatever renders: a
// compact widget's one line, and its whole body while the mouse is over it (#295). The scene's
// focus view loads widget.html#/<plugin>?view=focus: the body expanded with a close control, no
// compact line, pin or drag (#392), laid out for the ring with `&place=ring` (#436), for the
// hub screen with `&place=page` (#468) or for the console's pane with `&place=pane` (#699); it
// fits its window itself (focus.ts). A card slot's window
// loads widget.html#/<plugin>?view=slot&card=<view> (ADR-0032): the plugin's card in the slot's
// frame, filling a window the shell sizes to the slot (slot.tsx), so it never asks for a fit.
import '@silas/ui/styles.css'
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { fitWindowTo } from '../shell.ts'
import { WIDGETS } from '../widgets.gen.ts'
import { CompactChrome } from './CompactChrome.tsx'
import { FocusChrome, viewOf } from './focus.ts'
import { ShellChrome } from './ShellChrome.tsx'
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
      <strong>No widget called “{plugin}”.</strong>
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
          <FocusChrome plugin={plugin} root={root} place={place ?? 'stage'}>
            {body}
          </FocusChrome>
        ) : (
          <ShellChrome>
            <CompactChrome plugin={plugin} root={root}>
              {body}
            </CompactChrome>
          </ShellChrome>
        )}
      </Booted>
    </StrictMode>,
  )
}
