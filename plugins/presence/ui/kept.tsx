// What is kept (O46; docs/design/v1-screens.md section 10): a closed fold at the bottom. Open, it
// reads presence.kept and shows the counts with their oldest and newest times, the newest
// arrivals and departures, each named device with Remove, and "Delete everything" behind its
// confirmation. Each confirmation asks once, in its own place.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card, Num } from '@silas/ui'
import { useId, useState, type ReactNode } from 'react'
import { forget, kept, removeDevice, status, updated, type Kept, type Status } from '../contract.ts'
import { Failure, label, list, muted, quiet, row, ruled, stack, text, useTimes } from './shared.tsx'

type Held = Kept['sightings']

/** A confirmation that asks once in its row's place; Escape or Keep puts the row back. */
function Confirm(props: {
  label: string
  children: ReactNode
  yes: string
  busy: boolean
  onYes: () => void
  onNo: () => void
}) {
  return (
    <div
      role="alertdialog"
      aria-label={props.label}
      style={{ ...row, flexWrap: 'wrap' }}
      // In the capture phase, so the frame's own Escape never closes the pane first.
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          props.onNo()
        }
      }}
    >
      <span style={{ ...text, flex: 1, minWidth: 0 }}>{props.children}</span>
      <Button disabled={props.busy} onClick={props.onYes}>
        {props.yes}
      </Button>
      <Button autoFocus onClick={props.onNo}>
        Keep
      </Button>
    </div>
  )
}

export function KeptCard({ data, offline }: { data: Status | undefined; offline: boolean }) {
  const [open, setOpen] = useState(false)
  const held = useQuery(kept, {}, { refreshOn: [updated], enabled: open })
  const refresh = { invalidates: [status, kept] }
  const wipe = useAction(forget, refresh)
  const remove = useAction(removeDevice, refresh)
  // What is being asked about: everything, or one named device by its name.
  const [asking, setAsking] = useState<{ all: true } | { id: string } | null>(null)
  const { when } = useTimes()
  const panel = useId()
  const failed = [wipe, remove].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).isError

  const heldLine = (what: string, h: Held) =>
    h.count === 0 || h.oldest === null || h.newest === null ? (
      <>{what}: none.</>
    ) : (
      <>
        {what}: <Num>{h.count}</Num>, <Num>{when(h.oldest)}</Num> to <Num>{when(h.newest)}</Num>.
      </>
    )
  const recent = held.data?.recent ?? []
  const devices = data?.devices ?? []

  return (
    <Card>
      <div data-testid="presence-kept">
        <Button
          style={{ ...quiet, width: '100%', justifyContent: 'space-between', padding: 0 }}
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => {
            setOpen(!open)
          }}
        >
          {/* Headed as the cards above it are: Devices, Apple, What is kept. */}
          <span style={label}>What is kept</span>
          <span
            aria-hidden
            style={{
              display: 'inline-block',
              fontSize: 14,
              lineHeight: 1,
              color: 'var(--wb-text-muted)',
              transform: open ? 'rotate(90deg)' : undefined,
            }}
          >
            ›
          </span>
        </Button>
        {open ? (
          <div id={panel} style={{ ...stack, marginTop: 10 }}>
            {held.data === undefined ? (
              <p style={muted}>{held.isError ? "That didn't reach the hub." : 'Loading…'}</p>
            ) : (
              <>
                <p style={muted}>{heldLine('Sightings, a day at most', held.data.sightings)}</p>
                <p style={muted}>{heldLine('Arrivals and departures', held.data.changes)}</p>
                {recent.length === 0 ? null : (
                  <ul style={list} data-testid="presence-recent">
                    {recent.map((r) => (
                      <li key={`${r.kind}-${r.at}`} style={muted}>
                        {r.kind === 'arrived' ? 'Arrived' : 'Left'} <Num>{when(r.at)}</Num>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {devices.length === 0 ? null : (
              <ul style={list} aria-label="Named devices">
                {devices.map((d) => (
                  <li key={d.id} style={ruled}>
                    {asking !== null && 'id' in asking && asking.id === d.id ? (
                      <Confirm
                        label={`Remove ${d.id}`}
                        yes="Remove"
                        busy={offline || remove.isPending}
                        onYes={() => {
                          remove.mutate(
                            { id: d.id },
                            {
                              onSettled: () => {
                                setAsking(null)
                              },
                            },
                          )
                        }}
                        onNo={() => {
                          setAsking(null)
                        }}
                      >
                        Remove {d.id}? Its sightings go with it
                        {devices.length === 1 ? ', and Presence looks for a phone again.' : '.'}
                      </Confirm>
                    ) : (
                      <>
                        <span style={{ ...text, flex: 1, minWidth: 0 }}>{d.id}</span>
                        <Button
                          style={quiet}
                          disabled={offline}
                          onClick={() => {
                            setAsking({ id: d.id })
                          }}
                        >
                          Remove
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {asking !== null && 'all' in asking ? (
              <Confirm
                label="Delete everything"
                yes="Delete everything"
                busy={offline || wipe.isPending}
                onYes={() => {
                  wipe.mutate(
                    {},
                    {
                      onSettled: () => {
                        setAsking(null)
                      },
                    },
                  )
                }}
                onNo={() => {
                  setAsking(null)
                }}
              >
                Every sighting, arrival and departure goes. The named devices and the settings stay.
              </Confirm>
            ) : (
              <p style={row}>
                <Button
                  disabled={offline}
                  onClick={() => {
                    setAsking({ all: true })
                  }}
                >
                  Delete everything
                </Button>
              </p>
            )}
            {failed ? <Failure>That didn&apos;t work. Try again.</Failure> : null}
          </div>
        ) : null}
      </div>
    </Card>
  )
}
