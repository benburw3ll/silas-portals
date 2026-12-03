// The Apple card (#1374, #1375, ADR-0084): one row per Apple sign-in, the phone's and the items',
// each off, signed in or wanting a new code. Signing in takes the Apple ID and password, then the
// six-digit code Apple sends; both live only in the form's own state for those two steps, go to
// core in the call alone (never a query key, a log, storage or the URL) and are cleared once
// signed in or abandoned. Under the phone, the device that is the phone (asked of Apple only on
// the owner's press) and the minutes between pulls; under the items, their minutes. Nothing here
// polls: it reads presence.findMy on open and on presence.updated.
import { useAction, useCore, useQuery } from '@silas/sdk/react'
import { Button, Card, Chip } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  findMy,
  setSettings,
  status,
  updated,
  type AppleAccount,
  type AppleState,
  type FindMy,
  type FindMyError,
  type SignInFailure,
} from '../contract.ts'

export const line: CSSProperties = { margin: '0 0 8px', color: 'var(--wb-text-secondary)' }
export const muted: CSSProperties = {
  margin: '0 0 8px',
  fontSize: 12,
  color: 'var(--wb-text-muted)',
}
export const alertLine: CSSProperties = { ...line, color: 'var(--wb-tone-warn-to)' }
export const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
export const field: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  background: 'var(--wb-control-bg)',
  color: 'inherit',
  font: 'inherit',
}
/** A quiet control (the shared Button, drawn plain): a row's Rename, Remove and Sign out. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  color: 'var(--wb-text-secondary)',
}
/** One account's or item's block, under a hairline from the one before it. */
export const block: CSSProperties = {
  display: 'grid',
  gap: 6,
  padding: '8px 0',
  borderTop: '1px solid var(--wb-card-border)',
}

const ACCOUNT_NAME: Record<AppleAccount, string> = { phone: 'Phone', items: 'Items' }

/** The state as one word on the row's chip; only a new code waiting on the owner has a tone. */
const STATE_WORD: Record<AppleState, string> = {
  off: 'Off',
  signed_in: 'Signed in',
  reauth_needed: 'New code needed',
}

/** While Presence is paused nothing is asked of Apple: the card says so in one line. */
export const PAUSED_LINE =
  'Presence is paused, so nothing is asked of Apple until you switch it back on.'

/** A 409 `paused` from core: Presence was paused while the call was on its way. */
export const isPaused = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 'paused'

/** Why a sign-in step didn't work, in plain words. */
export const FAILED: Record<SignInFailure | 'unreached', string> = {
  refused: 'Apple refused that Apple ID or password.',
  bad_code: "That code wasn't right. Type it again.",
  expired:
    'That sign-in ended: it took too long, or too many codes were wrong. Start again with the Apple ID and password.',
  no_helper: "The Find My helper isn't in this build.",
  no_answer: "Apple didn't answer. Try again.",
  unsupported:
    "Signing in waits on a fix to the library that reads Find My: Apple changed how it's done.",
  unreached: "That didn't reach the hub. Try again.",
}

/** What failed in the last pull or ask, in plain words. */
const ERROR_WORDS: Record<FindMyError, string> = {
  missing: "the Find My helper isn't there",
  timeout: "Apple didn't answer in time",
  exit: 'the Find My helper stopped',
  'bad-answer': "Apple's answer didn't read",
  'apple-failed': 'Apple answered with an error',
  unsupported: "the library that reads Find My can't do it yet",
}

const PHONE_MINUTES = [5, 10, 15, 20, 30]
const ITEMS_MINUTES = [15, 20, 30, 45, 60]

/**
 * What the Items card's steps open in the Apple card: one account's sign-in, or the phone's
 * picker. The devices are asked of Apple only here, on the owner's press.
 */
export function useAppleSteps() {
  const [signingIn, setSigningIn] = useState<AppleAccount | null>(null)
  const [choosing, setChoosing] = useState(false)
  const devices = useAction(appleDevices)
  return {
    signingIn,
    signIn: (account: AppleAccount) => {
      setSigningIn(account)
    },
    stopSigningIn: () => {
      setSigningIn(null)
    },
    choosing,
    choosePhone: () => {
      setChoosing(true)
      devices.mutate({})
    },
    stopChoosing: () => {
      setChoosing(false)
    },
    devices,
  }
}
export type AppleSteps = ReturnType<typeof useAppleSteps>

/**
 * The sign-in's two steps: the Apple ID and password, then the code alone. The password leaves
 * the form's state with the first step's answer, whatever it is, and the Apple ID once Apple
 * asks for the code: the code step sends nothing but the code.
 */
function SignInForm(props: {
  account: AppleAccount
  offline: boolean
  onSignedIn: () => void
  onCancel: () => void
  /** Presence was paused on the way: the card reads the status again. */
  onPaused: () => void
}) {
  const core = useCore()
  const [appleId, setAppleId] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  // Where Apple sent the code while the sign-in waits for it; null on the first step.
  const [sentTo, setSentTo] = useState<'device' | 'sms' | null>(null)
  const [failure, setFailure] = useState<SignInFailure | 'unreached' | 'paused' | null>(null)
  const [busy, setBusy] = useState(false)
  const onCode = sentTo !== null
  const ready = onCode ? /^\d{6}$/.test(code) : appleId.trim().length >= 3 && password !== ''
  const what = ACCOUNT_NAME[props.account].toLowerCase()

  const forget = () => {
    setAppleId('')
    setPassword('')
    setCode('')
    setSentTo(null)
  }

  async function send() {
    setBusy(true)
    setFailure(null)
    const input = onCode
      ? { account: props.account, code }
      : { account: props.account, appleId, password }
    let out
    let paused = false
    try {
      out = await core.call(appleSignIn, input)
    } catch (err) {
      out = null
      paused = isPaused(err)
    }
    setBusy(false)
    if (!onCode) setPassword('')
    if (out === null) {
      // Paused on the way: nothing was asked of Apple, and the sign-in starts over once resumed.
      if (paused) {
        forget()
        props.onPaused()
      }
      setFailure(paused ? 'paused' : 'unreached')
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
    // A sign-in that ended starts over at the Apple ID and password. On the code step a wrong
    // code, or no answer, keeps the step open for another code.
    if (out.reason === 'expired') forget()
    else if (onCode) setCode('')
    setFailure(out.reason)
  }

  return (
    <form
      aria-label={`Sign in to Apple for the ${what}`}
      autoComplete="off"
      aria-busy={busy}
      style={{ display: 'grid', gap: 6 }}
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && !busy) void send()
      }}
    >
      {onCode ? (
        <>
          <p style={{ ...line, margin: 0 }}>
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
        <p role="status" style={{ ...line, margin: 0 }}>
          Asking Apple. This can take a couple of minutes.
        </p>
      ) : null}
      {failure === null ? null : failure === 'paused' ? (
        <p style={{ ...line, margin: 0 }}>{PAUSED_LINE}</p>
      ) : (
        <p role="alert" style={{ ...alertLine, margin: 0 }}>
          {FAILED[failure]}
        </p>
      )}
      <p style={{ ...row, margin: 0 }}>
        <Button type="submit" disabled={!ready || busy || props.offline}>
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

/** A minutes picker: the contract's choices, and the saved value when it is another. */
function Minutes(props: {
  label: string
  value: number
  choices: readonly number[]
  disabled: boolean
  onSave: (minutes: number) => void
}) {
  const options = [...new Set([...props.choices, props.value])].sort((a, b) => a - b)
  return (
    <label style={{ ...row, margin: 0 }}>
      <span style={{ flex: 1 }}>{props.label}</span>
      <select
        aria-label={props.label}
        style={{ ...field, flex: '0 0 auto' }}
        disabled={props.disabled}
        value={String(props.value)}
        onChange={(e) => {
          props.onSave(Number(e.target.value))
        }}
      >
        {options.map((m) => (
          <option key={m} value={String(m)}>
            {String(m)} min
          </option>
        ))}
      </select>
    </label>
  )
}

/** Which device is the phone: asked of Apple on the owner's press, saved with setSettings. */
function PhonePick(props: {
  deviceId: string | null
  steps: AppleSteps
  offline: boolean
  /** While paused the devices aren't asked for: the pick is shown, not offered. */
  paused: boolean
  onSave: (deviceId: string) => void
}) {
  const { steps } = props
  const listed = steps.devices.data?.devices
  const picked = listed?.find((d) => d.id === props.deviceId)
  if (!steps.choosing || props.paused) {
    return (
      <p style={{ ...row, margin: 0 }}>
        {/* A device's name is outside text (ADR-0059): shown as text, never followed. */}
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {props.deviceId === null
            ? 'No phone chosen yet.'
            : picked === undefined
              ? 'A phone is chosen.'
              : `The phone: ${picked.name === '' ? 'a device with no name' : picked.name}`}
        </span>
        {props.paused ? null : (
          <Button disabled={props.offline} onClick={steps.choosePhone}>
            {props.deviceId === null ? 'Choose the phone' : 'Change'}
          </Button>
        )}
      </p>
    )
  }
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {steps.devices.isPending ? (
        <p role="status" style={{ ...line, margin: 0 }}>
          Asking Apple for the account&apos;s devices. This can take a couple of minutes.
        </p>
      ) : steps.devices.isError && isPaused(steps.devices.error) ? (
        <p style={{ ...line, margin: 0 }}>{PAUSED_LINE}</p>
      ) : steps.devices.isError ? (
        <p role="alert" style={{ ...alertLine, margin: 0 }}>
          Apple didn&apos;t list the devices: {steps.devices.error.message}
        </p>
      ) : listed === undefined || listed.length === 0 ? (
        <p style={{ ...line, margin: 0 }}>Apple lists no devices for this account.</p>
      ) : (
        <select
          aria-label="The phone"
          autoFocus
          style={field}
          disabled={props.offline}
          value={picked === undefined ? '' : picked.id}
          onChange={(e) => {
            if (e.target.value !== '') props.onSave(e.target.value)
          }}
        >
          <option value="" disabled>
            Pick the phone
          </option>
          {listed.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name === '' ? 'A device with no name' : d.name}
            </option>
          ))}
        </select>
      )}
      <p style={{ ...row, margin: 0 }}>
        {steps.devices.isError && !isPaused(steps.devices.error) ? (
          <Button disabled={props.offline} onClick={steps.choosePhone}>
            Try again
          </Button>
        ) : null}
        <Button disabled={steps.devices.isPending} onClick={steps.stopChoosing}>
          Close
        </Button>
      </p>
    </div>
  )
}

function AccountRow(props: {
  account: AppleAccount
  data: FindMy
  steps: AppleSteps
  offline: boolean
  paused: boolean
  onChanged: () => void
}) {
  const { account, data, steps, offline, paused } = props
  const view = data[account]
  const what = ACCOUNT_NAME[account].toLowerCase()
  const save = useAction(setSettings, { invalidates: [findMy, status] })
  const signOut = useAction(appleSignOut, { invalidates: [findMy, status] })
  const [confirming, setConfirming] = useState(false)
  const failed = [save, signOut].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).error
  const signingIn = steps.signingIn === account && view.canSignIn && !paused
  // For the phone, a second account in Family Sharing first; for the items, never the main one.
  const advice =
    account === 'phone'
      ? "Try a second Apple Account in your Family Sharing first: Find Devices lists the family's devices too."
      : 'Use a second Apple Account for the items, never your main one.'

  let body
  if (signingIn) {
    body = (
      <SignInForm
        account={account}
        offline={offline}
        onSignedIn={() => {
          steps.stopSigningIn()
          props.onChanged()
        }}
        onCancel={steps.stopSigningIn}
        onPaused={props.onChanged}
      />
    )
  } else if (view.state === 'signed_in') {
    body = confirming ? (
      <div role="alertdialog" aria-label={`Sign out for the ${what}`} style={{ ...row }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          Sign out for the {what}? Nothing is asked of Apple for it until you sign in again.
        </span>
        <Button
          disabled={offline || signOut.isPending}
          onClick={() => {
            signOut.mutate(
              { account },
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
      <>
        {account === 'phone' ? (
          <PhonePick
            deviceId={data.phone.deviceId}
            steps={steps}
            offline={offline}
            paused={paused}
            onSave={(phoneDeviceId) => {
              save.mutate({ phoneDeviceId }, { onSuccess: steps.stopChoosing })
            }}
          />
        ) : null}
        <Minutes
          label={account === 'phone' ? 'Look for the phone every' : 'Ask for the items every'}
          value={view.minutes}
          choices={account === 'phone' ? PHONE_MINUTES : ITEMS_MINUTES}
          disabled={offline || save.isPending}
          onSave={(minutes) => {
            save.mutate(
              account === 'phone' ? { findMyMinutes: minutes } : { itemsMinutes: minutes },
            )
          }}
        />
        <p style={{ ...row, margin: 0, justifyContent: 'flex-end' }}>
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
      </>
    )
  } else if (paused) {
    // Paused wins over a sign-in that waits on a fix: nothing is asked of Apple either way.
    body = (
      <p style={{ ...line, margin: 0 }}>
        {view.state === 'reauth_needed' ? 'Apple wants a new code.' : 'Not signed in.'}
      </p>
    )
  } else if (!view.canSignIn) {
    body = (
      <p style={{ ...line, margin: 0 }}>
        {view.state === 'reauth_needed' ? 'Apple wants a new code. ' : null}
        Signing in for the {what} waits on a fix to the library that reads Find My, after Apple
        changed its sign-in.
        {account === 'items' && data.phone.canSignIn ? ' The phone works.' : null}
      </p>
    )
  } else {
    body = (
      <p style={{ ...row, margin: 0 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          {view.state === 'reauth_needed' ? 'Apple wants a new code.' : 'Not signed in.'}
        </span>
        <Button
          disabled={offline}
          onClick={() => {
            steps.signIn(account)
          }}
        >
          {view.state === 'reauth_needed' ? 'Sign in again' : 'Sign in'}
        </Button>
      </p>
    )
  }

  return (
    <div
      role="group"
      aria-label={ACCOUNT_NAME[account]}
      data-testid={`presence-apple-${account}`}
      style={block}
    >
      <div style={row}>
        <span style={{ flex: 1, color: 'var(--wb-text)' }}>{ACCOUNT_NAME[account]}</span>
        <Chip {...(view.state === 'reauth_needed' ? { tone: 'warn' as const } : {})}>
          {STATE_WORD[view.state]}
        </Chip>
      </div>
      {body}
      {view.state === 'signed_in' && view.error !== null ? (
        <p style={{ ...muted, margin: 0 }}>
          {account === 'phone'
            ? "The last look for the phone didn't work"
            : "The last ask for the items didn't work"}
          : {ERROR_WORDS[view.error]}.
        </p>
      ) : null}
      {account === 'items' || view.state !== 'signed_in' ? (
        <p style={{ ...muted, margin: 0 }}>{advice}</p>
      ) : null}
      {failed === null ? null : (
        <p role="alert" style={{ ...alertLine, margin: 0 }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
    </div>
  )
}

export function AppleCard({ offline, steps }: { offline: boolean; steps: AppleSteps }) {
  const read = useQuery(findMy, {}, { refreshOn: [updated] })
  const now = useQuery(status, {}, { refreshOn: [updated] })
  const data = read.data
  // Paused wins: no sign-in, no device list and no helper line until the owner resumes it.
  const paused = now.data?.paused === true
  const onChanged = () => {
    void read.refetch()
    void now.refetch()
  }
  return (
    <Card title="Apple">
      {data === undefined || now.data === undefined ? (
        <p style={line}>Loading…</p>
      ) : !data.helper && !paused ? (
        <p style={line} data-testid="presence-no-helper">
          The Find My helper isn&apos;t in this build, so the phone and the items can&apos;t be read
          here.
        </p>
      ) : (
        // A plain wrapper: a card's own child carries no inline style (the focus view reads those).
        <div>
          {paused ? (
            <p style={line} data-testid="presence-apple-paused">
              {PAUSED_LINE}
            </p>
          ) : (
            <p style={muted}>
              Find My for the phone and the items: Presence only reads where Apple last saw them.
            </p>
          )}
          <AccountRow
            account="phone"
            data={data}
            steps={steps}
            offline={offline}
            paused={paused}
            onChanged={onChanged}
          />
          <AccountRow
            account="items"
            data={data}
            steps={steps}
            offline={offline}
            paused={paused}
            onChanged={onChanged}
          />
        </div>
      )}
    </Card>
  )
}
