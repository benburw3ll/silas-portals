// "Link a browser" on the hub's Settings page (ADR-0051, #1015): the same code as
// `cli browser link|unlink|status`, through core's /v1/browser-link. Linking registers the Silas
// extension's native host for Chrome and Edge for this Windows user and makes its token; the card
// then says which folder to load in the browser. Nothing is written until the owner presses Link.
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
  live: z
    .object({
      connected: z.boolean(),
      paused: z.boolean(),
      lastSeenAt: z.string().nullable(),
    })
    .nullable(),
})
type View = z.output<typeof BrowserLinkView>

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
