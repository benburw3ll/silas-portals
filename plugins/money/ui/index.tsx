// Money's widget (ADR-0096): what was sent from Telegram this month, and the last amounts with
// each one's day and state. It only shows: an amount is added, tried again or undone in Telegram,
// by the owner's own message and its buttons.
import { NOT_SET_UP } from '@silas/sdk'
import { useConnection, useQuery } from '@silas/sdk/react'
import { StaleBadge, Stat, WidgetFrame } from '@silas/ui'
import type { CSSProperties } from 'react'
import { dollars } from '../amount.ts'
import { recent, updated, type Entry } from '../contract.ts'
import { manifest } from '../manifest.ts'

const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto auto',
  gap: 12,
  alignItems: 'baseline',
  padding: '6px 0',
  borderTop: '1px solid var(--wb-card-border)',
  fontSize: 13,
}
const HOW = 'Send the bot only an amount, like $250, and it is added as cash in.'

/** "Today", or "Mar 4": the owner's day, counted from the server's today. */
const dayWords = (day: string, today: string) =>
  day === today
    ? 'Today'
    : new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
        timeZone: 'UTC',
        month: 'short',
        day: 'numeric',
      })

const STATE: Record<Entry['state'], { words: string; color: string }> = {
  sent: { words: 'Added', color: 'var(--wb-text-muted)' },
  waiting: { words: 'Not confirmed', color: 'var(--wb-tone-warn)' },
  undone: { words: 'Undone', color: 'var(--wb-text-muted)' },
}

/** A set-up line with its backticked parts (a command) as code (#1504), as WHOOP's body does. */
function StepText({ text }: { text: string }) {
  return <>{text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>
}

export default function Widget() {
  const q = useQuery(recent, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = q.data
  const setup = q.error?.code === NOT_SET_UP
  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      width={340}
      actions={
        data === undefined ? undefined : (
          <StaleBadge
            updatedAt={new Date(q.dataUpdatedAt)}
            staleAfterMs={Number.POSITIVE_INFINITY}
            offline={offline}
          />
        )
      }
    >
      {data === undefined ? (
        q.error === null ? (
          <p style={muted}>Loading…</p>
        ) : (
          <p
            role="alert"
            style={{
              margin: 0,
              fontSize: 13,
              color: setup ? 'var(--wb-tone-warn)' : 'var(--wb-tone-bad)',
            }}
          >
            <StepText text={q.error.message} />
          </p>
        )
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          <Stat label="Sent this month" value={dollars(data.monthCents)} />
          {data.entries.length === 0 ? (
            <p style={muted}>Nothing sent yet. {HOW}</p>
          ) : (
            <>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {data.entries.map((e) => (
                  <li key={e.id} style={row}>
                    <span>{dayWords(e.day, data.today)}</span>
                    <span style={{ fontSize: 12, color: STATE[e.state].color }}>
                      {STATE[e.state].words}
                    </span>
                    <span
                      style={{
                        ...number,
                        textDecoration: e.state === 'undone' ? 'line-through' : undefined,
                      }}
                    >
                      {dollars(e.cents)}
                    </span>
                  </li>
                ))}
              </ul>
              <p style={muted}>{HOW}</p>
            </>
          )}
        </div>
      )}
    </WidgetFrame>
  )
}
