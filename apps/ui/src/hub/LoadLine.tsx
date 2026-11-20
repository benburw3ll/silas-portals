// A read's own line on the owner's hub pages (#899): "Loading…" before its first answer, and
// after a failure one line in words with "Try again". Nothing once it has answered.
import type { CoreError } from '@silas/sdk/client'
import { Button } from '@silas/ui'
import styles from './Hub.module.css'

/**
 * A failed read in words. The client words three failures itself, none of them for a screen: an
 * unreachable core (code `offline`), an answer in a shape this page can't read (`invalid_output`:
 * the hub and core are from different builds), and, when core sent no message, its own fallback
 * "Something went wrong (<code>)." (#858). Core's own message shows as it is.
 */
export function readFailure(error: CoreError): string {
  if (error.code === 'offline') {
    return "Core isn't answering. It restarts by itself: try again in a moment."
  }
  if (error.code === 'invalid_output') {
    return "The hub and core don't match. Restart Silas Portals."
  }
  if (error.message === `Something went wrong (${error.code}).`) {
    return "This couldn't be loaded."
  }
  return error.message
}

/** What the line reads of a query (`useCoreGet` returns one). */
export interface Read {
  isPending: boolean
  isFetching: boolean
  error: CoreError | null
  refetch: () => Promise<unknown>
}

export function LoadLine({ read }: { read: Read }) {
  if (read.error !== null) {
    return (
      <p className={styles.failedRead} role="alert">
        <span className={styles.error}>{readFailure(read.error)}</span>
        <Button
          disabled={read.isFetching}
          onClick={() => {
            void read.refetch()
          }}
        >
          Try again
        </Button>
      </p>
    )
  }
  return read.isPending ? <p className={styles.muted}>Loading…</p> : null
}
