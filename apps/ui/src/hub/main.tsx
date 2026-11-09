import '@silas/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { Hub, sceneFromHash } from './Hub.tsx'

// Read once: the in-gate hub keeps its interior mode while its own links change the hash.
const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Booted plugin={null}>
      <Hub scene={sceneFromHash(location.hash)} />
    </Booted>
  </StrictMode>,
)
