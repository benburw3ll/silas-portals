// useBrowserLink (ADR-0053): the browser link from a portal's Set-up or the hub's Settings card,
// through core's /v1/browser-link. The owner's presses only: link, open core's guide page in a
// browser, ask the extension to show its own page for one site, and (the hub's) unlink. Core
// checks who may: an admin, or a portal's own window for that portal's sites; never Unlink.
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useState } from 'react'
import { BrowserLinkView, ExtensionOpened, GuideOpened, type LinkBrowser } from '../browser-link.ts'
import type { CoreError } from '../client/client.ts'
import { useCore } from './provider.tsx'

const PATH = '/v1/browser-link'

/** The view's query key: the hub's card and a body share it in one window. */
export const BROWSER_LINK_KEY = ['wb-browser-link'] as const

/** How often the view is read again while a Set-up waits on the browser. */
export const BROWSER_LINK_POLL_MS = 2_000

export interface BrowserLinkActs {
  view: UseQueryResult<BrowserLinkView, CoreError>
  /** Whether one of the acts below is under way. */
  busy: boolean
  /** Links this home to the browser (the owner's press), once; a link already made stays. */
  link: () => Promise<BrowserLinkView>
  /** Unlinks it: the hub's Settings card only (an admin's). */
  unlink: () => Promise<BrowserLinkView>
  /** Opens core's guide page, in `browser` or else the default one. */
  openGuide: (browser?: LinkBrowser) => Promise<GuideOpened>
  /** Asks the extension to show its own page for `host`, now or as soon as it connects. */
  openExtension: (host: string) => Promise<ExtensionOpened>
}

/** The link's view, polled every 2 s while `poll`, and the owner's acts on it. */
export function useBrowserLink(opts: { poll?: boolean } = {}): BrowserLinkActs {
  const client = useCore()
  const queryClient = useQueryClient()
  const [running, setRunning] = useState(0)
  const view = useQuery<BrowserLinkView, CoreError>({
    queryKey: BROWSER_LINK_KEY,
    queryFn: ({ signal }) => client.request('GET', PATH, BrowserLinkView, { signal }),
    refetchInterval: opts.poll === true ? BROWSER_LINK_POLL_MS : false,
  })
  /** Runs one act, then reads the view again. */
  const act = async <T>(run: () => Promise<T>): Promise<T> => {
    setRunning((n) => n + 1)
    try {
      return await run()
    } finally {
      setRunning((n) => n - 1)
      await queryClient.invalidateQueries({ queryKey: BROWSER_LINK_KEY })
    }
  }
  const change = (method: 'POST' | 'DELETE') =>
    act(async () => {
      const next = await client.request(method, PATH, BrowserLinkView)
      queryClient.setQueryData(BROWSER_LINK_KEY, next)
      return next
    })
  return {
    view,
    busy: running > 0,
    link: () => change('POST'),
    unlink: () => change('DELETE'),
    openGuide: (browser) =>
      act(() =>
        client.request('POST', `${PATH}/guide`, GuideOpened, {
          body: browser === undefined ? {} : { browser },
        }),
      ),
    openExtension: (host) =>
      act(() => client.request('POST', `${PATH}/extension`, ExtensionOpened, { body: { host } })),
  }
}
