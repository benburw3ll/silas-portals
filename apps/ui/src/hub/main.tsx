import '@widgetbutler/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { Hub } from './Hub.tsx'

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Booted plugin={null}>
      <Hub />
    </Booted>
  </StrictMode>,
)
