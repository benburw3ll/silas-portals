// Set-up, the whole body while the portal has nothing yet (ADR-0053); once anything is in, the
// Connection tab (connection.tsx, #1041) takes its place, with no steps. Four steps, one at a
// time, the current one's button the only primary: choose your store;
// connect your browser (Connect saves the store, links this home, copies the extension's folder,
// opens core's guide page in the browser and asks the extension to show its own page for the
// store as soon as it is loaded; the four clicks that load it are the owner's, and are listed
// here as in the guide); allow your store on the extension's own page; then the first read, which
// starts by itself once. Under them, the orders switch's note while it is off (OrdersSwitchNote:
// here during Set-up, above the tabs after it), and the export for the orders from before.
// Orders are read from Amazon's own list once the owner turns on drawn
// reading for the store in the Silas extension (ADR-0052); without it they come from the export.
// While the owner paused the extension, PausedNote says so above everything and no read starts
// by itself (#1031).
import {
  CONNECT_LAST,
  CONNECT_STEPS,
  CONNECT_WHY,
  EXTENSIONS_ADDRESS,
  type BrowserLinkView,
  type LinkBrowser,
} from '@silas/sdk'
import { useAction, useBrowserLink, useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import { arriving, overview, refresh } from '../contract.ts'
import { STORE_HOSTS, STORE_NAMES, storeOfLanguage } from '../stores.ts'
import { openOnAmazon } from './basket.tsx'
import { ImportButton } from './import.tsx'
import { input, muted, type Overview } from './shared.tsx'

const fold: CSSProperties = {
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  padding: '8px 10px',
}
const steps: CSSProperties = {
  listStyle: 'none',
  margin: '8px 0 0',
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}
const body: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  margin: '6px 0 0 22px',
  minWidth: 0,
}
const line: CSSProperties = { margin: 0 }
const buttons: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }
const code: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 11,
  wordBreak: 'break-all',
  padding: '2px 6px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  background: 'var(--wb-control-bg)',
}
const linkish: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: 'var(--wb-text-secondary)',
  textDecoration: 'underline',
  cursor: 'pointer',
  font: 'inherit',
  fontSize: 11,
}

/** The switch in the Silas extension's page that lets the orders list be read (ADR-0052). */
export const DRAWN_SWITCH = 'Read pages after the browser draws them'

/** Set-up's steps, in order, with the words the status line says. */
export const SETUP_STEPS = [
  ['store', 'choose your store'],
  ['connect', 'connect your browser'],
  ['allow', 'allow your store'],
  ['read', 'the first read'],
] as const
export type SetupStep = (typeof SETUP_STEPS)[number][0]

/** How often the overview is read again while the body waits on the browser (waitsOnBrowser). */
export const WAIT_POLL_MS = 2_000

/** Whether the portal is still needs-setup: nothing imported and nothing read. */
export const needsSetup = (data: Overview): boolean =>
  data.lines === 0 && data.source.readAt === null

/** The step Set-up is at. */
export function setupStep(data: Overview): SetupStep {
  const s = data.source
  if (data.store === null) return 'store'
  if (!s.linked || s.away) return 'connect'
  if (!s.allowed) return 'allow'
  return 'read'
}

/** "Step 2 of 4: connect your browser": the body's status line while Set-up is open. */
export function stepLine(data: Overview): string {
  const step = setupStep(data)
  const at = SETUP_STEPS.findIndex(([s]) => s === step)
  return `Step ${String(at + 1)} of ${String(SETUP_STEPS.length)}: ${SETUP_STEPS[at]?.[1] ?? ''}`
}

/** Whether Set-up waits on the browser now (the extension loaded, the store allowed). */
export const setupWaits = (data: Overview): boolean => {
  if (!needsSetup(data)) return false
  const step = setupStep(data)
  return step === 'connect' || step === 'allow'
}

/** Whether the owner paused the Silas extension: nothing is read until they resume it (#1031). */
export const readingPaused = (data: Overview): boolean => data.source.linked && data.source.paused

/** Whether the Silas extension in the browser is too old to read a drawn page: Reload it. */
export const extensionTooOld = (data: Overview, view: BrowserLinkView | undefined): boolean =>
  data.source.extensionOld ||
  (typeof view?.live?.protocol === 'number' && view.live.connected && view.live.protocol < 3)

/**
 * Whether the body waits on something only the browser says, so it reads the overview again
 * every 2 s: Set-up's steps there, or the owner's Resume while paused. The extension announces
 * no event.
 */
export const waitsOnBrowser = (data: Overview): boolean => setupWaits(data) || readingPaused(data)

/**
 * Whether the body reads the orders by itself, once (#1031): past Set-up, the store allowed,
 * drawn reading on for it (by any path, the extension's own page too), reading not paused, the
 * browser open, nothing Amazon wants first, and the orders list never read.
 */
export function ordersReadDue(data: Overview): boolean {
  const s = data.source
  return (
    !needsSetup(data) &&
    s.linked &&
    !s.away &&
    s.allowed &&
    s.drawn &&
    !s.paused &&
    s.ordersAt === null &&
    s.attention === null
  )
}

/** The store's name without "www.", when it is one of Amazon's. */
export const storeName = (host: string | null): string | null => {
  const name = host?.replace(/^www\./, '') ?? null
  return name !== null && (STORE_NAMES as readonly string[]).includes(name) ? name : null
}

/** Writes `text` to the clipboard, in the press; where there is none, the Copy button stays. */
function copyText(text: string): void {
  try {
    navigator.clipboard.writeText(text).catch(() => undefined)
  } catch {
    // No clipboard in this window.
  }
}

export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

/**
 * The owner's presses on the store and the link, with one press's busy and problem: Set-up's and
 * Connection's (#1041). Connect saves the store, links this home once, copies the extension's
 * folder in the press, opens core's guide page and asks the extension to show its own page for
 * the store as soon as it is loaded.
 */
export function useConnect(reload?: () => void, poll = false) {
  const client = useCore()
  const link = useBrowserLink({ poll })
  const view = link.view.data
  const [guideIn, setGuideIn] = useState<LinkBrowser | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const saveStore = (store: string) =>
    client.request('PATCH', '/v1/masters/amazon', z.unknown(), { body: { wants: { store } } })

  /** Runs one press: its error shows as the problem. */
  const press = async (run: () => Promise<void>) => {
    setProblem(null)
    setBusy(true)
    try {
      await run()
    } catch (err) {
      setProblem(errorText(err))
    } finally {
      setBusy(false)
      reload?.()
    }
  }

  /** Connect: the store, the link, the folder copied, the guide, and the store's page asked for. */
  const connect = (store: string, browser?: LinkBrowser) => {
    if (!(STORE_NAMES as readonly string[]).includes(store)) return
    // In the press itself, so the browser lets the clipboard be written.
    if (view !== undefined) copyText(view.extensionFolder)
    void press(async () => {
      await saveStore(store)
      if (view?.linked !== true) {
        const next = await link.link()
        if (view === undefined) copyText(next.extensionFolder)
      }
      const guide = await link.openGuide(browser)
      setGuideIn(guide.opened)
      if (guide.opened === null) {
        setProblem('The guide did not open: open Chrome or Edge, then press Open the guide again.')
      }
      const storeHost = `www.${store}`
      if (STORE_HOSTS.includes(storeHost)) await link.openExtension(storeHost)
    })
  }

  return { link, view, guideIn, problem, busy, saveStore, press, connect }
}

/** The store's select: every Amazon store, with "Choose your store" until one is chosen. */
export function StoreSelect(props: {
  value: string
  disabled: boolean
  onChoose: (store: string) => void
}) {
  return (
    <select
      aria-label="Amazon store"
      style={{ ...input, flex: 'none', maxWidth: 240 }}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => {
        props.onChoose(e.currentTarget.value)
      }}
    >
      {props.value === '' && <option value="">Choose your store</option>}
      {STORE_NAMES.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  )
}

type StepState = 'done' | 'now' | 'later'

/**
 * One step's row: its number and words, coloured by its state, its content while current, and
 * what it always shows (the store's select).
 */
function Step(props: {
  n: number
  title: string
  state: StepState
  always?: ReactNode
  children?: ReactNode
}) {
  const colour =
    props.state === 'done'
      ? 'var(--wb-tone-good)'
      : props.state === 'now'
        ? 'var(--wb-text)'
        : 'var(--wb-text-muted)'
  return (
    <li data-testid={`amazon-step-${String(props.n)}`} aria-current={props.state === 'now'}>
      <div style={{ display: 'flex', gap: 8, color: colour, fontWeight: 600 }}>
        <span style={{ width: 14, textAlign: 'center' }}>
          {props.state === 'done' ? '✓' : String(props.n)}
        </span>
        <span>{props.title}</span>
      </div>
      {props.always !== undefined && <div style={body}>{props.always}</div>}
      {props.state === 'now' && props.children !== undefined && (
        <div style={body}>{props.children}</div>
      )}
    </li>
  )
}

/** A line to copy: the text, and Copy. */
function CopyLine({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ ...buttons, flexWrap: 'nowrap', minWidth: 0 }}>
      <code style={code} aria-label={label}>
        {text}
      </code>
      <Button
        onClick={() => {
          copyText(text)
          setCopied(true)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

/** The four clicks, as the guide page says them, with the address and the folder to copy. */
export function LoadSteps(props: {
  view: BrowserLinkView
  browser: LinkBrowser
  /** Whether the guide opened from this body: else Open the guide is the step's button. */
  opened: boolean
  onAgain: (browser?: LinkBrowser) => void
  busy: boolean
}) {
  const { view, browser } = props
  const both = view.browsers?.chrome === true && view.browsers.edge
  const other: LinkBrowser = browser === 'chrome' ? 'edge' : 'chrome'
  const name = browser === 'chrome' ? 'Chrome' : 'Edge'
  return (
    <>
      <p style={line}>
        {props.opened
          ? `The guide opened in ${name}. Load the Silas extension there:`
          : `Load the Silas extension in ${name}:`}
      </p>
      <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {CONNECT_STEPS.map((s, i) => (
          <li key={s}>
            {s}
            {i === 0 && <CopyLine label="Extensions page" text={EXTENSIONS_ADDRESS[browser]} />}
            {i === CONNECT_STEPS.length - 1 && (
              <CopyLine label="Extension folder" text={view.extensionFolder} />
            )}
          </li>
        ))}
      </ol>
      <p style={line}>{CONNECT_LAST}</p>
      <p style={{ ...muted, margin: 0 }}>{CONNECT_WHY}</p>
      <div style={buttons}>
        <Button
          variant={props.opened ? 'default' : 'primary'}
          disabled={props.busy}
          onClick={() => {
            props.onAgain(browser)
          }}
        >
          {props.opened ? 'Open the guide again' : 'Open the guide'}
        </Button>
        {both && (
          <button
            type="button"
            style={linkish}
            disabled={props.busy}
            onClick={() => {
              props.onAgain(other)
            }}
          >
            Use {other === 'chrome' ? 'Chrome' : 'Edge'} instead
          </button>
        )}
      </div>
    </>
  )
}

/**
 * The cores whose window already read the orders by itself: in Set-up's first read with drawn
 * reading on, or from the body (#1031). Set-up's first read ends Set-up, the body mounts anew,
 * and a guard kept in a component would let it read Amazon a second time.
 */
const ordersReadStarted = new WeakSet<object>()

/**
 * The first read: once by itself when the store is allowed, then Read again after a stop. Not
 * while the extension is paused: the paused note says so, and the read starts once it resumes.
 */
function FirstRead({ data, host }: { data: Overview; host: string | null }) {
  const run = useAction(refresh, { invalidates: [overview, arriving] })
  const fired = useRef(false)
  const attention = data.source.attention
  const paused = data.source.paused
  const drawn = data.source.drawn
  const client = useCore()
  useEffect(() => {
    // Once per mount: a failure shows its words and waits for Read again, never a loop.
    if (fired.current || attention !== null || paused) return
    fired.current = true
    // With drawn reading on, this read takes the orders too: the body won't read them again.
    if (drawn) ordersReadStarted.add(client)
    run.mutate({})
  }, [attention, paused, drawn, client, run])
  if (paused && run.isIdle) return null
  const note = run.error?.message ?? run.data?.note ?? null
  const signIn = attention === 'Sign in to Amazon in your browser'
  const again = (primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'default'}
      disabled={run.isPending}
      onClick={() => {
        run.mutate({})
      }}
    >
      Read again
    </Button>
  )
  if (attention !== null) {
    return (
      <>
        <p style={{ ...line, color: 'var(--wb-tone-warn)' }}>{attention}</p>
        <div style={buttons}>
          {signIn && host !== null && (
            <Button
              variant="primary"
              onClick={() => {
                openOnAmazon(`https://${host}/`)
              }}
            >
              Open Amazon
            </Button>
          )}
          {again(!signIn)}
        </div>
      </>
    )
  }
  if (run.isPending || !run.isSuccess) {
    return note === null ? (
      <p style={{ ...muted, margin: 0 }} aria-live="polite">
        Reading your store for the first time…
      </p>
    ) : (
      <>
        <p style={line} role="alert">
          {note}
        </p>
        {again(true)}
      </>
    )
  }
  return note === null ? null : (
    <>
      <p style={line} aria-live="polite">
        {note}
      </p>
      {again(true)}
    </>
  )
}

/** How long the note watches for the switch after the owner opened the extension's page. */
export const SWITCH_WAIT_MS = 180_000

const noteBox: CSSProperties = {
  ...fold,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

/** The orders' first read by itself, once it started: under way, or the stop's words (#1031). */
function OrdersReadLine({
  run,
  attention,
}: {
  run: ReturnType<typeof useAction<typeof refresh>>
  attention: Overview['source']['attention']
}) {
  if (run.isIdle) return null
  if (run.isPending) {
    return (
      <p style={{ ...muted, margin: 0 }} aria-live="polite">
        Reading your orders for the first time…
      </p>
    )
  }
  // A read that got the list says nothing more; what Amazon wants is the state line's to say.
  const note =
    run.error?.message ??
    (run.data?.source.ordersAt === null && attention === null ? run.data.note : null)
  return note === null ? null : (
    <p style={{ margin: 0 }} role="alert">
      {note}
    </p>
  )
}

/**
 * While drawn reading is off for an allowed store: why Arriving and Orders stay empty, and the
 * way to the switch (ADR-0052). In Set-up it sits under the steps; once the portal has read
 * something it sits at the top of the body, where the owner looks for their orders. After the
 * press it watches the link for the switch, then reads the orders once by itself. Not while the
 * extension is paused: one note at a time, and the paused one comes first (#1031).
 *
 * At the top of the body it also reads the orders by itself, once per mount, whenever the switch
 * is on by any path (the extension's own page, say) and the list was never read (ordersReadDue),
 * sharing the one guard with its own watch so the two never read at once.
 */
export function OrdersSwitchNote({ data, inFold }: { data: Overview; inFold?: boolean }) {
  const saved = storeName(data.store)
  const host = saved !== null ? `www.${saved}` : null
  const off = data.source.linked && data.source.allowed && !data.source.drawn
  const shown = off && !data.source.paused && (inFold === true || !needsSetup(data))
  const due = inFold !== true && ordersReadDue(data)
  const [waiting, setWaiting] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const link = useBrowserLink({ poll: shown && waiting })
  const run = useAction(refresh, { invalidates: [overview, arriving] })
  const on = host !== null && link.view.data?.live?.drawn?.includes(host) === true
  const read = useRef(false)
  const client = useCore()
  useEffect(() => {
    if (!waiting) return undefined
    const stop = setTimeout(() => {
      setWaiting(false)
    }, SWITCH_WAIT_MS)
    return () => {
      clearTimeout(stop)
    }
  }, [waiting])
  useEffect(() => {
    // The owner turned the switch on: read the orders once; the overview then drops this note.
    if (!shown || !waiting || !on || read.current) return
    read.current = true
    setWaiting(false)
    run.mutate({})
  }, [shown, waiting, on, run])
  useEffect(() => {
    // The switch is on and the list never read: once per window, never again after a stop,
    // and not after Set-up's first read already took the orders.
    if (!due || read.current || ordersReadStarted.has(client)) return
    read.current = true
    ordersReadStarted.add(client)
    run.mutate({})
  }, [due, client, run])
  if (!shown) {
    return inFold === true ? null : <OrdersReadLine run={run} attention={data.source.attention} />
  }
  return (
    <div
      style={inFold === true ? { ...body, margin: '10px 0 0' } : noteBox}
      data-testid="amazon-drawn-step"
    >
      {inFold !== true && (
        <p style={{ margin: 0, fontWeight: 600 }}>Your orders are not read yet</p>
      )}
      <p style={{ ...muted, margin: 0 }}>
        New orders and what is arriving are read from Amazon's own orders page once “{DRAWN_SWITCH}”
        is on for your store on the Silas extension's page. Buy again, search and today's prices
        work without it, and your orders then come from Amazon's export.
      </p>
      {host !== null && (
        <div style={buttons}>
          <Button
            variant={inFold === true ? 'default' : 'primary'}
            disabled={link.busy || run.isPending}
            onClick={() => {
              setProblem(null)
              read.current = false
              setWaiting(true)
              link.openExtension(host).catch((err: unknown) => {
                setProblem(errorText(err))
              })
            }}
          >
            Open the extension’s page
          </Button>
          {waiting && (
            <span style={muted} aria-live="polite">
              Waiting for the switch…
            </span>
          )}
          {run.isPending && (
            <span style={muted} aria-live="polite">
              Reading your orders…
            </span>
          )}
        </div>
      )}
      {problem !== null && (
        <p role="alert" style={{ margin: 0 }}>
          {problem}
        </p>
      )}
    </div>
  )
}

/**
 * While the owner paused the Silas extension (#1031): nothing is read, and the way to its page,
 * where Resume reading is. At the top of the body, and of Set-up while it is open. Core can't
 * resume it: the pause is the owner's switch, in the browser.
 */
export function PausedNote({ data }: { data: Overview }) {
  const saved = storeName(data.store)
  const host = saved !== null ? `www.${saved}` : null
  const link = useBrowserLink()
  const [problem, setProblem] = useState<string | null>(null)
  if (!readingPaused(data)) return null
  return (
    <div style={noteBox} data-testid="amazon-paused">
      <p style={{ margin: 0, fontWeight: 600 }}>The Silas extension is paused</p>
      <p style={{ ...muted, margin: 0 }}>
        Nothing is read from Amazon until you press Resume reading on its page.
      </p>
      {host !== null && (
        <div style={buttons}>
          <Button
            variant="primary"
            disabled={link.busy}
            onClick={() => {
              setProblem(null)
              link.openExtension(host).catch((err: unknown) => {
                setProblem(errorText(err))
              })
            }}
          >
            Open the extension’s page
          </Button>
        </div>
      )}
      {problem !== null && (
        <p role="alert" style={{ margin: 0 }}>
          {problem}
        </p>
      )}
    </div>
  )
}

export function SetupFold({ data, reload }: { data: Overview; reload?: () => void }) {
  const open = needsSetup(data)
  const step = setupStep(data)
  const { link, view, guideIn, problem, busy, saveStore, press, connect } = useConnect(
    reload,
    setupWaits(data),
  )
  const saved = storeName(data.store)
  // The saved store, else a first guess from the browser's language: a starting value only.
  const [chosen, setChosen] = useState(() => saved ?? storeOfLanguage(navigator.language) ?? '')
  const [acted, setActed] = useState(false)
  if (saved !== null && !acted && chosen !== saved) setChosen(saved)
  const host = saved !== null ? `www.${saved}` : null
  // Past the last step once anything was read; the rest by where Set-up is.
  const at =
    !open && step === 'read' ? SETUP_STEPS.length : SETUP_STEPS.findIndex(([s]) => s === step)
  const stateOf = (n: number): StepState => {
    if (n < at) return 'done'
    // Connect saves the store too: it shows as soon as a store is chosen, even a first guess.
    if (n === at || (n === 1 && at === 0 && chosen !== '')) return 'now'
    return 'later'
  }
  const browsers = view?.browsers
  const none = browsers !== undefined && !browsers.chrome && !browsers.edge
  const shownIn = guideIn ?? browsers?.default ?? (browsers?.edge === true ? 'edge' : 'chrome')
  const tooOld = extensionTooOld(data, view)

  return (
    <details open={open} style={fold} data-testid="amazon-setup">
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Set-up</summary>
      {open && readingPaused(data) && (
        <div style={{ margin: '8px 0 0' }}>
          <PausedNote data={data} />
        </div>
      )}
      <ol style={steps}>
        <Step
          n={1}
          title="Your store"
          state={stateOf(0)}
          always={
            <StoreSelect
              value={chosen}
              disabled={busy}
              onChoose={(store) => {
                setActed(true)
                setChosen(store)
                if (store !== '') void press(() => saveStore(store).then(() => undefined))
              }}
            />
          }
        />
        <Step n={2} title="Connect your browser" state={stateOf(1)}>
          {none ? (
            <p style={line}>
              Silas reads Amazon through Chrome or Edge, and neither is on this PC. Install one,
              then come back here.
            </p>
          ) : view?.linked === true && view.live?.connected !== true ? (
            <LoadSteps
              view={view}
              browser={shownIn}
              opened={guideIn !== null}
              busy={busy || link.busy || chosen === ''}
              onAgain={(b) => {
                // As Connect: the store saved, the folder copied, the guide, the store's page.
                connect(chosen, b)
              }}
            />
          ) : (
            <>
              <p style={line}>
                Silas reads your Amazon pages through your own browser, with your sign-in. Connect
                opens a short guide there to add the Silas extension.
              </p>
              <div style={buttons}>
                <Button
                  variant="primary"
                  disabled={busy || link.busy || chosen === ''}
                  onClick={() => {
                    connect(chosen)
                  }}
                >
                  Connect with the extension
                </Button>
              </div>
            </>
          )}
        </Step>
        <Step n={3} title="Allow your store" state={stateOf(2)}>
          {tooOld ? (
            <p style={line}>
              The Silas extension in your browser is out of date: on the browser’s extensions page,
              press Reload under Silas Portals.
            </p>
          ) : (
            <>
              <p style={line}>
                Press Allow on the Silas extension’s page for {host ?? 'your store'}, which opens in
                your browser by itself.
              </p>
              {host !== null && (
                <div style={buttons}>
                  <Button
                    variant="primary"
                    disabled={busy || link.busy}
                    onClick={() => {
                      void press(() => link.openExtension(host).then(() => undefined))
                    }}
                  >
                    Open it again
                  </Button>
                </div>
              )}
            </>
          )}
        </Step>
        <Step n={4} title="First read" state={stateOf(3)}>
          {open ? <FirstRead data={data} host={host} /> : undefined}
        </Step>
      </ol>
      {problem !== null && (
        <p role="alert" style={{ margin: '8px 0 0' }}>
          {problem}
        </p>
      )}
      {link.view.error !== null && step === 'connect' && (
        <p role="alert" style={{ margin: '8px 0 0' }}>
          {link.view.error.message}
        </p>
      )}
      {open && <OrdersSwitchNote data={data} inFold />}
      <div style={{ ...body, margin: '12px 0 0' }}>
        <p style={{ margin: 0, fontWeight: 600 }}>Orders from before</p>
        <p style={{ ...muted, margin: 0 }}>
          Import Amazon's export: on Amazon, open Account, then Request your data, and ask for Your
          Orders. When the email arrives, download and unzip it, then pick Retail.OrderHistory.1.csv
          here.
        </p>
        <ImportButton
          variant="default"
          label={data.lines === 0 ? 'Import orders' : 'Import a newer export'}
        />
      </div>
    </details>
  )
}
