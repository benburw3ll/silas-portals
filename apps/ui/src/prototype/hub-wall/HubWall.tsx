// The hub's new menu, direction B, "the workshop wall" (#582): prototype.html?hub=wall. A brass
// rail of sockets down the left edge is the navigation; the pages are the wall behind it. Static:
// the data is invented (data.ts), the switches keep local state, nothing calls core. The page is
// in the hash: #page=portals|portal|desktop|automations|silas|usage|settings|system, and
// #page=portal&id=<portal id> for one portal; `&many` shows thirty portals. Dev only.
import { useMemo, useState, useSyncExternalStore } from 'react'
import { DesktopPage } from './Desktop.tsx'
import { FOCUS, PAGES, PROPOSALS, portalsFor, type PageId, type WallPortal } from './data.ts'
import { AutomationsPage, SettingsPage, SystemPage, UsagePage } from './Others.tsx'
import { PageIcon } from './parts.tsx'
import { PortalPage } from './Portal.tsx'
import { PortalsPage } from './Portals.tsx'
import { SilasPage } from './Silas.tsx'
import s from './wall.module.css'

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

interface Route {
  page: PageId
  portal: string | null
  /** `many` in the hash: the wall with thirty portals, for the compact rows. */
  many: boolean
}

function parse(hash: string): Route {
  const q = new URLSearchParams(hash.slice(1))
  const page = q.get('page')
  const many = q.has('many')
  if (page === 'portal') {
    const id = q.get('id')
    const known = portalsFor(many).some((p) => p.id === id)
    return { page: 'portals', portal: known ? id : FOCUS, many }
  }
  return { page: PAGES.find((p) => p.id === page)?.id ?? 'portals', portal: null, many }
}

export type Switches = Record<string, boolean>

/** What the Portals page and a portal's page share: the portals, their switches, the hash tail. */
export interface WallProps {
  portals: readonly WallPortal[]
  /** Kept on every portal link, so the thirty-portal wall stays thirty: '' or '&many'. */
  more: string
  on: Switches
  flip: (id: string, on: boolean) => void
}

export function HubWall() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const route = useMemo(() => parse(hash), [hash])
  const portals = portalsFor(route.many)
  const more = route.many ? '&many' : ''
  // Only the levers flipped on this page; every other portal reads its own starting state.
  const [on, setOn] = useState<Switches>({})
  const flip = (id: string, next: boolean) => {
    setOn((was) => ({ ...was, [id]: next }))
  }
  const shared = { portals, more, on, flip }
  return (
    <div className={s.hub} data-wb-family="glass">
      <aside className={s.rail}>
        <div className={s.brand}>
          <i aria-hidden="true" />
          <span>Silas Portals</span>
        </div>
        <nav className={s.nav} aria-label="Hub pages">
          {PAGES.map((p) => (
            <a
              key={p.id}
              href={`#page=${p.id}${more}`}
              title={p.label}
              aria-current={p.id === route.page ? 'page' : undefined}
            >
              <span className={s.navSocket}>
                <PageIcon page={p.id} />
              </span>
              <span className={s.navLabel}>{p.label}</span>
              {p.id === 'automations' && (
                <span className={s.stud} title={`${String(PROPOSALS.length)} waiting in the inbox`}>
                  {PROPOSALS.length}
                  <span className={s.hidden}> waiting</span>
                </span>
              )}
            </a>
          ))}
        </nav>
        <span className={s.build} title="Silas Portals, a dev build">
          build dev
        </span>
      </aside>
      <main className={s.wall}>
        {route.portal !== null ? (
          <PortalPage id={route.portal} {...shared} />
        ) : route.page === 'portals' ? (
          <PortalsPage {...shared} />
        ) : route.page === 'desktop' ? (
          <DesktopPage />
        ) : route.page === 'automations' ? (
          <AutomationsPage />
        ) : route.page === 'silas' ? (
          <SilasPage />
        ) : route.page === 'usage' ? (
          <UsagePage />
        ) : route.page === 'settings' ? (
          <SettingsPage />
        ) : (
          <SystemPage />
        )}
      </main>
    </div>
  )
}
