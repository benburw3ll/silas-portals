// The finding box's page (finding.html, #505). The shell opens it on the finding hotkey, after
// it has taken the capture, with no core token: the line goes to the shell's `finding_save`, the
// window's one command, which posts it to core with the shell's own token and closes the box.
// Escape asks to close through the title, which the shell watches, and the shell drops the
// capture. Outside the app (dev in a browser) the title changes and nothing is saved.
import '@silas/ui/styles.css'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { FindingBox, type FindingShell } from './FindingBox.tsx'

/** The titles the shell reads: the box, or close it. */
const TITLES = { open: 'Save a finding', close: 'Save a finding (close)' } as const

const shell: FindingShell = {
  save: async (text) => {
    if (!isTauri()) throw new Error('Outside the app there is no shell to save it.')
    await invoke('finding_save', { text })
  },
  close: () => {
    document.title = TITLES.close
  },
}

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <FindingBox shell={shell} />
  </StrictMode>,
)
