// "Link a browser" on the hub's Settings page (ADR-0051, #1015): the same code as
// `cli browser link|unlink|status`, through core's /v1/browser-link and the SDK's useBrowserLink,
// which a portal's Set-up uses too (ADR-0053). Linking registers the Silas extension's native host
// for Chrome and Edge for this Windows user, makes its token and writes core's guide page; the
// card then opens that guide in the browser and shows the folder to load, with Copy. Nothing is
// written until the owner presses Link. For each allowed site a portal reads drawn (ADR-0052), it
// says whether drawn reading is on, and for each a portal acts on (ADR-0054) whether Silas may
// click and type there; the switches themselves are the extension's, behind the browser's own
// permission prompt, never here.
import type { BrowserLinkView } from '@silas/sdk'
import { useBrowserLink } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useState } from 'react'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

type View = Pick<BrowserLinkView, 'linked' | 'live' | 'shippedVersion'>

/** What drawn reading means, in one sentence, as the extension's switch says it. */
export const DRAWN_SENTENCE =
  'The extension opens the page in a background tab of its own, reads its text once the browser drew it and closes the tab. Reading never clicks or types.'

/** One line of where the link stands. */
export function linkLine(v: View): string {
  if (!v.linked) return 'Not linked. A portal that reads signed-in pages needs your browser linked.'
  if (v.live?.connected === true) {
    return v.live.paused
      ? 'Linked and paused in the extension.'
      : 'Linked, and the browser is open.'
  }
  return 'Linked. The browser is closed, or the extension is not loaded yet.'
}

/** Each allowed site a portal reads drawn, and whether the owner turned drawn reading on. */
export function drawnLines(v: View): string[] {
  const live = v.live
  if (!v.linked || live === null) return []
  const allowed = live.allowed ?? []
  const drawn = live.drawn ?? []
  const acting = live.acting ?? []
  const actSites = live.actSites ?? []
  return (live.drawnSites ?? [])
    .filter((site) => allowed.includes(site))
    .map((site) => {
      const read = drawn.includes(site)
        ? `${site}: reads pages after the browser draws them.`
        : `${site}: fetches only (drawn reading is off in the extension).`
      if (!actSites.includes(site)) return read
      // The third switch (ADR-0054): only the owner's Buy now ever places an order.
      return acting.includes(site)
        ? `${read} Silas may click and type there; only your Buy now places an order.`
        : `${read} Clicking and typing is off in the extension.`
    })
}

/** Whether the browser runs an extension older than this build's: Reload picks the new one up. */
export function olderLine(v: View): string | null {
  const have = v.live?.version ?? null
  const ship = v.shippedVersion ?? null
  if (have === null || ship === null || !/^\d/.test(have)) return null
  const a = have.split('.').map(Number)
  const b = ship.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d > 0) return null
    if (d < 0) {
      return `The extension in the browser is ${have}, older than this build's ${ship}: press Reload on the browser's extensions page.`
    }
  }
  return null
}

export function BrowserLinkCard() {
  const link = useBrowserLink()
  const [problem, setProblem] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const v = link.view.data
  const drawn = v === undefined ? [] : drawnLines(v)
  const older = v === undefined ? null : olderLine(v)
  const run = (act: () => Promise<unknown>) => {
    setProblem(null)
    act().catch((err: unknown) => {
      setProblem(err instanceof Error ? err.message : String(err))
    })
  }
  return (
    <Card title="Browser link">
      {v === undefined ? (
        <LoadLine read={link.view} />
      ) : (
        <div className={styles.form}>
          <p className={styles.hint}>{linkLine(v)}</p>
          {v.linked && v.live?.connected !== true && (
            <>
              <p className={styles.hint}>
                Load the Silas extension once: Open the guide shows the four clicks in your browser.
                The folder to load is <code>{v.extensionFolder}</code>.
              </p>
              <div className={styles.actions}>
                <Button
                  variant="primary"
                  disabled={link.busy}
                  onClick={() => {
                    run(() => link.openGuide())
                  }}
                >
                  Open the guide
                </Button>
                <Button
                  onClick={() => {
                    try {
                      navigator.clipboard.writeText(v.extensionFolder).catch(() => undefined)
                    } catch {
                      // No clipboard in this window: the folder is shown above.
                    }
                    setCopied(true)
                  }}
                >
                  {copied ? 'Copied' : 'Copy the folder'}
                </Button>
              </div>
            </>
          )}
          {older !== null && <p className={styles.hint}>{older}</p>}
          {drawn.length > 0 && (
            <>
              <ul className={styles.list}>
                {drawn.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className={styles.hint}>
                Read pages after the browser draws them: {DRAWN_SENTENCE} Turn it on or off per site
                in the extension&apos;s menu.
              </p>
            </>
          )}
          <div>
            <Button
              variant={v.linked ? 'default' : 'primary'}
              disabled={link.busy}
              onClick={() => {
                run(v.linked ? link.unlink : link.link)
              }}
            >
              {v.linked ? 'Unlink' : 'Link a browser'}
            </Button>
          </div>
          {problem !== null && <p className={styles.error}>{problem}</p>}
        </div>
      )}
    </Card>
  )
}
