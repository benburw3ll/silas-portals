import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { useEffect, useState, type ReactNode } from 'react'
import { clientFor, readBoot } from './boot.ts'
import styles from './Booted.module.css'

type State = { client: CoreClient } | { error: string } | null

/** Reads the boot configuration, then renders its children with core available. */
export function Booted({ plugin, children }: { plugin: string | null; children: ReactNode }) {
  const [state, setState] = useState<State>(null)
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
  return <CoreProvider client={state.client}>{children}</CoreProvider>
}
