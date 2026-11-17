// The hub's new menu, direction A, "the ledger" (#582): prototype.html?hub=ledger. A fixed iron
// sidebar with a brass edge and seven pages, over a plain dark sheet of quiet panels. Static: the
// data is invented (data.ts), nothing calls core, and the switches only change this page's state.
// The hash holds the place: page=portals|portal|desktop|automations|silas|usage|settings|system,
// portal=<id> for one portal's page, scene=1 for the hub as the hub screen shows it. Dev only.
import { createContext, useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { named, PORTALS, WAITING, type LedgerPortal } from './data.ts'
import { DesktopPage } from './DesktopPage.tsx'
import s from './ledger.module.css'
import { AutomationsPage, SettingsPage, SystemPage, UsagePage } from './MorePages.tsx'
import { NavIcon } from './parts.tsx'
import { PortalPage } from './PortalPage.tsx'
import { PortalsPage } from './PortalsPage.tsx'
import { SilasPage } from './SilasPage.tsx'

const PAGES = [
  { id: 'portals', label: 'Portals', Page: PortalsPage },
  { id: 'desktop', label: 'Desktop', Page: DesktopPage },
  { id: 'automations', label: 'Automations', Page: AutomationsPage },
  { id: 'silas', label: 'Silas', Page: SilasPage },
  { id: 'usage', label: 'Usage', Page: UsagePage },
  { id: 'settings', label: 'Settings', Page: SettingsPage },
  { id: 'system', label: 'System', Page: SystemPage },
] as const
type PageId = (typeof PAGES)[number]['id']

interface Ledger {
  /** A link inside the mockup; the real hub's are `#/<page>` and `#/portals/<id>`. */
  href: (page: PageId, portal?: string) => string
  isOn: (id: string) => boolean
  setOn: (id: string, on: boolean) => void
  /** The portal the hash names, for the portal's page. */
  portal: LedgerPortal
}
const LedgerContext = createContext<Ledger | null>(null)
export function useLedger(): Ledger {
  const ledger = useContext(LedgerContext)
  if (ledger === null) throw new Error('useLedger outside the mockup')
  return ledger
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

export function HubLedger() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const q = useMemo(() => new URLSearchParams(hash.slice(1)), [hash])
  const scene = q.get('scene') === '1'
  const onPortal = q.get('page') === 'portal'
  const page = PAGES.find((p) => p.id === q.get('page')) ?? PAGES[0]
  const [off, setOff] = useState(() => new Set(PORTALS.filter((p) => !p.on).map((p) => p.id)))
  const ledger = useMemo<Ledger>(
    () => ({
      href: (id, portal) =>
        `#page=${portal === undefined ? id : `portal&portal=${portal}`}${scene ? '&scene=1' : ''}`,
      isOn: (id) => !off.has(id),
      setOn: (id, on) => {
        setOff((before) => {
          const next = new Set(before)
          if (on) next.delete(id)
          else next.add(id)
          return next
        })
      },
      portal: PORTALS.find((p) => p.id === q.get('portal')) ?? named('Lamps'),
    }),
    [off, q, scene],
  )
  const Page = onPortal ? PortalPage : page.Page
  return (
    <LedgerContext value={ledger}>
      <div className={s.hub} data-wb-family="glass">
        <aside className={s.side}>
          <div className={s.brand}>
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <path d="M4 22V10a8 8 0 0 1 16 0v12z" fill="rgb(150 90 255 / 0.35)" />
              <path
                d="M4 22V10a8 8 0 0 1 16 0v12M2 22h20"
                fill="none"
                stroke="#dcb46a"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <path d="m12 5 2 2.5-2 2.5-2-2.5z" fill="#dcb46a" />
            </svg>
            {scene ? (
              <h1 className={s.navLabel}>Overlord Watchtower</h1>
            ) : (
              <span className={s.navLabel}>Silas Portals</span>
            )}
          </div>
          <nav className={s.nav} aria-label="Hub pages">
            {PAGES.map((p) => (
              <a
                key={p.id}
                href={ledger.href(p.id)}
                title={p.label}
                aria-current={
                  p.id === page.id || (onPortal && p.id === 'portals') ? 'page' : undefined
                }
              >
                <NavIcon name={p.id} />
                <span className={s.navLabel}>{p.label}</span>
                {p.id === 'automations' && (
                  <span className={s.navCount} title={`${String(WAITING)} waiting in the inbox`}>
                    {WAITING}
                  </span>
                )}
              </a>
            ))}
          </nav>
          <div className={s.foot}>
            <span className={s.live} title="Core is running">
              <span className={s.navLabel}>Core is running</span>
            </span>
            <span className={`${s.build} ${s.navLabel}`} title="Silas Portals 1.0.0">
              build example
            </span>
            {scene && (
              <button type="button" className={s.leave} aria-label="Leave the hub">
                <span aria-hidden="true">×</span>
                <span className={s.navLabel}>Leave the hub</span>
                <kbd className={s.navLabel}>Esc</kbd>
              </button>
            )}
          </div>
        </aside>
        <main className={s.main}>
          <Page />
        </main>
      </div>
    </LedgerContext>
  )
}
