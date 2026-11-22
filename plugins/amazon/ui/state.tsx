// The state line: one quiet line about reading Amazon through the owner's browser. "Read 12
// minutes ago" with Refresh; amber with the attention text when Amazon wants a sign-in or
// changed its pages; "Browser closed, showing what was read at 09:40" when the browser is away,
// never red. Nothing shows while no browser is linked: Set-up says how.
import { useAction, useOwner } from '@silas/sdk/react'
import { Button, formatAge } from '@silas/ui'
import type { CSSProperties } from 'react'
import { arriving, overview, refresh, type Source } from '../contract.ts'
import { STORE_HOSTS } from '../stores.ts'
import { openOnAmazon } from './basket.tsx'
import { clockOf } from './format.ts'
import { muted } from './shared.tsx'

const line: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 26 }

/** The line's words and whether it is amber. */
export function stateText(
  source: Source,
  timeZone: string | undefined,
  now = Date.now(),
): { text: string; amber: boolean } {
  if (source.attention !== null) return { text: source.attention, amber: true }
  if (source.away) {
    return {
      text:
        source.readAt === null
          ? 'Browser closed'
          : `Browser closed, showing what was read at ${clockOf(source.readAt, timeZone)}`,
      amber: false,
    }
  }
  if (source.readAt === null) return { text: 'Not read yet', amber: false }
  const age = now - new Date(source.readAt).getTime()
  return { text: age < 60_000 ? 'Read just now' : `Read ${formatAge(age)} ago`, amber: false }
}

export function StateLine({ source, store }: { source: Source; store: string | null }) {
  const timeZone = useOwner()?.timeZone
  const run = useAction(refresh, { invalidates: [overview, arriving] })
  if (!source.linked) return null
  const { text, amber } = stateText(source, timeZone)
  const note = run.error?.message ?? run.data?.note ?? null
  // A sign-in or a robot check is the owner's, in their own browser: Open Amazon takes them there.
  const signIn =
    source.attention === 'Sign in to Amazon in your browser' &&
    store !== null &&
    STORE_HOSTS.includes(store)
  return (
    <div>
      <div style={line} data-testid="amazon-state">
        <span
          style={
            amber ? { color: 'var(--wb-tone-warn)', fontSize: 12, flex: 1 } : { ...muted, flex: 1 }
          }
        >
          {text}
        </span>
        {signIn && (
          <Button
            onClick={() => {
              openOnAmazon(`https://${store}/`)
            }}
          >
            Open Amazon
          </Button>
        )}
        {!source.away && (
          <Button
            disabled={run.isPending}
            onClick={() => {
              run.mutate({})
            }}
          >
            Refresh
          </Button>
        )}
      </div>
      {note !== null && (
        <p style={{ ...muted, margin: '2px 0 0' }} aria-live="polite">
          {note}
        </p>
      )}
    </div>
  )
}
