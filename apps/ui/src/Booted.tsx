import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { clientFor, readBoot } from './boot.ts'
import { SHOWN_EVENT } from './shell.ts'
import styles from './Booted.module.css'

type State = { client: CoreClient; paired: boolean } | { error: string } | null

const Paired = createContext(false)

/**
 * Whether this page is a paired browser's on core's screens listener (#99): its boot holds no
 * token, only the device cookie, and a device never holds admin (core refuses it there).
 */
export const usePaired = (): boolean => useContext(Paired)

/** Says whether the page is a paired browser's; Booted provides it, a test may too. */
export const PairedProvider = Paired.Provider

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
    readBoot().then(
      (boot) => {
        client = clientFor(boot, plugin)
        setState({ client, paired: boot.token === null })
      },
      (err: unknown) => {
        setState({ error: err instanceof Error ? err.message : String(err) })
      },
    )
    return () => {
      client?.close()
    }
  }, [plugin])

  if (state === null) return null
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
      <PairedProvider value={state.paired}>{children}</PairedProvider>
    </CoreProvider>
  )
}
