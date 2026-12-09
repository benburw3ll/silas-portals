import { CoreError, type CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import type { QueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { clientFor, readBoot, unpaired } from './boot.ts'
import { SHOWN_EVENT } from './shell.ts'
import styles from './Booted.module.css'

type State = { client: CoreClient; screen: boolean } | { error: string } | { unpaired: true } | null

const Screen = createContext(false)

/**
 * Whether this page is a screen's (#99): a paired browser on core's screens listener, or the Mac
 * app's web view. A screen never holds admin (core refuses it there), so it shows the portals and
 * leaves settings to the hub.
 */
export const useScreen = (): boolean => useContext(Screen)

/** Says whether the page is a screen's; Booted provides it, a test may too. */
export const ScreenProvider = Screen.Provider

/** What a screen whose app pairs it itself (the Mac app) shows once the hub has unpaired it. */
export const UNPAIRED_LINE = 'This screen was unpaired. Pair it again from the menu.'

/**
 * Watches a screen for the hub unpairing it (#99): its event socket closing for good (core closes
 * a revoked device's sockets with 4401, and the SDK stops) or an answer of 401. Either only asks
 * `check` (core's whoami), since a socket also drops while core restarts; `onUnpaired` runs once,
 * when core says it no longer knows this screen. Returns a function that stops watching.
 */
export function watchUnpaired(
  client: CoreClient,
  queryClient: QueryClient,
  check: () => Promise<boolean>,
  onUnpaired: () => void,
): () => void {
  let done = false
  const probe = () => {
    if (done) return
    void check().then((gone) => {
      if (gone && !done) {
        done = true
        onUnpaired()
      }
    })
  }
  const refused = (err: unknown) => err instanceof CoreError && err.status === 401
  const stops = [
    client.events.onStatus((status) => {
      if (status === 'offline') probe()
    }),
    queryClient.getQueryCache().subscribe((e) => {
      if (e.type === 'updated' && e.action.type === 'error' && refused(e.action.error)) probe()
    }),
    queryClient.getMutationCache().subscribe((e) => {
      if (e.type === 'updated' && e.action.type === 'error' && refused(e.action.error)) probe()
    }),
  ]
  return () => {
    done = true
    for (const stop of stops) stop()
  }
}

/** Reads the boot configuration, then renders its children with core available. */
export function Booted({ plugin, children }: { plugin: string | null; children: ReactNode }) {
  const [state, setState] = useState<State>(null)
  const [queryClient] = useState(createQueryClient)
  // Hidden widgets are really hidden; when the shell shows them again, their data refetches.
  useEffect(() => {
    const refetch = () => {
      void queryClient.invalidateQueries()
    }
    window.addEventListener(SHOWN_EVENT, refetch)
    return () => {
      window.removeEventListener(SHOWN_EVENT, refetch)
    }
  }, [queryClient])
  useEffect(() => {
    let client: CoreClient | undefined
    let stop: (() => void) | undefined
    let live = true
    readBoot().then(
      (boot) => {
        if (!live) return
        client = clientFor(boot, plugin)
        if (boot.screen) {
          stop = watchUnpaired(
            client,
            queryClient,
            () => unpaired(boot),
            () => {
              client?.close()
              // A paired browser pairs again on the pair page; the Mac app pairs from its menu.
              if (boot.token === null) location.replace('/pair')
              else setState({ unpaired: true })
            },
          )
        }
        setState({ client, screen: boot.screen })
      },
      (err: unknown) => {
        setState({ error: err instanceof Error ? err.message : String(err) })
      },
    )
    return () => {
      live = false
      stop?.()
      client?.close()
    }
  }, [plugin, queryClient])

  if (state === null) return null
  if ('unpaired' in state) {
    return (
      <p className={styles.unpaired} role="status" data-wb-family="console">
        {UNPAIRED_LINE}
      </p>
    )
  }
  if ('error' in state) {
    return (
      <div className={styles.error} role="alert">
        <strong>Silas Portals can’t start this window.</strong>
        <p>{state.error}</p>
      </div>
    )
  }
  return (
    <CoreProvider client={state.client} queryClient={queryClient}>
      <ScreenProvider value={state.screen}>{children}</ScreenProvider>
    </CoreProvider>
  )
}
