// The browser link as a screen shows it (ADR-0051, ADR-0053): GET /v1/browser-link's answer, and
// the words of the four clicks that load the Silas extension. Core writes the same words into its
// guide page (<home>\browser\connect.html) and a portal's Set-up shows them, so the two match.
// The browser lets no program add an extension or open its extensions page by itself, so those
// clicks are the owner's; core only opens its own guide file.
import { z } from 'zod'

/** The browsers the link works with. */
export const LINK_BROWSERS = ['chrome', 'edge'] as const
export type LinkBrowser = (typeof LINK_BROWSERS)[number]

/** Each browser's extensions page, for the owner to type or paste: no program may open it. */
export const EXTENSIONS_ADDRESS: Readonly<Record<LinkBrowser, string>> = Object.freeze({
  chrome: 'chrome://extensions',
  edge: 'edge://extensions',
})

/** The four clicks that load the extension, in order (the guide's and a Set-up's words). */
export const CONNECT_STEPS: readonly string[] = Object.freeze([
  'Click the puzzle piece at the top right of the browser, then Manage extensions (or open a new tab and go to the address below).',
  'Turn on Developer mode, at the top right of that page.',
  'Press Load unpacked.',
  'Paste the folder into the window’s Folder box and press Select Folder.',
])

/** What happens once the extension is loaded. */
export const CONNECT_LAST =
  'When the extension is loaded, its own page opens by itself: press Allow there.'

/** Why the clicks are the owner's, in one honest sentence. */
export const CONNECT_WHY =
  'The browser lets no program add an extension by itself, so these four clicks are yours.'

/** The guide page's title. */
export const CONNECT_TITLE = 'Connect Silas Portals to this browser'

/** Which of Chrome and Edge this PC has, and which is the default browser. */
export const InstalledBrowsers = z.object({
  chrome: z.boolean(),
  edge: z.boolean(),
  default: z.enum(LINK_BROWSERS).nullable(),
})
export type InstalledBrowsers = z.output<typeof InstalledBrowsers>

/** GET /v1/browser-link: where the link stands. Fields an older core lacks are optional. */
export const BrowserLinkView = z.object({
  linked: z.boolean(),
  registered: z.object({ chrome: z.boolean(), edge: z.boolean() }),
  /** The folder the owner loads in the browser (Load unpacked). */
  extensionFolder: z.string(),
  extensionId: z.string(),
  /** The version of the extension this build ships. */
  shippedVersion: z.string().nullable().optional(),
  browsers: InstalledBrowsers.optional(),
  live: z
    .object({
      connected: z.boolean(),
      paused: z.boolean(),
      lastSeenAt: z.string().nullable(),
      version: z.string().nullable().optional(),
      /** The connected extension's protocol: 3 can open its own page for a site. */
      protocol: z.number().nullable().optional(),
      allowed: z.array(z.string()).optional(),
      drawn: z.array(z.string()).optional(),
      drawnSites: z.array(z.string()).optional(),
      /** The sites the owner let Silas click and type on, and those a portal acts on (ADR-0054). */
      acting: z.array(z.string()).optional(),
      actSites: z.array(z.string()).optional(),
      /** The site whose page the extension opens as soon as it connects, or null. */
      opening: z.string().nullable().optional(),
    })
    .nullable(),
})
export type BrowserLinkView = z.output<typeof BrowserLinkView>

/** POST /v1/browser-link/guide: the browser the guide went to, or null when none could. */
export const GuideOpened = z.object({ opened: z.enum(LINK_BROWSERS).nullable() })
export type GuideOpened = z.output<typeof GuideOpened>

/**
 * POST /v1/browser-link/extension: `sent` (the extension opens its page now), `waiting` (it does
 * as soon as it connects) or `too-old` (it does once the owner reloads it).
 */
export const ExtensionOpened = z.object({ open: z.enum(['sent', 'waiting', 'too-old']) })
export type ExtensionOpened = z.output<typeof ExtensionOpened>
