// The hub window: one page per hash route, so the shell opens hub.html and links work without
// a server-side router.
import { invoke, isTauri } from '@tauri-apps/api/core'
import { type ComponentType, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Health, ProposalsView, useCoreGet } from './api.ts'
import { AssistantPage } from './AssistantPage.tsx'
import { AutomationsPage } from './AutomationsPage.tsx'
import plate from '../screen.module.css'
import styles from './Hub.module.css'
import { INBOX } from './Inbox.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { UsagePage } from './UsagePage.tsx'
import { WidgetsPage } from './WidgetsPage.tsx'

const OWNER_PAGES = {
  widgets: { label: 'Widgets', Page: WidgetsPage },
  usage: { label: 'Usage', Page: UsagePage },
  automations: { label: 'Automations', Page: AutomationsPage },
  assistant: { label: 'Assistant', Page: AssistantPage },
  settings: { label: 'Settings', Page: SettingsPage },
}

/**
 * The design system's gallery is a developer's page (#587): only the dev hub lists it. A built
 * hub's `DEV` is the constant false, so the lazy import is dropped and its bundle leaves the
 * gallery's module out.
 */
type PageId = keyof typeof OWNER_PAGES | 'gallery'
const PAGES: Partial<Record<PageId, { label: string; Page: ComponentType }>> = import.meta.env.DEV
  ? {
      ...OWNER_PAGES,
      gallery: {
        label: 'Design',
        Page: lazy(() => import('@silas/ui/gallery').then((m) => ({ default: m.Gallery }))),
      },
    }
  : OWNER_PAGES

/** Which build core runs, for bug reports: its commit, or "dev" from source (#191). */
function Build() {
  const health = useCoreGet('/v1/health', Health)
  if (health.data?.build === undefined) return null
  const { version, build } = health.data
  const committed =
    build.commitTime === null ? '' : `, committed ${new Date(build.commitTime).toLocaleString()}`
  return (
    <span className={styles.build} title={`Silas Portals ${version}${committed}`}>
      build {build.id}
    </span>
  )
}

/** How many proposals wait for the owner's yes (#148), after the Assistant tab; none, nothing. */
function WaitingCount() {
  const inbox = useCoreGet(INBOX, ProposalsView, { refetchMs: 60_000 })
  const n = inbox.data?.pending.length ?? 0
  if (n === 0) return null
  return (
    <span className={styles.navCount} title={`${String(n)} waiting in the inbox`}>
      {n}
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

const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').replace(/\?.*$/, '')
  return Object.hasOwn(PAGES, id) ? (id as PageId) : 'widgets'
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

export function Hub({ scene = false }: { scene?: boolean }) {
  const [page, setPage] = useState<PageId>(pageFromHash)
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash())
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
  const { Page } = PAGES[page] ?? OWNER_PAGES.widgets
  return (
    <div
      className={scene ? `${styles.hub} ${plate.plate} ${plate.scroll}` : styles.hub}
      data-scene={scene ? '' : undefined}
    >
      <header className={styles.top}>
        {scene ? (
          <h1 className={styles.brand}>{SCENE_HEADING}</h1>
        ) : (
          <span className={styles.brand}>Silas Portals</span>
        )}
        <nav ref={nav} className={styles.nav} aria-label="Hub pages">
          {Object.entries(PAGES).map(([id, { label }]) => (
            <a
              key={id}
              href={scene ? `#/${id}?scene=1` : `#/${id}`}
              aria-current={id === page ? 'page' : undefined}
            >
              {label}
              {id === 'assistant' && <WaitingCount />}
            </a>
          ))}
        </nav>
        <Build />
        {scene && (
          <button type="button" className={styles.leave} onClick={leave} aria-label="Leave the hub">
            ×
          </button>
        )}
      </header>
      <TelegramNotice />
      <main className={page === 'gallery' ? undefined : styles.main} data-wb-family="glass">
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </main>
    </div>
  )
}
