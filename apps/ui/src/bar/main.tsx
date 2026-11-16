// The command bar's page (bar.html, #504). The shell opens it on the bar's hotkey under a token
// with only the `commands` scope and grants it no shell command: the page asks for room or to
// close through its title alone, which the shell watches. Outside the app (dev in a browser) the
// title changes and nothing else happens.
import '@silas/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { Bar, type BarShell } from './Bar.tsx'

/** The titles the shell reads: the field alone, room for a list or a reply, or close. */
const TITLES = {
  small: 'Command bar',
  open: 'Command bar (open)',
  close: 'Command bar (close)',
} as const

const shell: BarShell = {
  grow: (open) => {
    document.title = open ? TITLES.open : TITLES.small
  },
  close: () => {
    document.title = TITLES.close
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
