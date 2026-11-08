// The example plugin's widget: sends an echo and shows the echoed event arrive live. It shows
// the whole path a real widget takes: an action through useAction, an event through useLatest,
// and the connection through a StaleBadge.
import { useAction, useConnection, useLatest } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Stat,
  StaleBadge,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState } from 'react'
import { echo, echoed } from '../contract.ts'

export default function ExampleWidget() {
  const [text, setText] = useState('hello')
  const send = useAction(echo)
  const last = useLatest(echoed)
  const offline = useConnection() === 'offline'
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
      actions={
        <StaleBadge
          updatedAt={last?.at ?? null}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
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
    </WidgetFrame>
  )
}
