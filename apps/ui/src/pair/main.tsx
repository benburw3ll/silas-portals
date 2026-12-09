// The pair page's entry (pair.html, served at /pair on core's screens listener, #99). It needs no
// boot: it holds no token, and the cookie the trade sets is HttpOnly.
import '@silas/ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Pair, takeCode } from './Pair.tsx'

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Pair initial={takeCode(location, history)} />
  </StrictMode>,
)
