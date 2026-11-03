import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider, createQueryClient } from '@widgetbutler/sdk/react'
import { useEffect, useState, type ReactNode } from 'react'
import { clientFor, readBoot } from './boot.ts'
import { SHOWN_EVENT } from './shell.ts'
import styles from './Booted.module.css'

type State = { client: CoreClient } | { error: string } | null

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
        setState({ client })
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
        <strong>WidgetButler can’t start this window.</strong>
        <p>{state.error}</p>
      </div>
    )
  }
  return (
    <CoreProvider client={state.client} queryClient={queryClient}>
      {children}
    </CoreProvider>
  )
}
