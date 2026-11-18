// The desktop scene prototype (#385, docs/design/desktop-scene.md section 7): dev only, never a
// build input. prototype.html draws the scene; prototype.html?interior=<page> is one real hub
// page alone, which the scene frames inside the gate (an iframe, so the page sees a viewport the
// size of the ring's inside, as a hub window shaped to it would). prototype.html?board draws the
// board instead (#497, docs/design/desktop-board.md). prototype.html?gate=live is the real scene
// page over a stand-in core, for page captures (#595). prototype.html?hub=wall draws the hub's
// new menu, direction B (#582). prototype.html?slots=medium is the tower door with a medium size
// per glance slot (#583, section 16 of the design page, Proposed). prototype.html?bulbs=ring draws
// Red Light's bulbs and rules as a ring of lamps (red-light-ring/).
import '@silas/ui/styles.css'
import { Gallery } from '@silas/ui/gallery'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { SilasPage } from '../hub/AssistantPage.tsx'
import { AutomationsPage } from '../hub/AutomationsPage.tsx'
import { DesktopPage } from '../hub/DesktopPage.tsx'
import hub from '../hub/Hub.module.css'
import { SettingsPage } from '../hub/SettingsPage.tsx'
import { UsagePage } from '../hub/UsagePage.tsx'
import { Board } from './Board.tsx'
import { GateDoor } from './gate-door/GateDoor.tsx'
import { LiveScene } from './gate-door/live.tsx'
import { HubWall } from './hub-wall/HubWall.tsx'
import { PAGES, type PageId } from './pages.ts'
import { RedLightRing } from './red-light-ring/RedLightRing.tsx'
import { Prototype } from './Scene.tsx'
import { SlotsMedium } from './slots-medium/SlotsMedium.tsx'

const VIEWS: Record<PageId, () => React.JSX.Element> = {
  widgets: DesktopPage,
  usage: UsagePage,
  automations: AutomationsPage,
  assistant: SilasPage,
  settings: SettingsPage,
  gallery: Gallery,
}

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
const query = new URLSearchParams(location.search)
const interior = query.get('interior')
const Page = PAGES.some((p) => p.id === interior) ? VIEWS[interior as PageId] : null
createRoot(root).render(
  <StrictMode>
    {query.get('bulbs') === 'ring' ? (
      <RedLightRing />
    ) : query.get('hub') === 'wall' ? (
      <HubWall />
    ) : query.get('slots') === 'medium' ? (
      <SlotsMedium />
    ) : query.get('gate') === 'live' ? (
      <LiveScene />
    ) : query.get('gate') === 'door' ? (
      <GateDoor />
    ) : query.has('board') ? (
      <Board />
    ) : Page === null ? (
      <Prototype />
    ) : (
      <Booted plugin={null}>
        <div className={hub.hub}>
          <main className={interior === 'gallery' ? undefined : hub.main} data-wb-family="glass">
            <Page />
          </main>
        </div>
      </Booted>
    )}
  </StrictMode>,
)
