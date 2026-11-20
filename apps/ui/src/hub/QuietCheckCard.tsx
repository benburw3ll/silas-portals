// The quiet check's switch (#513), off by default: with it on, a portal used most days that has
// gone quiet for 5 days gets one question, at most once a month: make it easier, pause its
// reminders, or leave it. It waits under Waiting for your yes, and in Telegram.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card, Toggle } from '@silas/ui'
import { z } from 'zod'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const QUIET = '/v1/coach/quiet'
const QuietView = z.object({ on: z.boolean() })
const QUIET_LABEL = 'Ask once when a portal goes quiet'

export function QuietCheckCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useCoreGet(QUIET, QuietView)
  const save = useMutation<z.output<typeof QuietView>, CoreError, boolean>({
    mutationFn: (on) => client.request('PATCH', QUIET, QuietView, { body: { on } }),
    onSuccess: (next) => {
      queryClient.setQueryData(coreKey(QUIET), next)
    },
  })
  return (
    <Card title="A portal gone quiet">
      <LoadLine read={view} />
      {view.data !== undefined && (
        // The switch then its words, like the page's other switches; the label's text is the
        // switch's own name, so a click on it presses the switch once and it has one name.
        <label className={styles.line}>
          <Toggle
            label={QUIET_LABEL}
            checked={view.data.on}
            disabled={save.isPending}
            onChange={(on) => {
              save.mutate(on)
            }}
          />
          {QUIET_LABEL}
        </label>
      )}
      <p className={styles.muted}>
        When a portal you used on 10 of the last 28 days has gone 5 days without use, Silas asks
        once: make it easier, pause its reminders, or leave it. At most once a month for each
        portal. Nothing changes until you choose, and no AI is used.
      </p>
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </Card>
  )
}
