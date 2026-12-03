// The Now card (O46; docs/design/v1-screens.md section 10, "Now"): HOME or AWAY as the body's
// largest text and since when, "Away after N min off Wi-Fi" with N changed in place, the named
// device's last sighting and the Pause switch. While no device is named the search
// (./search.tsx) stands in its place; paused, the word is PAUSED with one muted line.
import { useAction } from '@silas/sdk/react'
import { Button, Card, Num, Toggle } from '@silas/ui'
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AwayAfterMinutes, setPaused, setSettings, status, type Status } from '../contract.ts'
import { Search } from './search.tsx'
import { agoText, Failure, field, muted, row, stack, text, useTimes } from './shared.tsx'

/** The big word: the largest text in the body, in capitals; the good tone only at home. */
const word = (color: string): CSSProperties => ({
  flex: 1,
  minWidth: 0,
  fontSize: 30,
  fontWeight: 600,
  lineHeight: 1.1,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color,
})

/** The number in "Away after 30 min": a control drawn as the number itself, underlined. */
const number: CSSProperties = {
  padding: '0 2px',
  border: 'none',
  borderBottom: '1px dashed var(--wb-text-muted)',
  borderRadius: 0,
  background: 'transparent',
  backdropFilter: 'none',
  color: 'var(--wb-text)',
  fontSize: 'inherit',
  fontWeight: 'inherit',
}

/** Whether a device is named yet: until one is, the search stands in Now's place. */
export const isSetUp = (data: Status): boolean => data.setup === null && data.devices.length > 0

/**
 * The away time, changed in place: a press turns the number into a field (1 to 180) that saves
 * on Enter or on leaving it, and Escape puts the old number back.
 */
function AwayAfter(props: {
  minutes: number
  disabled: boolean
  onSave: (minutes: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  // Set once the field is done with (saved or put back), so the blur its closing causes is not
  // a second save.
  const done = useRef(false)
  const finish = (save: boolean) => {
    if (done.current || draft === null) return
    done.current = true
    const next = Number(draft)
    if (save && AwayAfterMinutes.safeParse(next).success && next !== props.minutes) {
      props.onSave(next)
    }
    setDraft(null)
  }
  if (draft === null) {
    return (
      <Button
        style={number}
        aria-label={`Away after ${String(props.minutes)} minutes. Change`}
        disabled={props.disabled}
        onClick={() => {
          done.current = false
          setDraft(String(props.minutes))
        }}
      >
        <Num>{props.minutes}</Num>
      </Button>
    )
  }
  return (
    <input
      aria-label="Minutes off Wi-Fi before away"
      type="number"
      inputMode="numeric"
      min={1}
      max={180}
      step={1}
      // The field takes the keyboard where the number was.
      autoFocus
      style={{ ...field, width: 64, padding: '1px 6px', fontFamily: 'var(--wb-font-number)' }}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value)
      }}
      onBlur={() => {
        finish(true)
      }}
      // In the capture phase, so the frame's own Escape never closes the pane first.
      onKeyDownCapture={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          finish(false)
        }
      }}
    />
  )
}

export function NowCard({
  data,
  at,
  offline,
  reread,
}: {
  data: Status | undefined
  /** When the status was read: a sighting's age is as of then. */
  at: number
  offline: boolean
  /** Reads the status again: a call met the pause on its way. */
  reread: () => void
}) {
  const pause = useAction(setPaused, { invalidates: [status] })
  const save = useAction(setSettings, { invalidates: [status] })
  const { when } = useTimes()
  // The latest change's failure only: a line from an earlier one goes once a later one is made.
  const failed = [pause, save].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).isError

  let body: ReactNode
  if (data === undefined) {
    body = <p style={muted}>Loading…</p>
  } else {
    // The switch says what it does beside it, as the mockup's [Pause]; a press on the word
    // switches it too.
    const toggle = (
      <label style={{ ...row, flex: 'none', cursor: 'pointer' }}>
        <span style={muted}>Pause</span>
        <Toggle
          checked={data.paused}
          label="Pause"
          disabled={offline || pause.isPending}
          onChange={(paused) => {
            pause.mutate({ paused })
          }}
        />
      </label>
    )
    if (data.paused) {
      body = (
        <>
          <p style={row}>
            <span style={word('var(--wb-text-secondary)')}>Paused</span>
          </p>
          <p style={row}>
            <span style={{ ...muted, flex: 1 }}>
              Nothing is looked for until you switch it back on.
            </span>
            {toggle}
          </p>
        </>
      )
    } else if (!isSetUp(data)) {
      body = <Search offline={offline} onPaused={reread} />
    } else {
      // The newest sighting of the named devices; the first one's name before any.
      const seen = data.devices
        .filter((d) => d.seenAt !== null)
        .sort((a, b) => Date.parse(b.seenAt ?? '') - Date.parse(a.seenAt ?? ''))[0]
      const first = data.devices[0]?.id ?? 'Phone'
      const looking = data.since === null
      body = (
        <>
          <p style={{ ...row, alignItems: 'baseline' }}>
            <span
              style={word(
                looking
                  ? 'var(--wb-text-secondary)'
                  : data.home
                    ? 'var(--wb-tone-good-to)'
                    : 'var(--wb-text)',
              )}
            >
              {looking ? 'Looking' : data.home ? 'Home' : 'Away'}
            </span>
            {data.since === null ? null : (
              <span style={muted}>
                since <Num>{when(data.since)}</Num>
              </span>
            )}
          </p>
          {looking ? <p style={muted}>The first check runs within a minute.</p> : null}
          <p style={{ ...text, color: 'var(--wb-text-secondary)' }}>
            Away after{' '}
            <AwayAfter
              minutes={data.awayAfterMinutes}
              disabled={offline || save.isPending}
              onSave={(awayAfterMinutes) => {
                save.mutate({ awayAfterMinutes })
              }}
            />{' '}
            min off Wi-Fi
          </p>
          <p style={row}>
            <span style={{ flex: 1, minWidth: 0, color: 'var(--wb-text-secondary)' }}>
              {seen?.seenAt == null ? (
                `${first} not seen yet`
              ) : (
                <>
                  {seen.id} seen <Num>{agoText(seen.seenAt, at)}</Num>
                </>
              )}
            </span>
            {toggle}
          </p>
        </>
      )
    }
  }

  return (
    <Card>
      {/* A plain wrapper: a card's own child carries no inline style (the focus view reads those). */}
      <div data-testid="presence-now">
        <div style={stack}>
          {body}
          {failed ? <Failure>That didn&apos;t work. Try again.</Failure> : null}
        </div>
      </div>
    </Card>
  )
}
