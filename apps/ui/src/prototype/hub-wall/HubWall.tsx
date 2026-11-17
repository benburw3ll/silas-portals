// The hub's new menu, direction B, "the workshop wall" (#582): prototype.html?hub=wall. A brass
// rail of sockets down the left edge is the navigation; the pages are the wall behind it. Static:
// the data is invented (data.ts), the switches keep local state, nothing calls core. The page is
// in the hash: #page=portals|portal|desktop|automations|silas|usage|settings|system, and
// #page=portal&id=<portal id> for one portal. Dev only.
import { useMemo, useState, useSyncExternalStore } from 'react'
import { DesktopPage } from './Desktop.tsx'
import { FOCUS, PAGES, PORTALS, PROPOSALS, type PageId } from './data.ts'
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
}

function parse(hash: string): Route {
  const q = new URLSearchParams(hash.slice(1))
  const page = q.get('page')
  if (page === 'portal') {
    const id = q.get('id')
    return { page: 'portals', portal: PORTALS.some((p) => p.id === id) ? id : FOCUS }
  }
  return { page: PAGES.find((p) => p.id === page)?.id ?? 'portals', portal: null }
}

export type Switches = Record<string, boolean>

export function HubWall() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const route = useMemo(() => parse(hash), [hash])
  const [on, setOn] = useState<Switches>(() => Object.fromEntries(PORTALS.map((p) => [p.id, p.on])))
  const flip = (id: string, next: boolean) => {
    setOn((was) => ({ ...was, [id]: next }))
  }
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
              href={`#page=${p.id}`}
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
          <PortalPage id={route.portal} on={on} flip={flip} />
        ) : route.page === 'portals' ? (
          <PortalsPage on={on} flip={flip} />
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
