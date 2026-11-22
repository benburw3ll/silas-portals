// Connection (#1041): what Set-up becomes once anything is in, one tab of the body. The store (a
// select, saved as the store want); the browser (connected, closed, paused, out of date, waiting
// for Allow, or not connected with Connect); order reading (on or off, with the way to the
// extension's page); the last read with Refresh; and Import under "Orders from before". No
// ticked steps: those are Set-up's, while nothing is in.
import { useAction } from '@silas/sdk/react'
import { Button, Card, formatAge } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { arriving, overview, refresh } from '../contract.ts'
import { ActingLine, UsualSettings } from './checkout.tsx'
import { ImportButton } from './import.tsx'
import {
  DRAWN_SWITCH,
  extensionTooOld,
  LoadSteps,
  StoreSelect,
  storeName,
  useConnect,
} from './setup.tsx'
import { muted, numbers, type Overview } from './shared.tsx'

/** Where the browser stands, in the order Connection asks: the first that holds. */
export type BrowserState = 'unlinked' | 'closed' | 'paused' | 'old' | 'allow' | 'connected'

export const BROWSER_WORDS: Record<BrowserState, string> = {
  unlinked: 'Not connected',
  closed: 'Closed',
  paused: 'Paused',
  old: 'Out of date',
  allow: 'Waiting for Allow',
  connected: 'Connected',
}

/** The states that wait on the owner's press in the browser: amber, as the console's rule. */
const WAITS: readonly BrowserState[] = ['unlinked', 'paused', 'old', 'allow']

export function browserState(data: Overview, tooOld: boolean): BrowserState {
  const s = data.source
  if (!s.linked) return 'unlinked'
  if (s.away) return 'closed'
  if (s.paused) return 'paused'
  if (tooOld) return 'old'
  if (!s.allowed) return 'allow'
  return 'connected'
}

/** "Just now", "12 min ago", or null while never. */
export function agoText(at: string | null, now = Date.now()): string | null {
  if (at === null) return null
  const age = now - new Date(at).getTime()
  return age < 60_000 ? 'Just now' : `${formatAge(age)} ago`
}

/** A time in the number face, words ("Just now", "not read yet") in the text's. */
const timeFace = (text: string | null): CSSProperties | undefined =>
  text !== null && /\d/.test(text) ? numbers : undefined

const items: CSSProperties = {
  margin: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}
const item: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '96px minmax(0, 1fr)',
  columnGap: 10,
  alignItems: 'baseline',
}
const term: CSSProperties = { ...muted, margin: 0 }
const detail: CSSProperties = {
  margin: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 6,
  minWidth: 0,
}
const word: CSSProperties = { margin: 0, fontWeight: 600 }
const line: CSSProperties = { ...muted, margin: 0 }
const fold: CSSProperties = { ...muted, width: '100%' }

/** One row: what it is on the left, where it stands and its button on the right. */
function Item({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div style={item} data-testid={testId}>
      <dt style={term}>{label}</dt>
      <dd style={detail}>{children}</dd>
    </div>
  )
}

export function ConnectionPanel({ data, reload }: { data: Overview; reload?: () => void }) {
  const s = data.source
  const { link, view, guideIn, problem, busy, saveStore, press, connect } = useConnect(reload)
  const run = useAction(refresh, { invalidates: [overview, arriving] })
  const saved = storeName(data.store)
  const host = saved === null ? null : `www.${saved}`
  // The owner's pick shows at once; the saved store otherwise.
  const [picked, setPicked] = useState<string | null>(null)
  const store = picked ?? saved ?? ''
  const state = browserState(data, extensionTooOld(data, view))
  // Linked, but the extension never connected yet (Connect pressed here, or nothing ever read
  // through it): not a closed browser, so the steps to add it show open, as Set-up's step 2 did.
  const fresh = state === 'closed' && (guideIn !== null || s.readAt === null)
  const browsers = view?.browsers
  const none = browsers !== undefined && !browsers.chrome && !browsers.edge
  const shownIn = guideIn ?? browsers?.default ?? (browsers?.edge === true ? 'edge' : 'chrome')
  const drawn = s.linked && s.drawn
  const read = agoText(s.readAt)
  const ordersRead = agoText(s.ordersAt)
  const note = run.error?.message ?? run.data?.note ?? null

  const extensionButton =
    host === null ? null : (
      <Button
        disabled={busy || link.busy}
        onClick={() => {
          void press(() => link.openExtension(host).then(() => undefined))
        }}
      >
        Open the extension’s page
      </Button>
    )

  return (
    <Card title="Connection">
      <dl style={items} data-testid="amazon-connection">
        <Item label="Store" testId="amazon-connection-store">
          <StoreSelect
            value={store}
            disabled={busy}
            onChoose={(next) => {
              setPicked(next)
              if (next !== '') void press(() => saveStore(next).then(() => undefined))
            }}
          />
        </Item>

        <Item label="Browser" testId="amazon-connection-browser">
          <p
            style={
              fresh || WAITS.includes(state) ? { ...word, color: 'var(--wb-tone-warn)' } : word
            }
            aria-live="polite"
          >
            {fresh ? 'Add the extension' : BROWSER_WORDS[state]}
          </p>
          {state === 'unlinked' &&
            (none ? (
              <p style={line}>
                Silas reads Amazon through Chrome or Edge, and neither is on this PC. Install one,
                then come back here.
              </p>
            ) : (
              <>
                <p style={line}>
                  Silas reads your Amazon pages through your own browser, with your sign-in. Connect
                  opens a short guide there to add the Silas extension.
                </p>
                <Button
                  variant="primary"
                  disabled={busy || link.busy || store === ''}
                  onClick={() => {
                    connect(store)
                  }}
                >
                  Connect with the extension
                </Button>
              </>
            ))}
          {state === 'closed' && (
            <>
              {!fresh && <p style={line}>Silas reads again once Chrome or Edge is open.</p>}
              {view?.linked === true && (
                <details style={fold} open={fresh} data-testid="amazon-connection-steps">
                  <summary style={{ cursor: 'pointer' }}>
                    {fresh ? 'How to add it' : 'Add the extension again'}
                  </summary>
                  <div style={{ ...detail, margin: '6px 0 0', color: 'var(--wb-text)' }}>
                    <LoadSteps
                      view={view}
                      browser={shownIn}
                      opened={guideIn !== null}
                      busy={busy || link.busy || store === ''}
                      onAgain={(b) => {
                        connect(store, b)
                      }}
                    />
                  </div>
                </details>
              )}
            </>
          )}
          {state === 'paused' && (
            <>
              <p style={line}>
                Nothing is read from Amazon until you press Resume reading on its page.
              </p>
              {extensionButton}
            </>
          )}
          {state === 'old' && (
            <p style={line}>On the browser’s extensions page, press Reload under Silas Portals.</p>
          )}
          {state === 'allow' && (
            <>
              <p style={line}>
                Press Allow on the Silas extension’s page for {host ?? 'your store'}.
              </p>
              {extensionButton}
            </>
          )}
        </Item>

        <Item label="Order reading" testId="amazon-connection-orders">
          <p style={word}>{drawn ? 'On' : 'Off'}</p>
          {drawn ? (
            <p style={line}>New orders and what is arriving are read from Amazon's orders page.</p>
          ) : (
            <>
              <p style={line}>
                New orders and what is arriving are read from Amazon's orders page once “
                {DRAWN_SWITCH}” is on for your store on the extension's page. Until then your orders
                come from Amazon's export.
              </p>
              {(state === 'connected' || state === 'closed') && extensionButton}
            </>
          )}
        </Item>

        <Item label="Checkout" testId="amazon-connection-acting">
          <p style={word}>{s.linked && s.acting ? 'On' : 'Off'}</p>
          <p style={line}>Let Silas click and type on Amazon</p>
          <ActingLine
            acting={s.linked && s.acting}
            drawn={drawn}
            button={(state === 'connected' || state === 'closed') && extensionButton}
          />
        </Item>

        <Item label="Usual ones" testId="amazon-connection-usual">
          <UsualSettings />
        </Item>

        <Item label="Last read" testId="amazon-connection-read">
          <p style={{ ...word, ...timeFace(read) }}>{read ?? 'Not read yet'}</p>
          {s.linked && (
            <p style={line}>
              Orders list: <span style={timeFace(ordersRead)}>{ordersRead ?? 'not read yet'}</span>
            </p>
          )}
          {s.linked && !s.away && (
            <Button
              disabled={run.isPending}
              onClick={() => {
                run.mutate({})
              }}
            >
              Refresh
            </Button>
          )}
          {note !== null && (
            <p style={line} aria-live="polite">
              {note}
            </p>
          )}
        </Item>

        <Item label="Orders from before" testId="amazon-connection-import">
          <p style={line}>
            Import Amazon's export: on Amazon, open Account, then Request your data, and ask for
            Your Orders. When the email arrives, download and unzip it, then pick
            Retail.OrderHistory.1.csv here.
          </p>
          <ImportButton
            variant="default"
            label={data.lines === 0 ? 'Import orders' : 'Import a newer export'}
          />
        </Item>
      </dl>
      {problem !== null && (
        <p role="alert" style={{ margin: '10px 0 0' }}>
          {problem}
        </p>
      )}
      {link.view.error !== null && state === 'unlinked' && (
        <p role="alert" style={{ margin: '10px 0 0' }}>
          {link.view.error.message}
        </p>
      )}
    </Card>
  )
}
