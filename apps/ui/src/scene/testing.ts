// A core for the scene's tests (#390): MockCore answers only the profile and actions, so the
// scene's three GET routes are stubbed here, with twenty invented portals, "Portal A" to
// "Portal T" (C needs setup), and a portal order that lists all twenty under a belt limit of 6,
// which the page must not read (ADR-0039). The console's tests (#697) shorten the order, rename a
// portal, give each portal a line view of its own, and set the gate style core answers, the
// slots and the views they show, failing portals and `due` views.
import { CoreClient } from '@silas/sdk/client'
import { MockCore } from '@silas/sdk/testing'

export const IDS = Array.from({ length: 20 }, (_, i) => `portal-${String.fromCharCode(97 + i)}`)
export const nameOf = (id: string) => `Portal ${id.slice(-1).toUpperCase()}`

/** The belt limit an older core sends; the page reads only the order. */
export const OLD_LIMIT = 6

export interface SceneCoreOptions {
  /** How many portals the portal order lists (all twenty). */
  belt?: number
  /** Names in place of "Portal X", by id. */
  names?: Record<string, string>
  /** Each portal declares its line as a glance view, whose value names it. */
  views?: boolean
  /** A line view's value in place of "<id> reading", by id (#749). */
  values?: Record<string, string>
  /** A ready line's tone in place of neutral, by id. */
  tones?: Record<string, 'good' | 'warn' | 'bad'>
  /** Portals switched off (#617), listed under `off`. */
  off?: { id: string; name: string; glyph: string }[]
  /** How many of the twenty portals core runs (all), the gate style core answers (none; any is
   * drawn as the console), and how many glance slots, all empty. */
  count?: number
  style?: string
  slots?: number
  /** Portals whose line view says failing, and those that need setup (C). */
  failing?: string[]
  setup?: string[]
  /** A `due` view per portal, by id: declared as "next" and answered ready, its state '' unless given. */
  dues?: Record<string, { title: string; at: string | null; state?: string }>
  /** Portals kept open beside the console (#700). */
  kept?: string[]
  /** The command bar's keys and the shell's report of them, as core's scene answer sends them. */
  bar?: { keys: string; state: 'ok' | 'taken' | null }
  /** The views the glance slots show, in order (#1072); all empty when left out. */
  slotViews?: ({ portal: string; view: string } | null)[]
  /** A line view of the portal's own under another id, by portal (#703): core lists no free
   * `line` for it and answers that path 404, as for the example's `today`. */
  lineViews?: Record<string, string>
  /** Whether a weekly report waits unread (#147), as core's scene answer says; asked at each read. */
  brief?: () => boolean
  /** The portal each sits under as a tab (ADR-0068 decision 7), by id. */
  tabOf?: Record<string, string>
}

/** The client, the mock behind it, and every request it made as "METHOD /path". */
export function sceneCore(opts: SceneCoreOptions = {}): {
  client: CoreClient
  calls: string[]
  mock: MockCore
} {
  const { belt = IDS.length, names = {}, views = false, values = {}, off = [], dues = {} } = opts
  const { count = IDS.length, style, slots = 0, failing = [], setup = ['portal-c'] } = opts
  const { lineViews = {}, tones = {}, tabOf = {} } = opts
  const mock = new MockCore()
  const calls: string[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === '/v1/plugins') {
      return Promise.resolve(
        Response.json({
          plugins: IDS.slice(0, count).map((id) => ({
            id,
            name: names[id] ?? nameOf(id),
            widget: true,
            scene: {
              glyph: id === 'portal-a' ? 'lamp' : 'generic',
              glance: [
                ...(lineViews[id] !== undefined
                  ? [{ id: lineViews[id], shape: 'line' }]
                  : views
                    ? [{ id: 'line', shape: 'line' }]
                    : []),
                ...(dues[id] === undefined ? [] : [{ id: 'next', shape: 'due' }]),
              ],
            },
            ...(tabOf[id] === undefined ? {} : { tabOf: tabOf[id] }),
          })),
          off,
        }),
      )
    }
    if (url.pathname === '/v1/layout/scene') {
      return Promise.resolve(
        Response.json({
          scene: {
            ...(style === undefined ? {} : { gate: { style } }),
            belt: { limit: OLD_LIMIT, order: IDS.slice(0, Math.min(belt, count)) },
            slots: {
              count: slots,
              views: Array.from({ length: slots }, (_, i) => opts.slotViews?.[i] ?? null),
            },
            ...(opts.kept === undefined ? {} : { kept: { ids: opts.kept } }),
          },
          ...(opts.bar === undefined ? {} : { bar: opts.bar }),
          ...(opts.brief === undefined ? {} : { brief: { unread: opts.brief() } }),
        }),
      )
    }
    const [, line, view] = /^\/v1\/portals\/([^/]+)\/glance\/([^/]+)$/.exec(url.pathname) ?? []
    if (line !== undefined && view === (lineViews[line] ?? 'line')) {
      return Promise.resolve(
        Response.json({
          shape: 'line',
          portal: line,
          view,
          state: failing.includes(line)
            ? 'failing'
            : setup.includes(line)
              ? 'needs-setup'
              : 'ready',
          class: null,
          updatedAt: '2000-01-01T00:00:00.000Z',
          payload: {
            value: views ? (values[line] ?? `${line} reading`) : '--',
            state: '',
            tone: tones[line] ?? 'neutral',
          },
        }),
      )
    }
    const due = /^\/v1\/portals\/([^/]+)\/glance\/next$/.exec(url.pathname)?.[1]
    const payload = due === undefined ? undefined : dues[due]
    if (payload !== undefined) {
      const updatedAt = '2000-01-01T00:00:00.000Z'
      const answer = { shape: 'due', state: 'ready', updatedAt, payload: { state: '', ...payload } }
      return Promise.resolve(Response.json(answer))
    }
    return mock.fetch(input, init)
  }
  const client = new CoreClient({
    baseUrl: 'http://core.test',
    token: mock.token,
    fetch,
    WebSocket: mock.WebSocket,
  })
  return { client, calls, mock }
}
