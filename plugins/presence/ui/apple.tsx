// The Devices card and the Apple row (O46, ADR-0087 decisions 4 to 6; docs/design/v1-screens.md
// section 10). Devices: one row per Apple device, as Apple answered when the body opened or on
// Refresh and never on a timer, each with its battery, "here" or how long ago it was located,
// Sound, and Map when it is located away. Apple: one row, signed in with Sign out, or Sign in,
// which opens the form in the row's place. The Apple ID, the password and the code live only in
// the form's own state for its two steps, go to core in the call alone (never a query key, a log,
// storage or the URL) and are gone once signed in or cancelled.
import { useAction, useCore, useQuery } from '@silas/sdk/react'
import { Button, Card, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  playSound,
  status,
  type AppleDevice,
  type AppleDevices,
  type SignInFailure,
  type Status,
} from '../contract.ts'
import {
  agoText,
  clipped,
  Failure,
  field,
  hubOnlyLine,
  isPaused,
  list,
  muted,
  quiet,
  row,
  stack,
  text,
  useTimes,
} from './shared.tsx'

/** Why a sign-in step didn't work, in plain words. */
const FAILED: Record<Exclude<SignInFailure, 'no_helper'> | 'unreached', string> = {
  refused: 'Apple refused that Apple ID or password.',
  bad_code: "That code wasn't right. Type it again.",
  expired:
    'That sign-in ended: it took too long, or too many codes were wrong. Start again with the Apple ID and password.',
  no_answer: "Apple didn't answer. Try again.",
  unsupported:
    "Signing in waits on a fix to the library that reads Find My: Apple changed how it's done.",
  unreached: "That didn't reach the hub. Try again.",
}

/** While paused nothing is asked of Apple: the form says so when a step meets the pause. */
const PAUSED_LINE = 'Presence is paused, so nothing is asked of Apple until you switch it back on.'

/** The Apple row's one line in a build with no helper (a dev run). */
export const NO_HELPER = "This build has no Apple helper, so Apple can't be reached from here."

/** How a device is named on screen: outside text, shown as text only. */
const nameOf = (d: AppleDevice): string =>
  d.name.trim() !== '' ? d.name : d.kind.trim() !== '' ? d.kind : 'A device with no name'

/**
 * Apple's map site at a device's spot, opened in the owner's browser on the press: nothing is
 * fetched before it. The name rides in the query, encoded; the numbers are the contract's.
 */
export const mapLink = (d: AppleDevice & { lat: number; lon: number }): string =>
  `https://maps.apple.com/?ll=${String(d.lat)},${String(d.lon)}&q=${encodeURIComponent(nameOf(d))}`

/** One read of the list: Apple's answer or the error, and when it came. */
type Read = { at: number; out: AppleDevices } | { at: number; err: unknown }

/**
 * The device list: read when the body opens, while it may be (signed in, not paused, a helper
 * there), and again on Refresh, never on a timer and never on an event. A read that doesn't work
 * keeps the rows read last, with one line saying so.
 */
export function useDeviceList(data: Status | undefined, formNoHelper: boolean) {
  const may = data?.apple.state === 'signed-in' && !data.paused && !formNoHelper
  const opened = useQuery(appleDevices, { fresh: false }, { enabled: may })
  const again = useAction(appleDevices)
  const reads: Read[] = []
  if (opened.data !== undefined) reads.push({ at: opened.dataUpdatedAt, out: opened.data })
  if (opened.error !== null) reads.push({ at: opened.errorUpdatedAt, err: opened.error })
  if (again.data !== undefined) reads.push({ at: again.submittedAt, out: again.data })
  if (again.error !== null) reads.push({ at: again.submittedAt, err: again.error })
  reads.sort((a, b) => b.at - a.at)
  const latest = reads[0]
  // The rows: the newest answer that has them, its ages as of when Apple gave it.
  const good = reads.find((r) => 'out' in r && r.out.failed === null)
  const listed =
    good === undefined || !('out' in good)
      ? null
      : {
          devices: good.out.devices,
          at: good.out.readAt === null ? good.at : Date.parse(good.out.readAt),
        }
  let failed: 'no_answer' | 'unreached' | null = null
  if (latest !== undefined && 'out' in latest && latest.out.failed === 'no_answer') {
    failed = 'no_answer'
  } else if (latest !== undefined && 'err' in latest && !isPaused(latest.err)) {
    // Paused on the way says nothing here: the status shows the pause.
    failed = 'unreached'
  }
  return {
    listed,
    failed,
    noHelper: latest !== undefined && 'out' in latest && latest.out.failed === 'no_helper',
    reading: opened.isFetching || again.isPending,
    refresh: () => {
      again.mutate({ fresh: true })
    },
  }
}
export type DeviceList = ReturnType<typeof useDeviceList>

/**
 * A device's row, on a hairline: its name, then its battery, where it is and its controls, each
 * in a column of its own so every row lines up, as in the Find My app's list.
 */
const deviceRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 40px 76px 120px',
  // As tall as a row with Sound, so a row without it is no shorter.
  gridTemplateRows: 'minmax(26px, auto)',
  alignItems: 'center',
  columnGap: 10,
  rowGap: 4,
  padding: '7px 0',
  borderTop: '1px solid var(--wb-card-border)',
}
const actions: CSSProperties = { display: 'flex', alignItems: 'center', gap: 2 }

function DeviceRow(props: {
  device: AppleDevice
  at: number
  /** The device a sound is on its way to, if any: every Sound is off until it answers. */
  sounding: string | null
  failed: boolean
  /** Paused or offline: Sound and Map are shown without their action. */
  still: boolean
  onSound: () => void
}) {
  const d = props.device
  const located = d.lat !== null && d.lon !== null ? { ...d, lat: d.lat, lon: d.lon } : null
  return (
    <li style={deviceRow} data-testid="presence-device">
      <span style={{ ...clipped, ...text }} title={nameOf(d)}>
        {nameOf(d)}
      </span>
      <span style={{ ...muted, textAlign: 'right' }}>
        <Num>{d.battery === null ? '-' : `${String(d.battery)}%`}</Num>
      </span>
      <span style={muted}>
        {d.here === true ? (
          'here'
        ) : d.locatedAt === null ? (
          'not located'
        ) : (
          <Num>{agoText(d.locatedAt, props.at)}</Num>
        )}
      </span>
      {/* Sound, then Map: a column of their own, so a row without them keeps the others in line. */}
      <span style={actions}>
        {d.canSound ? (
          <Button
            style={quiet}
            disabled={props.still || props.sounding !== null}
            aria-label={`Play a sound on ${nameOf(d)}`}
            onClick={props.onSound}
          >
            {props.sounding === d.id ? 'Sounding…' : 'Sound'}
          </Button>
        ) : null}
        {located === null || d.here === true ? null : props.still ? (
          <span style={{ ...quiet, ...muted, opacity: 0.35 }} aria-disabled="true">
            Map
          </span>
        ) : (
          <a
            href={mapLink(located)}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={`${nameOf(d)} on a map`}
            style={{ ...quiet, fontSize: 12, textDecoration: 'none' }}
          >
            Map
          </a>
        )}
      </span>
      {props.failed ? (
        <span style={{ gridColumn: '1 / -1' }}>
          <Failure>Apple didn&apos;t answer.</Failure>
        </span>
      ) : null}
    </li>
  )
}

export function DevicesCard(props: {
  data: Status | undefined
  offline: boolean
  /** The list, read by the body (./index.tsx), which the Apple row hears no_helper from too. */
  devices: DeviceList
  noHelper: boolean
}) {
  const { data, offline } = props
  const { listed, failed, reading, refresh } = props.devices
  const core = useCore()
  const signedIn = data?.apple.state === 'signed-in'
  const paused = data?.paused === true
  const [sounding, setSounding] = useState<string | null>(null)
  const [soundFailed, setSoundFailed] = useState<string | null>(null)
  const still = paused || offline

  async function sound(deviceId: string) {
    setSounding(deviceId)
    setSoundFailed(null)
    try {
      const out = await core.call(playSound, { deviceId })
      if (!out.ok) setSoundFailed(deviceId)
    } catch {
      setSoundFailed(deviceId)
    } finally {
      setSounding(null)
    }
  }

  // Signed out (or Apple wants a new sign-in): no rows and no Refresh.
  const open = signedIn && !props.noHelper
  return (
    <Card
      title="Devices"
      aside={
        open ? (
          <Button style={quiet} disabled={still || reading} onClick={refresh}>
            {reading && listed !== null ? 'Refreshing…' : 'Refresh'}
          </Button>
        ) : undefined
      }
    >
      <div data-testid="presence-devices">
        {data === undefined ? (
          <p style={muted}>Loading…</p>
        ) : !open ? (
          <p style={muted}>
            {props.noHelper
              ? "Your devices can't be listed in this build."
              : 'Sign in to Apple below to list your devices.'}
          </p>
        ) : (
          <div style={stack}>
            {failed === null ? null : (
              <Failure testId="presence-devices-failed">
                {failed === 'no_answer'
                  ? "Apple didn't answer. Refresh tries again."
                  : "That didn't reach the hub. Refresh tries again."}
              </Failure>
            )}
            {listed === null ? (
              reading ? (
                <p role="status" style={muted}>
                  Asking Apple for your devices.
                </p>
              ) : null
            ) : listed.devices.length === 0 ? (
              <p style={muted}>Apple lists no devices for this account.</p>
            ) : (
              <ul style={list}>
                {listed.devices.map((d) => (
                  <DeviceRow
                    key={d.id}
                    device={d}
                    at={listed.at}
                    sounding={sounding}
                    failed={soundFailed === d.id}
                    still={still}
                    onSound={() => {
                      void sound(d.id)
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

/**
 * The sign-in's two steps: the Apple ID and password, then the code alone. The password leaves
 * the form's state with the first step's answer, whatever it is, and the Apple ID once Apple
 * asks for the code: the code step sends nothing but the code.
 */
function SignInForm(props: {
  offline: boolean
  onSignedIn: () => void
  onCancel: () => void
  onNoHelper: () => void
  /** Presence was paused on the way: the body reads the status again. */
  onPaused: () => void
}) {
  const core = useCore()
  const [appleId, setAppleId] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  // Where Apple sent the code while the sign-in waits for it; null on the first step.
  const [sentTo, setSentTo] = useState<'device' | 'sms' | null>(null)
  // A reason by name, or core's own line for a step only the hub takes.
  const [failure, setFailure] = useState<keyof typeof FAILED | 'paused' | { hub: string } | null>(
    null,
  )
  const [busy, setBusy] = useState(false)
  const onCode = sentTo !== null
  const ready = onCode ? /^\d{6}$/.test(code) : appleId.trim().length >= 3 && password !== ''

  const forget = () => {
    setAppleId('')
    setPassword('')
    setCode('')
    setSentTo(null)
  }

  async function send() {
    setBusy(true)
    setFailure(null)
    const input = onCode ? { code } : { appleId, password }
    let out
    let paused = false
    let hub: string | null = null
    try {
      out = await core.call(appleSignIn, input)
    } catch (err) {
      out = null
      paused = isPaused(err)
      hub = hubOnlyLine(err)
    }
    setBusy(false)
    if (!onCode) setPassword('')
    if (out === null) {
      // Paused on the way: nothing was asked of Apple, and the sign-in starts over once resumed.
      if (paused) {
        forget()
        props.onPaused()
      }
      setFailure(paused ? 'paused' : hub !== null ? { hub } : 'unreached')
      return
    }
    if (out.status === 'signed_in') {
      forget()
      props.onSignedIn()
      return
    }
    if (out.status === 'code_needed') {
      setAppleId('')
      setSentTo(out.sentTo)
      setCode('')
      return
    }
    if (out.reason === 'no_helper') {
      // No helper in this build: the row says so in one line, and there is no form.
      forget()
      props.onNoHelper()
      return
    }
    // A sign-in that ended starts over at the Apple ID and password. On the code step a wrong
    // code, or no answer, keeps the step open for another code.
    if (out.reason === 'expired') forget()
    else if (onCode) setCode('')
    setFailure(out.reason)
  }

  return (
    <form
      aria-label="Sign in to Apple"
      autoComplete="off"
      aria-busy={busy}
      style={{ ...stack, gap: 6 }}
      // In the capture phase, so the frame's own Escape never closes the pane first.
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.preventDefault()
          e.stopPropagation()
          forget()
          props.onCancel()
        }
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && !busy) void send()
      }}
    >
      {onCode ? (
        <>
          <p style={text}>
            Apple sent a six-digit code {sentTo === 'sms' ? 'by text' : 'to your devices'}.
          </p>
          <input
            key="code"
            aria-label="Code"
            placeholder="Code"
            autoFocus
            autoComplete="off"
            inputMode="numeric"
            maxLength={6}
            disabled={busy}
            style={field}
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, ''))
            }}
          />
        </>
      ) : (
        <>
          <input
            aria-label="Apple ID"
            placeholder="Apple ID"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            inputMode="email"
            maxLength={200}
            disabled={busy}
            style={field}
            value={appleId}
            onChange={(e) => {
              setAppleId(e.target.value)
            }}
          />
          <input
            aria-label="Password"
            placeholder="Password"
            type="password"
            autoComplete="off"
            maxLength={200}
            disabled={busy}
            style={field}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
            }}
          />
        </>
      )}
      {busy ? (
        // Apple can take a couple of minutes on a bad day: the step says so rather than look stuck.
        <p role="status" style={muted}>
          Asking Apple. This can take a couple of minutes.
        </p>
      ) : null}
      {failure === null ? null : (
        <Failure>
          {typeof failure === 'object'
            ? failure.hub
            : failure === 'paused'
              ? PAUSED_LINE
              : FAILED[failure]}
        </Failure>
      )}
      <p style={row}>
        <Button type="submit" variant="primary" disabled={!ready || busy || props.offline}>
          {busy ? 'Asking Apple…' : onCode ? 'Send the code' : 'Sign in'}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            forget()
            props.onCancel()
          }}
        >
          Cancel
        </Button>
      </p>
    </form>
  )
}

export function AppleCard(props: {
  data: Status | undefined
  offline: boolean
  noHelper: boolean
  onNoHelper: () => void
  /** Reads the status again: after a sign-in, or a step that met the pause. */
  reread: () => void
}) {
  const { data, offline } = props
  const { day } = useTimes()
  const signOut = useAction(appleSignOut, { invalidates: [status] })
  const [signingIn, setSigningIn] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const paused = data?.paused === true
  const apple = data?.apple

  let line
  if (apple === undefined) {
    line = <p style={muted}>Loading…</p>
  } else if (props.noHelper) {
    line = (
      <p style={text} data-testid="presence-no-helper">
        {NO_HELPER}
      </p>
    )
  } else if (signingIn && apple.state !== 'signed-in' && !paused) {
    line = (
      <SignInForm
        offline={offline}
        onSignedIn={() => {
          setSigningIn(false)
          props.reread()
        }}
        onCancel={() => {
          setSigningIn(false)
        }}
        onNoHelper={() => {
          setSigningIn(false)
          props.onNoHelper()
        }}
        onPaused={props.reread}
      />
    )
  } else if (apple.state === 'signed-in') {
    line = confirming ? (
      <div
        role="alertdialog"
        aria-label="Sign out of Apple"
        style={{ ...row, flexWrap: 'wrap' }}
        onKeyDownCapture={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setConfirming(false)
          }
        }}
      >
        <span style={{ ...text, flex: 1, minWidth: 0 }}>
          Sign out of Apple? Your devices aren&apos;t listed until you sign in again.
        </span>
        <Button
          disabled={offline || signOut.isPending}
          onClick={() => {
            signOut.mutate(
              {},
              {
                onSettled: () => {
                  setConfirming(false)
                },
              },
            )
          }}
        >
          Sign out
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
    ) : (
      <p style={row}>
        <span style={{ ...text, flex: 1, minWidth: 0 }}>
          {apple.since === null ? (
            'Signed in'
          ) : (
            <>
              Signed in since <Num>{day(apple.since)}</Num>
            </>
          )}
        </span>
        <Button
          style={quiet}
          disabled={offline}
          onClick={() => {
            setConfirming(true)
          }}
        >
          Sign out
        </Button>
      </p>
    )
  } else {
    // Off, or Apple ended the sign-in. Paused, Sign in is shown without its action.
    line = (
      <p style={row}>
        <span style={{ ...text, flex: 1, minWidth: 0 }}>
          {apple.state === 'reauth' && apple.endedAt !== null ? (
            <>
              Apple ended the sign-in on <Num>{day(apple.endedAt)}</Num>.
            </>
          ) : apple.state === 'reauth' ? (
            'Apple ended the sign-in.'
          ) : (
            'Not signed in'
          )}
        </span>
        <Button
          disabled={offline || paused}
          onClick={() => {
            setSigningIn(true)
          }}
        >
          Sign in
        </Button>
      </p>
    )
  }

  return (
    <Card title="Apple">
      <div data-testid="presence-apple">
        <div style={stack}>
          {line}
          {signOut.isError ? (
            <Failure>{hubOnlyLine(signOut.error) ?? "That didn't work. Try again."}</Failure>
          ) : null}
        </div>
      </div>
    </Card>
  )
}
