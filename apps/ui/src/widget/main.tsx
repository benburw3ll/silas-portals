// Every widget window loads widget.html#/<plugin>; this picks the plugin's UI from the
// generated list and loads only that one. The window takes the size of whatever renders.
import '@widgetbutler/ui/styles.css'
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { fitWindowTo } from '../shell.ts'
import { WIDGETS } from '../widgets.gen.ts'
import { ShellChrome } from './ShellChrome.tsx'
import styles from '../Booted.module.css'

const plugin = location.hash.replace(/^#\/?/, '')
const load = Object.hasOwn(WIDGETS, plugin) ? WIDGETS[plugin] : undefined

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
fitWindowTo(root)

if (load === undefined) {
  createRoot(root).render(
    <div className={styles.error} role="alert">
      <strong>No widget called “{plugin}”.</strong>
    </div>,
  )
} else {
  const Widget = lazy(load)
  createRoot(root).render(
    <StrictMode>
      <Booted plugin={plugin}>
        <ShellChrome>
          <Suspense fallback={null}>
            <Widget />
          </Suspense>
        </ShellChrome>
      </Booted>
    </StrictMode>,
  )
}
