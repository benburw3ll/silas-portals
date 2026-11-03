// The hub window: one page per hash route, so the shell opens hub.html and links work without
// a server-side router.
import { Gallery } from '@widgetbutler/ui/gallery'
import { useEffect, useState } from 'react'
import { AssistantPage } from './AssistantPage.tsx'
import styles from './Hub.module.css'
import { SettingsPage } from './SettingsPage.tsx'
import { UsagePage } from './UsagePage.tsx'
import { WidgetsPage } from './WidgetsPage.tsx'

const PAGES = {
  widgets: { label: 'Widgets', Page: WidgetsPage },
  usage: { label: 'Usage', Page: UsagePage },
  assistant: { label: 'Assistant', Page: AssistantPage },
  settings: { label: 'Settings', Page: SettingsPage },
  gallery: { label: 'Design', Page: Gallery },
} as const
type PageId = keyof typeof PAGES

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
        <span className={styles.brand}>WidgetButler</span>
        <nav className={styles.nav} aria-label="Hub pages">
          {Object.entries(PAGES).map(([id, { label }]) => (
            <a key={id} href={`#/${id}`} aria-current={id === page ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </header>
      <main className={page === 'gallery' ? undefined : styles.main} data-wb-family="glass">
        <Page />
      </main>
    </div>
  )
}
