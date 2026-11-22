// The prompt's page (bar.html, #974, ADR-0049). The shell docks its window at the console's foot
// under a token with only the `commands` scope and grants it no shell command: the page asks for
// room, or to give the keyboard back, through its title alone, which the shell watches (bar.rs).
// Outside the app (dev in a browser) the title changes and nothing else happens.
import '@silas/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { Bar, type BarRoom, type BarShell } from './Bar.tsx'

/** The row alone; any title the shell doesn't know reads as this. */
const ROW = 'Prompt'
/** Back to the row, and the keyboard goes back to the window that had it. */
const CLOSE = 'Prompt (close)'
/**
 * The row's height and what the page shows above it, in logical pixels: "Prompt (44+268)". The
 * shell clamps both and decides where the upper part goes (#1004).
 */
const titleFor = (room: BarRoom | null): string =>
  room === null ? ROW : `Prompt (${String(Math.round(room.row))}+${String(Math.round(room.above))})`

/** How long the close title stands, so the shell reads it before the next ask replaces it. */
const CLOSE_MS = 150

let wanted = ROW
let closing: ReturnType<typeof setTimeout> | null = null

const shell: BarShell = {
  grow: (room) => {
    wanted = titleFor(room)
    if (closing === null) document.title = wanted
  },
  close: () => {
    document.title = CLOSE
    if (closing !== null) clearTimeout(closing)
    closing = setTimeout(() => {
      closing = null
      document.title = wanted
    }, CLOSE_MS)
  },
}

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Booted plugin={null}>
      <Bar shell={shell} />
    </Booted>
  </StrictMode>,
)
