// The hub window: one page per hash route, so the shell opens hub.html and links work without
// a server-side router. The pages' rail down the left, the page on the wall beside it
// (docs/design/v1-screens.md, section 7, "The rail and the seven pages").
import { invoke, isTauri } from '@tauri-apps/api/core'
import { type ComponentType, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Health, ProposalsView, useCoreGet } from './api.ts'
import { SilasPage } from './AssistantPage.tsx'
import { AutomationsPage } from './AutomationsPage.tsx'
import { DesktopPage } from './DesktopPage.tsx'
import plate from '../screen.module.css'
import styles from './Hub.module.css'
import sk from './HubSkin.module.css'
import { INBOX } from './Inbox.tsx'
import { PageIcon } from './PageIcon.tsx'
import { PortalPage } from './PortalPage.tsx'
import { PortalsPage } from './PortalsPage.tsx'
import { hubRoute, type OwnerPageId, type PageId } from './route.ts'
import { SettingsPage } from './SettingsPage.tsx'
import { cx, HubSkin, useConsoleGate, useHubSkin } from './skin.ts'
import { SystemPage } from './SystemPage.tsx'
import { UsagePage } from './UsagePage.tsx'

interface HubPage {
  label: string
  Page: ComponentType
}

/** The owner's pages, in the rail's order (route.ts, `OWNER_PAGE_IDS`). */
const OWNER_PAGES: Record<OwnerPageId, HubPage> = {
  portals: { label: 'Portals', Page: PortalsPage },
  desktop: { label: 'Desktop', Page: DesktopPage },
  automations: { label: 'Automations', Page: AutomationsPage },
  silas: { label: 'Silas', Page: SilasPage },
  usage: { label: 'Usage', Page: UsagePage },
  settings: { label: 'Settings', Page: SettingsPage },
  system: { label: 'System', Page: SystemPage },
}

/**
 * The design system's gallery is a developer's page (#587): only the dev hub lists it, last. A
 * built hub's `DEV` is the constant false, so the lazy import is dropped and its bundle leaves the
 * gallery's module out.
 */
const PAGES: Partial<Record<PageId, HubPage>> = import.meta.env.DEV
  ? {
      ...OWNER_PAGES,
      gallery: {
        label: 'Design',
        Page: lazy(() => import('@silas/ui/gallery').then((m) => ({ default: m.Gallery }))),
      },
    }
  : OWNER_PAGES
const PAGE_IDS = Object.keys(PAGES)

/** Which build core runs, for bug reports: its commit, or "dev" from source (#191). */
function Build() {
  const health = useCoreGet('/v1/health', Health)
  const skin = useHubSkin()
  if (health.data?.build === undefined) return null
  const { version, build } = health.data
  const committed =
    build.commitTime === null ? '' : `, committed ${new Date(build.commitTime).toLocaleString()}`
  return (
    <span className={skin ? sk.build : styles.build} title={`Silas Portals ${version}${committed}`}>
      build {build.id}
    </span>
  )
}

/**
 * How many proposals wait for the owner's yes (#148): a gold stud on the Automations link, whose
 * page has the inbox at its top (in the console skin, the number in amber); none waiting, none.
 */
function WaitingCount() {
  const inbox = useCoreGet(INBOX, ProposalsView, { refetchMs: 60_000 })
  const skin = useHubSkin()
  const n = inbox.data?.pending.length ?? 0
  if (n === 0) return null
  return (
    <span className={skin ? sk.count : styles.stud} title={`${String(n)} waiting in the inbox`}>
      {n}
      <span className={styles.hidden}> waiting</span>
    </span>
  )
}

/** How long the poller may be down before every hub page says so (#195). */
export const TELEGRAM_NOTICE_AFTER_MS = 5 * 60_000

/**
 * Telegram can't tell the owner it is down, so the hub does: shown while the poller has not been
 * polling for a while, gone once it recovers. Health is looked at once a minute.
 */
export function TelegramNotice() {
  const health = useCoreGet('/v1/health', Health, { refetchMs: 60_000 })
  const { telegram, telegramReason, telegramSince } = health.data ?? {}
  if (telegram === undefined || telegramSince == null) return null
  if (telegram === 'polling' || telegram === 'off') return null
  const since = Date.parse(telegramSince)
  if (health.dataUpdatedAt - since < TELEGRAM_NOTICE_AFTER_MS) return null
  const at = new Date(since)
  const today = at.toDateString() === new Date(health.dataUpdatedAt).toDateString()
  return (
    <p className={styles.notice} role="status">
      Telegram isn&apos;t working ({telegramReason ?? telegram}) since{' '}
      {today ? at.toLocaleTimeString() : at.toLocaleString()}. Messages to the bot wait until it is
      back.
    </p>
  )
}

/** The scene's hub's name for the place (#393); the word "hub" stays everywhere else. */
export const SCENE_HEADING = 'Overlord Watchtower'

/** `hub.html#/<page>?scene=1`: the hub opened from the gate on the hub screen (ADR-0031). */
export const sceneFromHash = (hash: string): boolean =>
  new URLSearchParams(hash.replace(/^[^?]*\??/, '')).get('scene') === '1'

/** Leaves the hub screen: the shell closes the scene's hub; outside the app, this window. */
function leave() {
  if (!isTauri()) {
    if (window.opener !== null) window.close()
    return
  }
  invoke('hub_leave').catch((err: unknown) => {
    console.error('The shell refused hub_leave', err)
  })
}

/**
 * The window's hash, once an old page's address (#/widgets, #/assistant) has taken its new page's,
 * query and all; replacing it adds no history entry and fires no hashchange.
 */
function settledHash(): string {
  const { redirect } = hubRoute(location.hash, PAGE_IDS)
  if (redirect === null) return location.hash
  history.replaceState(history.state, '', redirect)
  return redirect
}

export function Hub({ scene = false }: { scene?: boolean }) {
  const [hash, setHash] = useState(settledHash)
  const { page, portal } = hubRoute(hash, PAGE_IDS)
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    const onHash = () => {
      setHash(settledHash())
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  // On the hub screen: the focus starts on the navigation, and Escape anywhere leaves.
  useEffect(() => {
    if (!scene) return
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus()
    const onKey = (e: KeyboardEvent) => {
      // Not from a field, where Escape may mean "undo my typing": its value must not be lost.
      const t = e.target
      const field =
        t instanceof HTMLElement &&
        (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
      if (e.key === 'Escape' && !e.defaultPrevented && !field) leave()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [scene])
  const { Page } = PAGES[page] ?? OWNER_PAGES.portals
  // The console skin (#702): the root carries the console family and the mark, and the rail's parts
  // take the skin's classes in place of the door's; off, every class and attribute is as before.
  const skin = useConsoleGate()
  const hub = (
    <div
      className={cx(styles.hub, skin && sk.root, scene && (skin ? sk.plate : plate.plate))}
      data-scene={scene ? '' : undefined}
      data-wb-family={skin ? 'console' : undefined}
      data-hub-skin={skin ? 'console' : undefined}
    >
      <header className={skin ? sk.side : styles.rail}>
        <div className={skin ? sk.brand : styles.brand}>
          <i aria-hidden="true" />
          {scene ? <h1>{SCENE_HEADING}</h1> : <span>Silas Portals</span>}
        </div>
        <nav ref={nav} className={skin ? sk.nav : styles.nav} aria-label="Hub pages">
          {Object.entries(PAGES).map(([id, { label }]) => (
            <a
              key={id}
              href={scene ? `#/${id}?scene=1` : `#/${id}`}
              title={label}
              aria-current={id === page ? 'page' : undefined}
            >
              <span className={skin ? sk.glyph : styles.socket}>
                <PageIcon page={id as PageId} />
              </span>
              <span className={styles.navLabel}>{label}</span>
              {id === 'automations' && <WaitingCount />}
            </a>
          ))}
        </nav>
        <div className={styles.foot}>
          <Build />
          {scene && (
            <button
              type="button"
              className={skin ? sk.leave : styles.leave}
              onClick={leave}
              aria-label="Leave the hub"
            >
              ×
            </button>
          )}
        </div>
      </header>
      <div className={scene ? `${styles.wall} ${plate.scroll}` : styles.wall}>
        <TelegramNotice />
        <main
          className={page === 'gallery' ? undefined : styles.main}
          data-wb-family={skin ? 'console' : 'glass'}
        >
          <Suspense fallback={null}>
            {portal === null ? <Page /> : <PortalPage key={portal} id={portal} />}
          </Suspense>
        </main>
      </div>
    </div>
  )
  return <HubSkin.Provider value={skin}>{hub}</HubSkin.Provider>
}
