// The Echo widget (ADR-0034, #493). Before pairing: a "Pair" button, then the QR (drawn as SVG
// from the modules the server's matter.js encoder made) and the manual code with one line of
// steps, while the owner's 15-minute window is open. Once paired: the switches with their toggles
// and the sayings first (#853), then the paired controllers and "Forget pairing" behind a
// confirmation. Always: the network adapter the bridge is pinned to, or every adapter (ADR-0034
// decision 9), and the sayings (#494) with add, remove (it asks once more, #852) and "Say it
// now", which shows "Wait N s" while the 30 seconds run.
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  Toggle,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import {
  addSaying,
  addSwitch,
  forgetPairing,
  Label,
  MAX_SAYINGS,
  MAX_SWITCHES,
  pair,
  removeSaying,
  removeSwitch,
  said,
  SAY_EVERY_MS,
  say,
  sayings,
  setAdapter,
  setSwitch,
  status,
  switches,
  updated,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'

const line: CSSProperties = { margin: '0 0 8px', color: 'var(--wb-text-secondary)' }
const field: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 12,
  background: 'var(--wb-control-bg)',
  color: 'inherit',
  font: 'inherit',
}
/** A select: its size and shape only; its colours come from the one select rule (the menu tokens). */
const choose: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 12,
  font: 'inherit',
}
const muted: CSSProperties = { color: 'var(--wb-text-muted)' }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
const name: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** The makers of the controllers an owner is likely to pair, by Matter vendor id. */
const VENDORS: Readonly<Record<number, string>> = {
  4631: 'Amazon',
  4937: 'Apple',
  24582: 'Google',
}

/** A quiet control (the shared Button, drawn plain): a row's Remove. */
const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  color: 'var(--wb-text-secondary)',
}

/**
 * A row whose Remove was clicked (#852): it asks once more in the row's place, as Forget pairing
 * does, because the routines built on a switch or saying in the Echo's app break with it.
 */
function ConfirmRemove(props: {
  label: string
  disabled: boolean
  onYes: () => void
  onKeep: () => void
}) {
  return (
    <li role="group" aria-label={`Remove ${props.label}?`} style={{ ...row, marginBottom: 6 }}>
      {/* The question wraps: what is being removed is never cut. */}
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>Remove {props.label}?</span>
      <Button disabled={props.disabled} onClick={props.onYes}>
        Yes, remove
      </Button>
      <Button autoFocus onClick={props.onKeep}>
        Keep
      </Button>
    </li>
  )
}

/** The QR code: dark modules on a light ground, with a quiet zone, from 21 rows of "0"/"1". */
export function QrCode({ modules, size = 168 }: { modules: readonly string[]; size?: number }) {
  const n = modules.length
  const quiet = 4
  return (
    <svg
      role="img"
      aria-label="Pairing QR code"
      width={size}
      height={size}
      viewBox={`0 0 ${String(n + 2 * quiet)} ${String(n + 2 * quiet)}`}
      shapeRendering="crispEdges"
      style={{ display: 'block', borderRadius: 4 }}
    >
      <rect width="100%" height="100%" fill="var(--wb-text)" />
      {modules.flatMap((r, y) =>
        r
          .split('')
          .map((bit, x) =>
            bit === '1' ? (
              <rect
                key={`${String(x)}-${String(y)}`}
                x={x + quiet}
                y={y + quiet}
                width={1}
                height={1}
                fill="var(--wb-control-primary-text)"
              />
            ) : null,
          ),
      )}
    </svg>
  )
}

/** "Say it now", or "Wait N s" counting down to `until` (this screen's clock), at most 30. */
function SayButton({
  label,
  until,
  disabled,
  onSay,
}: {
  label: string
  until: number
  disabled: boolean
  onSay: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  const wait = Math.max(0, Math.min(SAY_EVERY_MS / 1_000, Math.ceil((until - now) / 1_000)))
  const counting = wait > 0
  useEffect(() => {
    if (!counting) return
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1_000)
    return () => {
      clearInterval(timer)
    }
  }, [counting])
  const text = counting ? `Wait ${String(wait)} s` : 'Say it now'
  return (
    <Button aria-label={`${text}: ${label}`} disabled={disabled || counting} onClick={onSay}>
      {text}
    </Button>
  )
}

const STATE_TEXT: Record<Status['state'], string> = {
  stopped: 'Not running',
  'needs-setup': 'Not paired',
  ready: 'Paired',
  failing: 'Not responding',
}

function compactOf(data: Status | undefined, onCount: number, offline: boolean): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) return { value: '--', state: 'Loading', tone: 'neutral' }
  if (data.state === 'failing') {
    return { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
  }
  if (data.state === 'needs-setup') {
    return {
      value: '--',
      state: COMPACT_STATE_TEXT.needsSetup,
      tone: COMPACT_STATE_TONE.needsSetup,
    }
  }
  if (data.state === 'stopped') return { value: '--', state: 'Not running', tone: 'neutral' }
  return {
    value: `${String(onCount)}/${String(data.switches)}`,
    state: 'Switches on',
    tone: 'good',
  }
}

export default function EchoWidget() {
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const timeZone = useOwner()?.timeZone
  const bridge = useQuery(status, {}, { refreshOn: [updated] })
  const list = useQuery(switches, {}, { refreshOn: [updated] })
  const refresh = { invalidates: [status, switches] }
  const pairNow = useAction(pair, refresh)
  const forget = useAction(forgetPairing, refresh)
  const add = useAction(addSwitch, refresh)
  const remove = useAction(removeSwitch, refresh)
  const set = useAction(setSwitch, refresh)
  const pin = useAction(setAdapter, refresh)
  const lines = useQuery(sayings, {}, { refreshOn: [updated, said] })
  const sayingsRefresh = { invalidates: [sayings] }
  const addLine = useAction(addSaying, sayingsRefresh)
  const removeLine = useAction(removeSaying, sayingsRefresh)
  const sayNow = useAction(say, sayingsRefresh)
  const [label, setLabel] = useState('')
  const [lineLabel, setLineLabel] = useState('')
  const [confirming, setConfirming] = useState(false)
  // The switch or saying whose Remove is asking once more (#852); one at a time.
  const [removing, setRemoving] = useState<string | null>(null)
  // When each saying can be said again, by this screen's clock: from a say's answer.
  const [readyAt, setReadyAt] = useState<Record<string, number>>({})
  // The latest change's failure only, in one line (core answers with words for the owner): a
  // line from an earlier one goes once a later change, of any kind, has been made (#922).
  const failed = [pairNow, forget, add, remove, set, pin, addLine, removeLine, sayNow].reduce(
    (a, b) => (b.submittedAt > a.submittedAt ? b : a),
  ).error
  const lineChoices = lines.data?.choices ?? []
  const waits = lines.data?.wait ?? {}
  /** The later of a say's answer and the list's wait, counted from when the list came. */
  const untilOf = (id: string) => {
    const listed = waits[id] ?? 0
    return Math.max(readyAt[id] ?? 0, listed > 0 ? lines.dataUpdatedAt + listed * 1_000 : 0)
  }
  const lineOk = Label.safeParse(lineLabel).success

  const data = bridge.data
  // Switched off for this home: core's one sentence, once, where each card would say it again.
  const portalOff = data === undefined && bridge.error?.code === 'portal_off'
  const choices = list.data?.choices ?? []
  const on = list.data?.on ?? {}
  const onCount = choices.filter((c) => on[c.id] === true).length
  // The pinned adapter while the bridge can't use it: "Try again" picks it again once it's back.
  const missingPin = data?.network.missing === true ? data.network.pinned : null
  const labelOk = Label.safeParse(label).success
  const closes =
    data?.pairing === undefined
      ? ''
      : new Date(data.pairing.closesAt).toLocaleTimeString(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          timeZone,
        })

  const bridgeCard = (
    <Card title="Bridge">
      {data === undefined ? (
        // A failed read says core's words; only a read on its way says "Loading…".
        bridge.error !== null ? (
          <p role="alert" style={line}>
            {bridge.error.message}
          </p>
        ) : (
          <p style={line}>Loading…</p>
        )
      ) : data.state === 'needs-setup' && data.pairing !== undefined ? (
        <div data-testid="echo-pairing">
          <QrCode modules={data.pairing.modules} />
          <p style={{ ...line, marginTop: 8 }}>
            In the Echo&apos;s app: Devices, +, Add Device, Matter, then scan this code or type{' '}
            <strong style={{ fontFamily: 'var(--wb-font-number)' }}>{data.pairing.code}</strong>.
            Open until {closes}.
          </p>
        </div>
      ) : data.state === 'needs-setup' ? (
        <>
          <p style={line}>Not paired yet. Pair, then scan the code in the Echo&apos;s app.</p>
          <Button
            variant="primary"
            disabled={pairNow.isPending || offline}
            onClick={() => {
              pairNow.mutate({})
            }}
          >
            Pair
          </Button>
        </>
      ) : data.state === 'ready' ? (
        <>
          <p style={line}>
            Paired with{' '}
            {data.controllers === 1 ? '1 controller' : `${String(data.controllers)} controllers`}.
          </p>
          <ul data-testid="echo-controllers" style={{ margin: '0 0 8px', paddingLeft: 18 }}>
            {data.paired.map((c, i) => (
              <li key={`${String(i)}-${c.label}`} style={row}>
                <span style={name}>{c.label === '' ? 'A controller' : c.label}</span>
                {/* Its maker by name when the id is a known one; never the bare number (#853). */}
                {VENDORS[c.vendorId] !== undefined && (
                  <span style={muted}>{VENDORS[c.vendorId]}</span>
                )}
              </li>
            ))}
          </ul>
          {confirming ? (
            <div role="alertdialog" aria-label="Forget pairing" aria-describedby="echo-forget-why">
              <p id="echo-forget-why" style={line}>
                The Echo will have to pair again. Forget pairing?
              </p>
              <div style={row}>
                <Button
                  disabled={forget.isPending || offline}
                  onClick={() => {
                    forget.mutate(
                      {},
                      {
                        onSettled: () => {
                          setConfirming(false)
                        },
                      },
                    )
                  }}
                >
                  Forget pairing
                </Button>
                <Button
                  autoFocus
                  onClick={() => {
                    setConfirming(false)
                  }}
                >
                  Keep
                </Button>
              </div>
            </div>
          ) : (
            <Button
              onClick={() => {
                setConfirming(true)
              }}
            >
              Forget pairing
            </Button>
          )}
        </>
      ) : data.state === 'failing' ? (
        <p style={line}>{data.cause ?? "The bridge isn't working."}</p>
      ) : data.network.missing ? (
        <p style={line}>
          The bridge is off: the network adapter it&apos;s pinned to isn&apos;t here, or wasn&apos;t
          when it started. Pick another under Network, or try again once it&apos;s back.
        </p>
      ) : (
        <p style={line}>
          The bridge isn&apos;t running. It starts when the Echo portal is switched on for this
          home.
        </p>
      )}
    </Card>
  )
  const networkCard =
    data === undefined ? null : (
      <Card title="Network">
        <select
          aria-label="Network adapter"
          style={{ ...choose, width: '100%' }}
          value={data.network.pinned ?? ''}
          disabled={pin.isPending || offline}
          onChange={(e) => {
            const picked = e.currentTarget.value
            pin.mutate({ adapter: picked === '' ? null : picked })
          }}
        >
          <option value="">Every adapter</option>
          {missingPin === null ? null : (
            <option value={missingPin}>{`${missingPin} (missing)`}</option>
          )}
          {data.network.adapters
            .filter((a) => a !== missingPin)
            .map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
        </select>
        <p style={{ ...line, marginTop: 8 }}>
          The adapter the Echo finds the bridge on. Changing it restarts the bridge.
        </p>
        {missingPin === null ? null : (
          <Button
            disabled={pin.isPending || offline}
            onClick={() => {
              pin.mutate({ adapter: missingPin })
            }}
          >
            Try again
          </Button>
        )}
      </Card>
    )
  const failedLine =
    failed == null ? null : (
      <p role="alert" style={{ ...line, color: 'var(--wb-tone-warn-to)' }}>
        That didn&apos;t work: {failed.message}
      </p>
    )
  const switchesCard = (
    <Card title="Switches">
      {/* "No switches yet" only once the list is read; a failed read says so instead. */}
      {list.data === undefined ? (
        list.error !== null ? (
          <p role="alert" style={line}>
            {list.error.message}
          </p>
        ) : null
      ) : choices.length === 0 ? (
        <p style={line}>No switches yet.</p>
      ) : null}
      <ul data-testid="echo-switches" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {choices.map((c) =>
          removing === c.id ? (
            <ConfirmRemove
              key={c.id}
              label={c.label}
              disabled={offline || remove.isPending}
              onYes={() => {
                remove.mutate(
                  { switchId: c.id },
                  {
                    onSettled: () => {
                      setRemoving(null)
                    },
                  },
                )
              }}
              onKeep={() => {
                setRemoving(null)
              }}
            />
          ) : (
            <li key={c.id} style={{ ...row, marginBottom: 6 }}>
              <span style={name} title={c.label}>
                {c.label}
              </span>
              <Toggle
                checked={on[c.id] === true}
                label={c.label}
                disabled={offline}
                onChange={(next) => {
                  set.mutate({ switchId: c.id, on: next })
                }}
              />
              <Button
                style={quiet}
                aria-label={`Remove ${c.label}`}
                disabled={offline}
                onClick={() => {
                  setRemoving(c.id)
                }}
              >
                Remove
              </Button>
            </li>
          ),
        )}
      </ul>
      {choices.length < MAX_SWITCHES ? (
        <form
          style={{ ...row, marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault()
            if (!labelOk) return
            add.mutate(
              { label: label.trim() },
              {
                onSuccess: () => {
                  setLabel('')
                },
              },
            )
          }}
        >
          <input
            aria-label="New switch name"
            placeholder="A short name to say"
            value={label}
            maxLength={40}
            onChange={(e) => {
              setLabel(e.currentTarget.value)
            }}
            style={field}
          />
          <Button
            type="submit"
            disabled={!labelOk || add.isPending || offline || list.data === undefined}
          >
            Add
          </Button>
        </form>
      ) : (
        <p style={{ ...line, marginTop: 8 }}>{`${String(MAX_SWITCHES)} switches is the most.`}</p>
      )}
    </Card>
  )
  const sayingsCard = (
    <Card title="Sayings">
      {/* How a saying works is said while there is none yet, not above the list for ever (#853). */}
      {lines.data === undefined ? (
        lines.error !== null ? (
          <p role="alert" style={line}>
            {lines.error.message}
          </p>
        ) : null
      ) : lineChoices.length === 0 ? (
        <p style={line}>
          No sayings yet. Each saying is a sensor in the Echo&apos;s app: a routine there speaks
          your words when it opens or closes. The words stay in the routine.
        </p>
      ) : null}
      <ul data-testid="echo-sayings" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {lineChoices.map((c) => {
          const until = untilOf(c.id)
          if (removing === c.id) {
            return (
              <ConfirmRemove
                key={c.id}
                label={c.label}
                disabled={offline || removeLine.isPending}
                onYes={() => {
                  removeLine.mutate(
                    { sayingId: c.id },
                    {
                      onSettled: () => {
                        setRemoving(null)
                      },
                    },
                  )
                }}
                onKeep={() => {
                  setRemoving(null)
                }}
              />
            )
          }
          return (
            <li key={c.id} style={{ ...row, marginBottom: 6 }}>
              <span style={name} title={c.label}>
                {c.label}
              </span>
              <SayButton
                // A new time starts a fresh count.
                key={`${c.id}-${String(until)}`}
                label={c.label}
                until={until}
                disabled={sayNow.isPending || offline}
                onSay={() => {
                  sayNow.mutate(
                    { sayingId: c.id },
                    {
                      onSuccess: (out) => {
                        const secs = out.said ? SAY_EVERY_MS / 1_000 : (out.retryInSeconds ?? 0)
                        setReadyAt((r) => ({ ...r, [c.id]: Date.now() + secs * 1_000 }))
                      },
                    },
                  )
                }}
              />
              <Button
                style={quiet}
                aria-label={`Remove ${c.label}`}
                disabled={offline}
                onClick={() => {
                  setRemoving(c.id)
                }}
              >
                Remove
              </Button>
            </li>
          )
        })}
      </ul>
      {lineChoices.length < MAX_SAYINGS ? (
        <form
          style={{ ...row, marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault()
            if (!lineOk) return
            addLine.mutate(
              { label: lineLabel.trim() },
              {
                onSuccess: () => {
                  setLineLabel('')
                },
              },
            )
          }}
        >
          <input
            aria-label="New saying name"
            placeholder="A short name, not the words"
            value={lineLabel}
            maxLength={40}
            onChange={(e) => {
              setLineLabel(e.currentTarget.value)
            }}
            style={field}
          />
          <Button
            type="submit"
            aria-label="Add saying"
            disabled={!lineOk || addLine.isPending || offline || lines.data === undefined}
          >
            Add
          </Button>
        </form>
      ) : (
        <p style={{ ...line, marginTop: 8 }}>{`${String(MAX_SAYINGS)} sayings is the most.`}</p>
      )}
    </Card>
  )

  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      subtitle={portalOff ? 'Off' : data === undefined ? undefined : STATE_TEXT[data.state]}
      compact={compactOf(data, onCount, offline)}
      width={320}
      page={page ? 'wide' : undefined}
      actions={
        // Off, no data is what's expected: no "No data yet" beside "Off".
        portalOff ? undefined : (
          <StaleBadge
            updatedAt={bridge.dataUpdatedAt > 0 ? new Date(bridge.dataUpdatedAt) : null}
            staleAfterMs={Number.POSITIVE_INFINITY}
            offline={offline}
          />
        )
      }
    >
      {/* Paired, the part used every day leads and the setup cards follow (#853). */}
      {portalOff ? (
        <p role="alert" style={line}>
          {bridge.error?.message}
        </p>
      ) : data?.state === 'ready' ? (
        <>
          {failedLine}
          {switchesCard}
          {sayingsCard}
          {bridgeCard}
          {networkCard}
        </>
      ) : (
        <>
          {bridgeCard}
          {networkCard}
          {failedLine}
          {switchesCard}
          {sayingsCard}
        </>
      )}
    </WidgetFrame>
  )
}
