// The hub's routes (docs/design/v1-screens.md, section 7, "Deep links and the e2e"): one page per
// hash, `#/<page>`, with `?scene=1` on the hub screen (ADR-0031). Pure, so the tests read it
// without a window.

/** The owner's pages, in the rail's order. */
export const OWNER_PAGE_IDS = [
  'portals',
  'alerts',
  'desktop',
  'automations',
  'silas',
  'memory',
  'usage',
  'settings',
  'system',
] as const
export type OwnerPageId = (typeof OWNER_PAGE_IDS)[number]
/** The design system's gallery is a dev hub's last page (#587). */
export type PageId = OwnerPageId | 'gallery'

/** The pages of the old tab row and where they went (#613). */
const MOVED: Readonly<Record<string, OwnerPageId>> = { widgets: 'portals', assistant: 'silas' }

/** A portal's id in `#/portals/<id>`: lowercase letters, digits and hyphens. */
const PORTAL_ID = /^[a-z0-9-]+$/

export interface HubRoute {
  page: PageId
  /** `#/portals/<id>`: the portal named, for its own page (#616); null elsewhere. */
  portal: string | null
  /** The hash to put in place of this one (an old page's new name, with its query); or null. */
  redirect: string | null
}

/**
 * Reads `#/<page>[/<id>][?query]` against the pages this hub has. An old page lands on its new
 * one and keeps its query (`?scene=1`); anything unknown lands on Portals.
 */
export function hubRoute(hash: string, pages: readonly string[]): HubRoute {
  const body = hash.replace(/^#\/?/, '')
  const at = body.indexOf('?')
  const path = at < 0 ? body : body.slice(0, at)
  const query = at < 0 ? '' : body.slice(at)
  const [head = '', ...rest] = path.split('/')
  if (head === 'portals' && rest.length === 1 && PORTAL_ID.test(rest[0] ?? '')) {
    return { page: 'portals', portal: rest[0] ?? null, redirect: null }
  }
  if (rest.length === 0) {
    const moved = Object.hasOwn(MOVED, head) ? MOVED[head] : undefined
    if (moved !== undefined) return { page: moved, portal: null, redirect: `#/${moved}${query}` }
    if (pages.includes(head)) return { page: head as PageId, portal: null, redirect: null }
  }
  return { page: 'portals', portal: null, redirect: null }
}

/**
 * The hash for a hub page the scene names (`portals` or `portals/<id>`), each segment encoded on
 * its own so the slash survives for `hubRoute`.
 */
export const hubPageHash = (page: string): string =>
  `#/${page.split('/').map(encodeURIComponent).join('/')}`

/** `?scene=1` when `hash` has it, so the hub screen's links keep the hub on the hub screen. */
export const sceneQuery = (hash: string): string =>
  /[?&]scene=1(&|$)/.test(hash) ? '?scene=1' : ''

/**
 * A link to a hub page (`settings`, `portals/<id>`) from a page at `hash`: the hub screen's
 * `?scene=1` comes along, so a reload of the scene's hub still opens it in scene mode.
 */
export const pageHref = (page: string, hash: string): string => `#/${page}${sceneQuery(hash)}`

/** A portal's page (#616), from a page at `hash`. */
export const portalHref = (id: string, hash: string): string =>
  pageHref(`portals/${encodeURIComponent(id)}`, hash)
