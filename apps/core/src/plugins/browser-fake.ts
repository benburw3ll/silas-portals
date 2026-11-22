// The dev and test stand-in for the owner's browser (ADR-0051, #1015), chosen by
// SILAS_BROWSER=fake the way the fake AI and Telegram clients are: it serves fixture pages from
// a folder, so a portal's reading runs end to end with no extension. The folder holds a
// `pages.json` that maps each URL (or the URL without its query) to a file beside it:
//   { "https://shop.example.com/orders": "orders.html" }
// Asks are checked as the real service checks them (https, a declared host, no user or port),
// every declared host counts as allowed, and a URL the folder doesn't list answers 404.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserError, type BrowserPage, type PluginBrowser } from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import { checkAsk, type BrowserLinkView, type BrowserSource } from './browser.ts'

const PagesFile = z.record(z.string(), z.string().regex(/^[\w.-]+$/))

export class FakeBrowser implements BrowserSource {
  readonly #dir: string | null
  readonly #log: Logger
  readonly #now: () => Date
  #seen: Date | null = null

  constructor(opts: { dir: string | null; log: Logger; now?: () => Date }) {
    this.#dir = opts.dir
    this.#log = opts.log.child({ part: 'browser-fake' })
    this.#now = opts.now ?? (() => new Date())
  }

  view(): BrowserLinkView {
    return {
      linked: true,
      connected: true,
      version: 'fake',
      paused: false,
      allowed: [],
      lastSeenAt: this.#seen?.toISOString() ?? null,
    }
  }

  forPlugin(id: string, hosts: readonly string[]): PluginBrowser {
    const declared = [...hosts]
    return {
      state: () =>
        Promise.resolve({
          linked: true,
          away: false,
          allowed: declared,
          lastSeenAt: this.#seen?.toISOString() ?? null,
        }),
      get: async (url) => {
        const checked = checkAsk(url, declared)
        if (checked instanceof BrowserError) throw checked
        const { host } = checked
        this.#seen = this.#now()
        const page = await this.#page(url)
        this.#log.info({ plugin: id, host, status: page.status }, 'fake browser page')
        return page
      },
    }
  }

  async #page(url: string): Promise<BrowserPage> {
    if (this.#dir === null) throw new BrowserError('away', 'The fake browser has no pages folder.')
    const pages = PagesFile.parse(
      JSON.parse(await readFile(join(this.#dir, 'pages.json'), 'utf8')) as unknown,
    )
    const bare = url.split('?')[0] ?? url
    const file = pages[url] ?? pages[bare]
    if (file === undefined) return { status: 404, url, html: '<html><body></body></html>' }
    return { status: 200, url, html: await readFile(join(this.#dir, file), 'utf8') }
  }
}
