// The hub window: one page per hash route, so the shell opens hub.html and links work without
// a server-side router. The pages' rail down the left, the page on the wall beside it
// (docs/design/v1-screens.md, section 7, "The rail and the seven pages"). The hub draws in the
// console's skin always (#702, ADR-0039): the console is the desktop's only look.
import { invoke } from '@tauri-apps/api/core'
import { usePaired } from '../Booted.tsx'
import { inShell, noteRefusal } from '../shell.ts'
import { Button } from '@silas/ui'
import {
  Component,
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { AlertsPage } from './AlertsPage.tsx'
import { Health, Plugins, ProposalsView, useCoreGet } from './api.ts'
import { SilasPage } from './AssistantPage.tsx'
import { AutomationsPage } from './AutomationsPage.tsx'
import { DesktopPage } from './DesktopPage.tsx'
import plate from '../screen.module.css'
import styles from './Hub.module.css'
import sk from './HubSkin.module.css'
import { INBOX } from './Inbox.tsx'
import { MemoryPage } from './MemoryPage.tsx'
import { PageIcon } from './PageIcon.tsx'
import { PortalPage } from './PortalPage.tsx'
import { PortalsPage } from './PortalsPage.tsx'
import { hubRoute, type OwnerPageId, type PageId } from './route.ts'
import { SettingsPage } from './SettingsPage.tsx'
import { SystemPage } from './SystemPage.tsx'
import { UsagePage } from './UsagePage.tsx'

interface HubPage {
  label: string
  Page: ComponentType
}

/** The owner's pages, in the rail's order (route.ts, `OWNER_PAGE_IDS`). */
const OWNER_PAGES: Record<OwnerPageId, HubPage> = {
  portals: { label: 'Portals', Page: PortalsPage },
  alerts: { label: 'Alerts', Page: AlertsPage },
  desktop: { label: 'Desktop', Page: DesktopPage },
  automations: { label: 'Automations', Page: AutomationsPage },
  silas: { label: 'Silas', Page: SilasPage },
  memory: { label: 'Memory', Page: MemoryPage },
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
  if (health.data?.build === undefined) return null
  const { version, build } = health.data
  const committed =
    build.commitTime === null ? '' : `, committed ${new Date(build.commitTime).toLocaleString()}`
  return (
    <span className={sk.build} title={`Silas Portals ${version}${committed}`}>
      build {build.id}
    </span>
  )
}

/**
 * How many proposals wait for the owner's yes (#148): the number in amber on the Automations link,
 * whose page has the inbox at its top; none waiting, none.
 */
function WaitingCount() {
  const inbox = useCoreGet(INBOX, ProposalsView, { refetchMs: 60_000 })
  const n = inbox.data?.pending.length ?? 0
  if (n === 0) return null
  return (
    <span className={sk.count} title={`${String(n)} waiting in the inbox`}>
      {n}
      <span className={styles.hidden}> waiting</span>
    </span>
  )
}

/**
 * A page that throws while it draws (#816): one line and "Try again" in its place, and the rail
 * stays. Keyed by the page, so picking another page starts clean.
 */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override componentDidCatch(err: unknown) {
    console.error('A hub page failed to draw', err)
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className={sk.broken} role="alert">
        <p>This page couldn&apos;t be shown.</p>
        <Button
          onClick={() => {
            this.setState({ failed: false })
          }}
        >
          Try again
        </Button>
      </div>
    )
  }
}

/**
 * Every hub page on a paired screen (#99): the pages need admin, which only the hub machine holds
 * (ADR-0019), so each says so instead of failing, and lists the portals this browser can open.
 */
export function OnTheHub() {
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const open = (plugins.data?.plugins ?? []).filter((p) => p.widget)
  return (
    <div className={sk.broken} role="status">
      <p>Open this on the hub. Its settings change only on the hub machine itself.</p>
      {open.length > 0 && (
        <ul aria-label="Portals on this screen">
          {open.map((p) => (
            <li key={p.id}>
              <a href={`/widget.html#/${encodeURIComponent(p.id)}?view=focus`}>{p.name}</a>
            </li>
          ))}
        </ul>
      )}
    </div>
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

/** Why the desktop couldn't start, by the code the shell's fall back puts in the address (#726). */
const DESKTOP_FAULTS: Readonly<Record<string, string>> = {
  window: 'its window could not be made',
  ready: 'its page never got ready',
  renderer: 'its renderer or browser process failed twice in a minute',
}

/**
 * `hub.html#/<page>?desktop=<code>`: the hub the shell opened because the desktop couldn't start
 * (ADR-0039, decision 5), the line it shows; null for any other code, or none.
 */
export function desktopFault(hash: string): string | null {
  const code = new URLSearchParams(hash.replace(/^[^?]*\??/, '')).get('desktop') ?? ''
  const why = Object.hasOwn(DESKTOP_FAULTS, code) ? DESKTOP_FAULTS[code] : undefined
  return why === undefined
    ? null
    : `The desktop couldn't start (${why}). It tries again at the next start.`
}

/** Leaves the hub screen: the shell closes the scene's hub; outside the app, this window. */
function leave() {
  if (!inShell()) {
    if (window.opener !== null) window.close()
    return
  }
  invoke('hub_leave').catch((err: unknown) => {
    noteRefusal(err)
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
  const wall = useRef<HTMLDivElement>(null)
  // A new page opens at its top (#815): the wall is the one scroller, and it outlives the page.
  useLayoutEffect(() => {
    if (wall.current !== null) wall.current.scrollTop = 0
  }, [page, portal])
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
  // On a paired screen (#99) every page needs admin, which stays on the hub machine.
  const paired = usePaired()
  const fault = desktopFault(hash)
  // The console skin (#702): the root carries the console family and the mark, whatever gate
  // style core answers.
  return (
    <div
      className={scene ? `${styles.hub} ${sk.root} ${sk.plate}` : `${styles.hub} ${sk.root}`}
      data-scene={scene ? '' : undefined}
      data-wb-family="console"
      data-hub-skin="console"
    >
      <header className={sk.side}>
        <div className={sk.brand}>
          <i aria-hidden="true" />
          {scene ? <h1>{SCENE_HEADING}</h1> : <span>Silas Portals</span>}
        </div>
        <nav ref={nav} className={sk.nav} aria-label="Hub pages">
          {Object.entries(PAGES).map(([id, { label }]) => (
            <a
              key={id}
              href={scene ? `#/${id}?scene=1` : `#/${id}`}
              title={label}
              aria-current={id === page ? 'page' : undefined}
            >
              <span className={sk.glyph}>
                <PageIcon page={id as PageId} />
              </span>
              <span className={styles.navLabel}>{label}</span>
              {id === 'automations' && !paired && <WaitingCount />}
            </a>
          ))}
        </nav>
        <div className={styles.foot}>
          {/* The way out, as a row of the rail (#826): the word and its key; the × alone under 900 px. */}
          {scene && (
            <button
              type="button"
              className={sk.leave}
              onClick={leave}
              aria-label="Leave the hub"
              title="Leave the hub (Esc)"
            >
              <span aria-hidden="true">×</span>
              <span className={styles.navLabel}>Leave</span>
              <kbd>Esc</kbd>
            </button>
          )}
          <Build />
        </div>
      </header>
      <div ref={wall} className={scene ? `${styles.wall} ${plate.scroll}` : styles.wall}>
        {fault !== null && (
          <p className={sk.fault} role="status">
            {fault}
          </p>
        )}
        <TelegramNotice />
        <main className={page === 'gallery' ? undefined : styles.main} data-wb-family="console">
          <PageBoundary key={portal === null ? page : `portals/${portal}`}>
            <Suspense fallback={null}>
              {paired ? (
                <OnTheHub />
              ) : portal === null ? (
                <Page />
              ) : (
                <PortalPage key={portal} id={portal} />
              )}
            </Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
  )
}
