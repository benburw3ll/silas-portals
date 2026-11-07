// The hub window: one page per hash route, so the shell opens hub.html and links work without
// a server-side router.
import { Gallery } from '@silas/ui/gallery'
import { useEffect, useState } from 'react'
import { Health, ProposalsView, useCoreGet } from './api.ts'
import { AssistantPage } from './AssistantPage.tsx'
import { AutomationsPage } from './AutomationsPage.tsx'
import styles from './Hub.module.css'
import { INBOX } from './Inbox.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { UsagePage } from './UsagePage.tsx'
import { WidgetsPage } from './WidgetsPage.tsx'

const PAGES = {
  widgets: { label: 'Widgets', Page: WidgetsPage },
  usage: { label: 'Usage', Page: UsagePage },
  automations: { label: 'Automations', Page: AutomationsPage },
  assistant: { label: 'Assistant', Page: AssistantPage },
  settings: { label: 'Settings', Page: SettingsPage },
  gallery: { label: 'Design', Page: Gallery },
} as const
type PageId = keyof typeof PAGES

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
  const id = location.hash.replace(/^#\/?/, '')
  return Object.hasOwn(PAGES, id) ? (id as PageId) : 'widgets'
}

export function Hub() {
  const [page, setPage] = useState<PageId>(pageFromHash)
  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash())
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  const { Page } = PAGES[page]
  return (
    <div className={styles.hub}>
      <header className={styles.top}>
        <span className={styles.brand}>Silas Portals</span>
        <nav className={styles.nav} aria-label="Hub pages">
          {Object.entries(PAGES).map(([id, { label }]) => (
            <a key={id} href={`#/${id}`} aria-current={id === page ? 'page' : undefined}>
              {label}
              {id === 'assistant' && <WaitingCount />}
            </a>
          ))}
        </nav>
        <Build />
      </header>
      <TelegramNotice />
      <main className={page === 'gallery' ? undefined : styles.main} data-wb-family="glass">
        <Page />
      </main>
    </div>
  )
}
