// Settings → Devices, "Add a Mac" (#1515, ADR-0100): the one step the private network still misses,
// with its one button. The owner's own steps (install, sign in, certificates) are pages the button
// opens, and the card looks again by itself until the step is done; the last one core does, and
// the pairing code shows at once.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { z } from 'zod'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const SETUP = '/v1/devices/setup'

export const SetupView = z.object({
  step: z.enum(['install', 'signIn', 'certificates', 'serve', 'ready']),
  host: z.string().nullable(),
  link: z.string().nullable(),
})
type SetupView = z.output<typeof SetupView>

/** How often the card looks again while a step of the owner's is open. */
const LOOK_MS = 4_000

/** The steps a person does: what to do, and the button that opens the page for it. */
function ownStep(view: SetupView): { at: number; text: string; button: string } | null {
  switch (view.step) {
    case 'install':
      return {
        at: 1,
        text: 'Install Tailscale on this PC. It is a private network between your own devices, free for one person.',
        button: 'Get Tailscale',
      }
    case 'signIn':
      return view.link === null
        ? {
            at: 2,
            text: 'Open Tailscale from its icon by the clock, sign in and connect.',
            button: 'Check again',
          }
        : { at: 2, text: 'Sign in to Tailscale on this PC.', button: 'Sign in' }
    case 'certificates':
      return {
        at: 3,
        text: `On Tailscale's DNS page, switch on MagicDNS, then HTTPS Certificates. They put this PC's Tailscale name${
          view.host === null ? '' : ` (${view.host})`
        } in a public list, so rename the PC in Tailscale first if it says something personal.`,
        button: 'Open the DNS page',
      }
    case 'serve':
    case 'ready':
      return null
  }
}

export function AddMac({ onReady, busy }: { onReady: () => void; busy: boolean }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const seen = queryClient.getQueryData<SetupView>(coreKey(SETUP))
  const waiting = seen !== undefined && ownStep(seen) !== null
  const setup = useCoreGet(SETUP, SetupView, waiting ? { refetchMs: LOOK_MS } : {})
  const finish = useMutation<SetupView, CoreError>({
    mutationFn: () => client.request('POST', SETUP, SetupView),
    onSuccess: (view) => {
      queryClient.setQueryData(coreKey(SETUP), view)
      onReady()
    },
  })
  if (setup.data === undefined) return <LoadLine read={setup} />
  const { link } = setup.data
  const step = ownStep(setup.data)
  return (
    <div className={styles.stack}>
      <p className={styles.hint}>
        {step === null
          ? 'The Mac shows this same Silas. Everything you are signed in to stays on this PC, so there is nothing to sign in to again.'
          : `Add a Mac, step ${String(step.at)} of 3. ${step.text}`}
      </p>
      <div className={styles.actions}>
        {step === null ? (
          <Button
            variant="primary"
            disabled={finish.isPending || busy}
            onClick={() => {
              finish.mutate()
            }}
          >
            {finish.isPending ? 'Setting up…' : 'Add a Mac'}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              if (link === null) void setup.refetch()
              else window.open(link, '_blank', 'noopener')
            }}
          >
            {step.button}
          </Button>
        )}
      </div>
      {finish.error !== null && (
        <p className={styles.error} role="alert">
          {finish.error.message}
        </p>
      )}
    </div>
  )
}
