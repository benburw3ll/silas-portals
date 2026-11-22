// "Link a browser" on the hub's Settings page (ADR-0051, #1015): the same code as
// `cli browser link|unlink|status`, through core's /v1/browser-link. Linking registers the Silas
// extension's native host for Chrome and Edge for this Windows user and makes its token; the card
// then says which folder to load in the browser. Nothing is written until the owner presses Link.
// For each allowed site a portal reads drawn (ADR-0052), it says whether drawn reading is on; the
// switch itself is the extension's, behind the browser's own permission prompt, never here.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { z } from 'zod'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const PATH = '/v1/browser-link'

export const BrowserLinkView = z.object({
  linked: z.boolean(),
  registered: z.object({ chrome: z.boolean(), edge: z.boolean() }),
  extensionFolder: z.string(),
  extensionId: z.string(),
  /** The version of the extension this build ships. */
  shippedVersion: z.string().nullable().optional(),
  live: z
    .object({
      connected: z.boolean(),
      paused: z.boolean(),
      lastSeenAt: z.string().nullable(),
      version: z.string().nullable().optional(),
      allowed: z.array(z.string()).optional(),
      drawn: z.array(z.string()).optional(),
      drawnSites: z.array(z.string()).optional(),
    })
    .nullable(),
})
type View = z.output<typeof BrowserLinkView>

/** What drawn reading means, in one sentence, as the extension's switch says it. */
export const DRAWN_SENTENCE =
  'The extension opens the page in a background tab of its own, reads its text once the browser drew it and closes the tab; it still never clicks, types or posts.'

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
  return (live.drawnSites ?? [])
    .filter((site) => allowed.includes(site))
    .map((site) =>
      drawn.includes(site)
        ? `${site}: reads pages after the browser draws them.`
        : `${site}: fetches only (drawn reading is off in the extension).`,
    )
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
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useCoreGet(PATH, BrowserLinkView)
  const change = useMutation<View, CoreError, 'POST' | 'DELETE'>({
    mutationFn: (method) => client.request(method, PATH, BrowserLinkView),
    onSuccess: (next) => {
      queryClient.setQueryData(coreKey(PATH), next)
    },
  })
  const v = view.data
  const drawn = v === undefined ? [] : drawnLines(v)
  const older = v === undefined ? null : olderLine(v)
  return (
    <Card title="Browser link">
      {v === undefined ? (
        <LoadLine read={view} />
      ) : (
        <div className={styles.form}>
          <p className={styles.hint}>{linkLine(v)}</p>
          {v.linked && (
            <p className={styles.hint}>
              Load the Silas extension once: in Chrome or Edge open the extensions page, turn on
              developer mode, choose Load unpacked and pick <code>{v.extensionFolder}</code>. Then
              allow each site in the extension&apos;s menu.
            </p>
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
              disabled={change.isPending}
              onClick={() => {
                change.mutate(v.linked ? 'DELETE' : 'POST')
              }}
            >
              {v.linked ? 'Unlink' : 'Link a browser'}
            </Button>
          </div>
          {change.error !== null && <p className={styles.error}>{change.error.message}</p>}
        </div>
      )}
    </Card>
  )
}
