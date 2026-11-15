// The example plugin's widget: sends an echo and shows the echoed event arrive live. It shows
// the whole path a real widget takes: an action through useAction, an event through useLatest,
// and the connection through a StaleBadge. On the portal's page (the hub screen, #468) it reads
// useWidgetPage() and lays its cards side by side across the page's full width.
import { useAction, useConnection, useLatest, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Stat,
  StaleBadge,
  useSlotCard,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState } from 'react'
import { addNote, echo, echoed, listNotes } from '../contract.ts'

export default function ExampleWidget() {
  const [text, setText] = useState('hello')
  const send = useAction(echo)
  const last = useLatest(echoed)
  const offline = useConnection() === 'offline'
  // On its page the widget takes the full width (`page="wide"`) and sets the cards in a row.
  const { page } = useWidgetPage()
  // The compact line (#295): the last echo's length, from what the widget already has.
  const compact: CompactLine = offline
    ? { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
    : last === null
      ? { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
      : { value: String(last.payload.length), state: 'Last echo', tone: 'good' }
  return (
    <WidgetFrame
      family="glass"
      title="Example"
      subtitle="Echoes text through core"
      compact={compact}
      width={300}
      page={page ? 'wide' : undefined}
      actions={
        <StaleBadge
          updatedAt={last?.at ?? null}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      <div
        data-testid="example-cards"
        style={
          page
            ? { display: 'grid', gridTemplateColumns: '1fr 1fr', alignItems: 'start', gap: 12 }
            : undefined
        }
      >
        <Card title="Send">
          <form
            style={{ display: 'flex', gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault()
              send.mutate({ text, times: 2 })
            }}
          >
            <input
              aria-label="Text to echo"
              value={text}
              maxLength={200}
              onChange={(e) => {
                setText(e.currentTarget.value)
              }}
              style={{
                flex: 1,
                padding: '6px 10px',
                border: '1px solid rgb(255 255 255 / 0.2)',
                borderRadius: 12,
                background: 'rgb(255 255 255 / 0.12)',
                color: 'inherit',
                font: 'inherit',
              }}
            />
            <Button type="submit" variant="primary" disabled={send.isPending}>
              Echo
            </Button>
          </form>
          {send.data !== undefined && <p aria-live="polite">{send.data.text}</p>}
          {send.error !== null && <p role="alert">{send.error.message}</p>}
        </Card>
        <Card title="Last echo">
          <Stat
            label="Length"
            value={last === null ? '--' : String(last.payload.length)}
            sub={last === null ? 'none yet' : last.at.toLocaleTimeString()}
          />
        </Card>
      </div>
    </WidgetFrame>
  )
}

/** The most notes the tally counts; more reads as "50+". */
const TALLY_MAX = 50

/**
 * The `tally` card (ADR-0032): drawn in a glance slot's own window under this portal's token, it
 * shows the note count and adds a note with the portal's own write action, so a card's write is
 * the owner's action in the portal's window. "Open below" opens the body under the slot.
 */
export function TallyCard() {
  const notes = useQuery(listNotes, { limit: TALLY_MAX })
  const add = useAction(addNote, { invalidates: [listNotes] })
  const { expand } = useSlotCard()
  const n = notes.data?.notes.length
  const count = n === undefined ? '--' : n >= TALLY_MAX ? `${String(TALLY_MAX)}+` : String(n)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <Stat label="Notes" value={count} />
      <Button
        variant="primary"
        disabled={add.isPending}
        onClick={() => {
          add.mutate({ text: 'A tally mark' })
        }}
      >
        Add a note
      </Button>
      <Button
        onClick={() => {
          expand()
        }}
      >
        Open below
      </Button>
      {add.error !== null && <span role="alert">{add.error.message}</span>}
    </div>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { tally: TallyCard }
