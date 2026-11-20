// Gmail (ADR-0047): new orders from Amazon's order emails, read-only, so the orders stay fresh
// between exports. The card connects Gmail (a sign-in in the browser), checks it now, says when
// it last checked and what it added, and disconnects it. It stays hidden until its state loads.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card, formatAge } from '@silas/ui'
import { useState } from 'react'
import {
  mail,
  mailCheck,
  mailConnect,
  mailDisconnect,
  orders,
  overview,
  updated,
  type MailState,
} from '../contract.ts'
import { counted } from './format.ts'
import { muted } from './shared.tsx'

const buttons = { display: 'flex', gap: 8, flexWrap: 'wrap' } as const

/** "Checked 5 min ago, added 3 order lines." */
function checkedText(state: MailState): string {
  if (state.checkedAt === null) return 'Not checked yet.'
  const age = Date.now() - new Date(state.checkedAt).getTime()
  const when = age < 60_000 ? 'just now' : `${formatAge(age)} ago`
  const added =
    state.added > 0 ? `, added ${counted(state.added, 'order line', 'order lines')}` : ''
  return `Checked ${when}${added}. Checks every hour.`
}

export function MailCard() {
  const query = useQuery(mail, {}, { refreshOn: [updated] })
  const invalidates = [mail, overview, orders]
  const connect = useAction(mailConnect, { invalidates })
  const check = useAction(mailCheck, { invalidates })
  const disconnect = useAction(mailDisconnect, { invalidates })
  const [note, setNote] = useState<string | null>(null)
  const state = query.data
  if (state === undefined) return null
  const busy = connect.isPending || check.isPending || disconnect.isPending
  const failed = connect.error ?? check.error ?? disconnect.error
  return (
    <Card title="Gmail">
      {state.connected ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <p style={{ ...muted, margin: 0 }}>{checkedText(state)}</p>
          {state.error !== null && (
            <p role="alert" style={{ margin: 0 }}>
              {state.error}
            </p>
          )}
          <div style={buttons}>
            <Button
              disabled={busy}
              onClick={() => {
                check.mutate({})
              }}
            >
              {check.isPending ? 'Checking…' : 'Check now'}
            </Button>
            {state.error !== null && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  setNote('Sign in to Google in the browser window that opened.')
                  connect.mutate(
                    {},
                    {
                      onSettled: () => {
                        setNote(null)
                      },
                    },
                  )
                }}
              >
                Connect Gmail again
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={() => {
                disconnect.mutate({})
              }}
            >
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
          <p style={{ margin: 0 }}>
            New orders can come from Amazon&apos;s order emails in your Gmail, read-only, so you
            don&apos;t need a new export to stay up to date.
          </p>
          {!state.client && state.step !== null && (
            <p style={{ ...muted, margin: 0 }}>First: {state.step}</p>
          )}
          <Button
            variant="primary"
            disabled={busy || !state.client}
            onClick={() => {
              setNote('Sign in to Google in the browser window that opened.')
              connect.mutate(
                {},
                {
                  onSettled: () => {
                    setNote(null)
                  },
                },
              )
            }}
          >
            {connect.isPending ? 'Waiting for the sign-in…' : 'Connect Gmail'}
          </Button>
        </div>
      )}
      {note !== null && (
        <p aria-live="polite" style={{ ...muted, margin: '6px 0 0' }}>
          {note}
        </p>
      )}
      {connect.data?.connected === false && (
        <p role="alert" style={{ margin: '6px 0 0' }}>
          {connect.data.message}
        </p>
      )}
      {failed !== null && (
        <p role="alert" style={{ margin: '6px 0 0' }}>
          {failed.message}
        </p>
      )}
    </Card>
  )
}
