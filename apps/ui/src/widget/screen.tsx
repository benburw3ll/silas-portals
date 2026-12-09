// A portal's page on a screen (#99): widget.html#/<id>?view=focus, opened from a screen's home
// (hub/ScreenHome.tsx) on a paired browser or in the Mac app. The console's windows draw a body on
// the console's own surface; a screen's page has none under it, so it paints the console's surface
// over the whole page, a slim bar with the way back to the portals and the portal's name, and the
// body at a comfortable width. No close, keep or Expand: those are the console's.
import { useCore } from '@silas/sdk/react'
import { WidgetFamilyOverride, WidgetOpenContext } from '@silas/ui'
import { useQuery } from '@tanstack/react-query'
import { useEffect, type ReactNode } from 'react'
import { z } from 'zod'
import { useScreen } from '../Booted.tsx'
import { FocusChrome, type FocusPlace, type WideSize } from './focus.ts'
import styles from './screen.module.css'

/** A screen's home: hub.html, which shows a screen the portals it can open. */
export const SCREEN_HOME = '/hub.html'

/** A portal's page on a screen. */
export const portalHref = (id: string) => `/widget.html#/${encodeURIComponent(id)}?view=focus`

const Names = z.object({ plugins: z.array(z.object({ id: z.string(), name: z.string() })) })

/** The portal's name as core lists it for this screen; empty until read. */
function usePortalName(plugin: string): string {
  const client = useCore()
  const names = useQuery({
    queryKey: ['screen', '/v1/plugins'],
    queryFn: () => client.request('GET', '/v1/plugins', Names),
  })
  return names.data?.plugins.find((p) => p.id === plugin)?.name ?? ''
}

/** Opens another portal's page: the address changes, and the hashchange below loads it. */
const openPortal = (id: string) => {
  location.assign(portalHref(id))
}

export function ScreenPortal({ plugin, children }: { plugin: string; children: ReactNode }) {
  const name = usePortalName(plugin)
  useEffect(() => {
    if (name !== '') document.title = `${name} · Silas Portals`
  }, [name])
  // The page reads its portal from the address once (main.tsx), so another portal's address (a
  // body's own link, the browser's back and forward) loads the page afresh.
  useEffect(() => {
    const load = () => {
      location.reload()
    }
    window.addEventListener('hashchange', load)
    return () => {
      window.removeEventListener('hashchange', load)
    }
  }, [])
  return (
    <div className={styles.page} data-wb-family="console">
      <nav className={styles.bar} aria-label="This screen">
        <a className={styles.back} href={SCREEN_HOME}>
          <span aria-hidden="true">‹</span> Portals
        </a>
        {name !== '' && <span className={styles.name}>{name}</span>}
      </nav>
      <main className={styles.body}>
        <WidgetOpenContext.Provider value={openPortal}>
          <WidgetFamilyOverride value="console">{children}</WidgetFamilyOverride>
        </WidgetOpenContext.Provider>
      </main>
    </div>
  )
}

/**
 * The focus view: on a screen, the portal's page (ScreenPortal); in the console's windows, the
 * focus chrome exactly as it was (FocusChrome).
 */
export function FocusView(props: {
  plugin: string
  root: HTMLElement
  place: FocusPlace
  wide?: WideSize | undefined
  children: ReactNode
}) {
  return useScreen() ? (
    <ScreenPortal plugin={props.plugin}>{props.children}</ScreenPortal>
  ) : (
    <FocusChrome {...props} />
  )
}
