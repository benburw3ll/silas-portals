// The dev and test stand-in for the owner's browser (ADR-0051, #1015), chosen by
// SILAS_BROWSER=fake the way the fake AI and Telegram clients are: it serves fixture pages from
// a folder, so a portal's reading runs end to end with no extension. The folder holds a
// `pages.json` that maps each URL (or the URL without its query) to a file beside it:
//   { "https://shop.example.com/orders": "orders.html" }
// or, for a page a portal also reads drawn (ADR-0052), to the file a fetch gets and the file a
// drawn read gets, so the fake shows the empty placeholders a fetch sees and the filled page:
//   { "https://shop.example.com/orders": { "fetched": "orders.html", "drawn": "orders-drawn.html" } }
// A plain file name serves both; an object without one of its keys answers that kind 404. Asks are checked as the real service checks them (https, a
// declared host, no user or port; a drawn read's host in `browserDrawnHosts` and its selectors),
// every declared host counts as allowed and every declared drawn host as turned on, and a URL the
// folder doesn't list answers 404.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserError, type BrowserPage, type PluginBrowser } from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import {
  checkAsk,
  checkSelectors,
  DRAWN_PROTOCOL,
  type BrowserLinkView,
  type BrowserSource,
} from './browser.ts'

const FileName = z.string().regex(/^[\w.-]+$/)
const PagesFile = z.record(
  z.string(),
  z.union([FileName, z.strictObject({ fetched: FileName.optional(), drawn: FileName.optional() })]),
)

export class FakeBrowser implements BrowserSource {
  readonly #dir: string | null
  readonly #log: Logger
  readonly #now: () => Date
  readonly #drawnSites: readonly string[]
  #seen: Date | null = null

  constructor(opts: {
    dir: string | null
    log: Logger
    now?: () => Date
    drawnSites?: readonly string[]
  }) {
    this.#dir = opts.dir
    this.#log = opts.log.child({ part: 'browser-fake' })
    this.#now = opts.now ?? (() => new Date())
    this.#drawnSites = [...(opts.drawnSites ?? [])]
  }

  view(): BrowserLinkView {
    return {
      linked: true,
      connected: true,
      version: 'fake',
      protocol: DRAWN_PROTOCOL,
      paused: false,
      allowed: [],
      drawn: [],
      drawnSites: [...this.#drawnSites],
      lastSeenAt: this.#seen?.toISOString() ?? null,
    }
  }

  forPlugin(
    id: string,
    hosts: readonly string[],
    _signal?: AbortSignal,
    _causeId?: string,
    drawnHosts: readonly string[] = [],
  ): PluginBrowser {
    const declared = [...hosts]
    const declaredDrawn = drawnHosts.filter((h) => declared.includes(h))
    const serve = async (url: string, drawn: boolean): Promise<BrowserPage> => {
      const checked = checkAsk(url, declared)
      if (checked instanceof BrowserError) throw checked
      const { host } = checked
      this.#seen = this.#now()
      const page = await this.#page(url, drawn)
      this.#log.info({ plugin: id, host, drawn, status: page.status }, 'fake browser page')
      return page
    }
    return {
      state: () =>
        Promise.resolve({
          linked: true,
          away: false,
          allowed: declared,
          drawn: declaredDrawn,
          extensionOld: false,
          lastSeenAt: this.#seen?.toISOString() ?? null,
        }),
      get: (url) => serve(url, false),
      getDrawn: async (url, opts) => {
        const checked = checkAsk(url, declared)
        if (checked instanceof BrowserError) throw checked
        if (!declaredDrawn.includes(checked.host)) {
          throw new BrowserError(
            'drawn-not-declared',
            "That host isn't one the portal declared drawn.",
          )
        }
        const selectors = checkSelectors(opts)
        if (selectors instanceof BrowserError) throw selectors
        return serve(url, true)
      },
    }
  }

  async #page(url: string, drawn: boolean): Promise<BrowserPage> {
    if (this.#dir === null) throw new BrowserError('away', 'The fake browser has no pages folder.')
    const pages = PagesFile.parse(
      JSON.parse(await readFile(join(this.#dir, 'pages.json'), 'utf8')) as unknown,
    )
    const bare = url.split('?')[0] ?? url
    const entry = pages[url] ?? pages[bare]
    // A plain name serves both kinds; an object serves each kind its own file, or 404.
    const file =
      entry === undefined || typeof entry === 'string' ? entry : drawn ? entry.drawn : entry.fetched
    if (file === undefined) return { status: 404, url, html: '<html><body></body></html>' }
    return { status: 200, url, html: await readFile(join(this.#dir, file), 'utf8') }
  }
}
