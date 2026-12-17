// The room check (#1271, ADR-0069 decisions 2 and 6, docs/design/desktop-console.md sections 8
// and 16): every portal that is on in the run's dev home and has a body, opened as in the grown
// console (widget.html#/<id>?view=focus&place=grown) in a window the size of the pane it asks for
// (its manifest's `sizes.wide`, which core answers in GET /v1/layout's `portalSizes`), on the
// home's invented data (seedRoom, fixtures.ts). It measures the share of that width the body's
// content spans: from the leftmost to the rightmost thing it draws (text, controls, cards, charts
// and pictures), never the frame's header or an empty wrapper. And it opens each in the console's
// pane (`&place=pane`, 655 wide), where the body's narrowest width, which the page reports to the
// shell, must fit: nothing scrolls sideways. It prints one table and fails when a wide layout
// leaves more than a third of its width empty, or a body is wider than the pane or the room it
// asks for. A body with nothing more to show passes by asking for a `wide.width` its content
// fills (ADR-0069 decision 6: the pane's width, and only more height). The height under what a
// body draws is measured and reported for every portal, and held to the same third for the
// portals in TALL, whose grown layouts were fitted to it (#1301 to #1303); a body with honestly
// short content asks for less `wide.height`. No portal has a number of its own. A portal that
// waits on its set-up (core's state, #206) shows its steps, not its layout: it is measured and
// reported, not held. Lights (hue) waits on a bridge here, and Ring and WHOOP on an outside
// account, so the second test routes their answers (invented data; nothing reaches a bridge, Ring,
// WHOOP or the dev core's portals) and holds their grown layouts with data (#1287), and WHOOP's
// dials in one row at its compact width. Portals that
// are off in the dev home (a network bridge, an outside account) aren't opened: GitHub, off with
// no token, is held by github.spec.ts on routed answers. With SILAS_E2E_SHOTS set, each body is
// captured in both places for a look.
import type { Page } from '@playwright/test'
import { expect, seedRoom, test } from './fixtures.ts'

/** The console's pane at full width, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

/** The most of its width a wide layout may leave empty. */
const MOST_EMPTY = 1 / 3

/**
 * Portals measured and reported but not held to the rule, each with why. An entry goes when the
 * reason does: the lead removes each one as its fix lands.
 */
const SKIP: Readonly<Record<string, string>> = {}

/**
 * Portals whose grown layout is held to the height as well: no more than a third of the room it
 * asks for left empty under what it draws. A portal joins once its grown layout is fitted.
 */
const TALL: ReadonlySet<string> = new Set(['quit-that', 'ring', 'weight', 'whoop'])

const shots = process.env.SILAS_E2E_SHOTS

interface Sizes {
  compact: number
  wide: { width: number; height: number }
  tile: 1 | 2
}

interface Look {
  /** Share of the window's width between the leftmost and the rightmost thing drawn. */
  share: number
  /** Share of the window's height from its top to the lowest thing drawn. */
  tall: number
  /** How far the body's narrowest width passes its window, in px (0 when it fits). */
  over: number
  /** Whether the body still says it is loading. */
  loading: boolean
}

/** An admin read of the run's dev core (the bootstrap token is the owner's). */
async function read<T>(baseURL: string, path: string): Promise<T> {
  const res = await fetch(`${baseURL}${path}`, {
    headers: { authorization: `Bearer ${process.env.SILAS_E2E_TOKEN ?? ''}` },
  })
  expect(res.ok).toBe(true)
  return (await res.json()) as T
}

/**
 * Measures the body in its place once its heading is drawn and its content has settled: no
 * loading line, and three readings alike a quarter second apart, since data arrives after the
 * first paint.
 */
async function look(
  page: Page,
  id: string,
  place: 'grown' | 'pane',
  shot: string = id,
): Promise<Look> {
  // A new document each time: the page reads its hash once, as the shell loads it.
  await page.goto('about:blank')
  await page.goto(`/widget.html#/${id}?view=focus&place=${place}`)
  const where = page.locator(`[data-place="${place}"]`)
  await expect(where.locator('section h1').first()).toBeVisible()
  const seen: string[] = []
  let last: Look = { share: 0, tall: 0, over: 0, loading: true }
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250)
    last = await where.evaluate(measure)
    seen.push(JSON.stringify(last))
    if (!last.loading && seen.length >= 3 && new Set(seen.slice(-3)).size === 1) break
  }
  if (shots !== undefined) {
    // The page paints no surface of its own (the console's panel is under it in the shell).
    await page.evaluate(() => {
      document.documentElement.style.background = '#111214'
    })
    await page.screenshot({ path: `${shots}/1271-${shot}-${place}.png`, caret: 'initial' })
  }
  return last
}

/**
 * In the page: the share of the window's width the body's content spans, and how far its
 * narrowest width passes the window. It runs in the browser, so it names nothing outside itself.
 */
function measure(place: Element): Look {
  const box = place.firstElementChild
  const narrowest = box?.firstElementChild
  const body = place.querySelector('[data-wb-family] > section > div')
  const width = document.documentElement.clientWidth
  const height = document.documentElement.clientHeight
  if (!(box instanceof HTMLElement) || !(narrowest instanceof HTMLElement) || body === null) {
    return { share: 0, tall: 0, over: Infinity, loading: true }
  }
  const header = body.querySelector(':scope > header')
  let left = Infinity
  let right = -Infinity
  let bottom = header instanceof HTMLElement ? header.getBoundingClientRect().bottom : 0
  const add = (l: number, r: number, b: number) => {
    if (r - l < 1) return
    left = Math.min(left, l)
    right = Math.max(right, r)
    bottom = Math.max(bottom, b)
  }
  const clear = (c: string) => c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c)
  // A box that paints something of its own: a card, a row's rule, a bar.
  const painted = (s: CSSStyleDeclaration) =>
    !clear(s.backgroundColor) ||
    s.backgroundImage !== 'none' ||
    s.boxShadow !== 'none' ||
    ['top', 'right', 'bottom', 'left'].some(
      (side) =>
        parseFloat(s.getPropertyValue(`border-${side}-width`)) > 0 &&
        !clear(s.getPropertyValue(`border-${side}-color`)),
    )
  const pictures = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'PROGRESS', 'METER'])
  const controls = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'])
  const walk = (el: Element, clipL: number, clipR: number) => {
    if (el === header) return
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    const clips = s.overflowX !== 'visible' || s.contain.includes('paint')
    // A visually hidden label, clipped to a pixel, draws nothing.
    if (clips && (r.width <= 1 || r.height <= 1)) return
    const l = Math.max(r.left, clipL)
    const rr = Math.min(r.right, clipR)
    const tag = el.tagName.toUpperCase()
    const picture = pictures.has(tag) || el.getAttribute('role') === 'img'
    if (picture || controls.has(tag) || painted(s)) add(l, rr, r.bottom)
    // A chart or a picture counts whole; its parts add nothing.
    if (picture) return
    const innerL = clips ? l : clipL
    const innerR = clips ? rr : clipR
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '') {
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const t of range.getClientRects()) {
          if (t.width > 0 && t.height > 0) {
            add(Math.max(t.left, innerL), Math.min(t.right, innerR), t.bottom)
          }
        }
      } else if (node instanceof Element) {
        walk(node, innerL, innerR)
      }
    }
  }
  walk(body, 0, width)
  const share = right > left ? (Math.min(right, width) - Math.max(left, 0)) / width : 0
  const over = Math.max(
    0,
    narrowest.getBoundingClientRect().width - box.clientWidth,
    box.scrollWidth - box.clientWidth,
  )
  // The header counts as used: the room under the lowest thing drawn is what is empty.
  const tall = height > 0 ? Math.min(bottom, height) / height : 0
  return {
    share: Math.round(share * 1000) / 1000,
    tall: Math.round(tall * 1000) / 1000,
    over: Math.round(over),
    loading: body.textContent.includes('Loading'),
  }
}

test('every portal with a body uses the room it asks for, and fits the pane', async ({
  page,
  baseURL,
}) => {
  // Two places for each of about twenty portals, each settling for a second or more.
  test.setTimeout(300_000)
  const core = baseURL ?? ''
  await seedRoom(core)
  const { portalSizes } = await read<{ portalSizes: Record<string, Sizes> }>(core, '/v1/layout')
  const { portals } = await read<{ portals: { id: string; status: { state: string } }[] }>(
    core,
    '/v1/portals/status',
  )
  const state = new Map(portals.map((p) => [p.id, p.status.state]))
  const ids = Object.keys(portalSizes).sort()
  expect(ids.length).toBeGreaterThan(0)
  const rows: string[][] = []
  const faults: string[] = []
  for (const id of ids) {
    const wide = portalSizes[id]?.wide ?? { width: 0, height: 0 }
    await page.setViewportSize(wide)
    const grown = await look(page, id, 'grown')
    await page.setViewportSize(PANE)
    const pane = await look(page, id, 'pane')
    const held = Object.hasOwn(SKIP, id)
      ? `skipped: ${SKIP[id] ?? ''}`
      : state.get(id) === 'needs-setup'
        ? 'not held: shows its set-up steps'
        : null
    const used = Math.round(grown.share * 100)
    const usedTall = Math.round(grown.tall * 100)
    const own: string[] = []
    if (1 - grown.share > MOST_EMPTY) {
      own.push(
        `${id}: its wide layout uses ${String(used)}% of the ${String(wide.width)} px it asks for`,
      )
    }
    if (TALL.has(id) && 1 - grown.tall > MOST_EMPTY) {
      own.push(
        `${id}: its wide layout uses ${String(usedTall)}% of the ${String(wide.height)} px height it asks for`,
      )
    }
    if (pane.over > 0) own.push(`${id}: its body is ${String(pane.over)} px wider than the pane`)
    if (grown.over > 0) {
      own.push(`${id}: its wide layout is ${String(grown.over)} px wider than the room it asks for`)
    }
    rows.push([
      id,
      `${String(wide.width)} x ${String(wide.height)}`,
      `${String(used)}%`,
      `${String(usedTall)}%`,
      pane.over > 0 ? `yes, ${String(pane.over)} px` : 'no',
      grown.over > 0 ? `yes, ${String(grown.over)} px` : 'no',
      held ?? (own.length > 0 ? 'FAILS' : 'ok'),
    ])
    if (held === null) faults.push(...own)
  }
  const head = [
    'portal',
    'wide asked',
    'share used',
    'height used',
    'pane overflow',
    'wide overflow',
    '',
  ]
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)))
  const line = (r: string[]) =>
    r
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd()
  console.log(['', line(head), ...rows.map(line), ''].join('\n'))
  expect(faults).toEqual([])
})

/** A time this many minutes ago. */
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const CAMERA = '4100000000000001'
/** A 16:9 still, as Ring's doorbells take them: a plain invented picture. */
const STILL =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#3a3f48"/></svg>'

/** Ring's answers: one camera with its still and fifteen events, half with a clip. */
function ringAnswer(name: string): unknown {
  if (name === 'ring.image') {
    return { type: 'image/svg+xml', data: Buffer.from(STILL).toString('base64') }
  }
  if (name !== 'ring.dashboard') return undefined
  const kinds = [
    ['ding', null],
    ['motion', 'human'],
    ['motion', 'vehicle'],
    ['motion', null],
  ] as const
  return {
    connection: { status: 'ok', since: ago(600), message: null },
    cameras: [
      {
        id: CAMERA,
        name: 'Zorbulon Gate',
        model: 'Doorbell 2',
        battery: 87,
        onBattery: true,
        snapshot: { cameraId: CAMERA, id: 'a'.repeat(64), takenAt: ago(5) },
      },
    ],
    events: Array.from({ length: 15 }, (_, i) => {
      const [kind, detection] = kinds[i % kinds.length] ?? kinds[0]
      return {
        id: String(7_000_000_000_000_000_000n + BigInt(i)),
        cameraId: CAMERA,
        kind,
        detection,
        at: ago(i * 45),
        recording: i % 2 === 0 ? 'ready' : null,
      }
    }),
    updatedAt: ago(1),
  }
}

/** A day this many days ago, as YYYY-MM-DD. */
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** WHOOP's answer: a scored day with a week of recoveries, one day with no cycle. */
function whoopAnswer(name: string): unknown {
  if (name !== 'whoop.dashboard') return undefined
  const recoveries = [62, 45, 81, 31, null, 88, 78]
  return {
    snapshot: {
      status: 'ok',
      updated_at: ago(8),
      recovery: {
        score: 78,
        hrv_ms: 64,
        resting_hr: 50,
        spo2: 97,
        skin_temp_c: 33.1,
        score_state: 'SCORED',
        cycle_id: 2006,
        created_at: ago(300),
      },
      strain: {
        day_strain: 12.4,
        kilojoule: 8100,
        avg_hr: 71,
        max_hr: 162,
        cycle_start: ago(600),
        cycle_end: null,
        score_state: 'SCORED',
      },
      history: recoveries.map((recovery, i) => {
        const date = daysAgo(6 - i)
        return {
          date,
          weekday: WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? 'Sun',
          cycle_id: recovery === null ? null : 2000 + i,
          recovery,
          strain: null,
          hrv_ms: null,
          resting_hr: null,
        }
      }),
      stress: { available: false, score: null, note: 'No stress score in this invented day.' },
      sleep: {
        performance_pct: 91,
        hours_slept: 7.7,
        efficiency_pct: 93,
        respiratory_rate: 14.8,
        start: ago(900),
        end: ago(420),
        score_state: 'SCORED',
      },
    },
    source: 'core',
    connected: true,
    // Twelve weeks of nights, from about 2 AM down to 12:30 AM.
    nights: Array.from({ length: 90 }, (_, n) => ({
      date: daysAgo(89 - n),
      bedtime: n % 3 === 0 ? (n < 60 ? '02:40' : '01:10') : n < 60 ? '01:50' : '00:30',
    })),
  }
}

/** An invented light: on in `color`, or off; a white-only one has no hue or saturation. */
function bulb(id: string, name: string, color: string | null, kind = 'color'): unknown {
  return {
    id,
    name,
    on: color !== null,
    reachable: true,
    bri: color === null ? 120 : 210,
    color,
    kind,
    ct: { min: 153, max: 500 },
    hue: kind === 'color' ? 8000 : null,
    sat: kind === 'color' ? 140 : null,
    ctNow: 366,
    heldBy: null,
  }
}

/** An invented room or zone with its lights and scenes. */
function room(
  id: string,
  name: string,
  lights: { id: string; color: string | null }[],
  extra: { type?: 'Room' | 'Zone'; scenes?: string[] } = {},
): unknown {
  const on = lights.flatMap((l) => (l.color === null ? [] : [l.color]))
  return {
    id,
    name,
    type: extra.type ?? 'Room',
    anyOn: on.length > 0,
    allOn: on.length === lights.length,
    bri: on.length > 0 ? 210 : 120,
    lightsOn: on.length,
    lightsTotal: lights.length,
    onSince: on.length > 0 ? ago(95) : null,
    colors: on,
    lights: lights.map((l, i) => bulb(l.id, `${name} lamp ${String(i + 1)}`, l.color)),
    scenes: (extra.scenes ?? []).map((s, i) => ({
      id: `${id}-s${String(i)}`,
      name: s,
      swatches: ['#ffb46b', '#7a5cff'],
    })),
    timer: null,
  }
}

/** Lights' answer (Hue waits on a bridge here): four rooms and a zone, two of them lit. */
function hueAnswer(name: string): unknown {
  if (name !== 'hue.dashboard') return undefined
  const rooms = [
    room(
      '1',
      'Zorbulon Den',
      [
        { id: '11', color: '#ff9f4a' },
        { id: '12', color: '#7a5cff' },
        { id: '13', color: null },
      ],
      { scenes: ['Calm', 'Bright', 'Nightfall'] },
    ),
    room('2', 'Quillet Kitchen', [
      { id: '21', color: '#fff1d6' },
      { id: '22', color: '#fff1d6' },
    ]),
    room('3', 'Varnish Bedroom', [
      { id: '31', color: null },
      { id: '32', color: null },
    ]),
    room('4', 'Hallway', [{ id: '41', color: null }]),
    room(
      '5',
      'Downstairs',
      [
        { id: '11', color: '#ff9f4a' },
        { id: '21', color: '#fff1d6' },
      ],
      { type: 'Zone' },
    ),
  ]
  return {
    rooms,
    lightsOn: 4,
    lightsTotal: 8,
    error: null,
    updatedAt: ago(1),
    effects: [],
    restorable: 0,
    signals: [],
  }
}

/** The portals whose answers the second test routes, by id: an action's output, or none. */
const ROUTED: Readonly<Record<string, (action: string) => unknown>> = {
  hue: hueAnswer,
  ring: ringAnswer,
  whoop: whoopAnswer,
}

interface DialRow {
  tops: number[]
  centres: number[]
  row: { left: number; right: number }
  charts: { left: number; right: number; beside: boolean }
}

/** In the page: where WHOOP's three dials and its charts (the bars, the bedtime) sit, in px. */
function dialRow(place: Element): DialRow | null {
  const row = place.querySelector('[role="group"][aria-label="Today"]')
  const bars = place.querySelector('[role="img"][aria-label="Recovery over the last 7 days"]')
  const bedtime = place.querySelector('[role="img"][aria-label^="Bedtime over the last"]')
  if (row === null || bars === null || bedtime === null) return null
  const dials = [...row.querySelectorAll('[role="meter"]')].map((d) => d.getBoundingClientRect())
  const r = row.getBoundingClientRect()
  const [b, t] = [bars.getBoundingClientRect(), bedtime.getBoundingClientRect()]
  return {
    tops: dials.map((d) => Math.round(d.top)),
    centres: dials.map((d) => Math.round(d.left + d.width / 2)),
    row: { left: Math.round(r.left), right: Math.round(r.right) },
    charts: {
      left: Math.round(Math.min(b.left, t.left)),
      right: Math.round(Math.max(b.right, t.right)),
      beside: t.left >= b.right,
    },
  }
}

test('Lights, Ring and WHOOP with data use the grown room they ask for, and fit the pane', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  const { portalSizes } = await read<{ portalSizes: Record<string, Sizes> }>(
    baseURL ?? '',
    '/v1/layout',
  )
  const faults: string[] = []
  for (const [id, answer] of Object.entries(ROUTED)) {
    await page.route(`**/v1/actions/${id}.*`, async (route) => {
      const output = answer(new URL(route.request().url()).pathname.split('/').pop() ?? '')
      await (output === undefined ? route.continue() : route.fulfill({ json: { output } }))
    })
    const wide = portalSizes[id]?.wide ?? { width: 0, height: 0 }
    await page.setViewportSize(wide)
    const grown = await look(page, id, 'grown', `${id}-data`)
    await page.setViewportSize(PANE)
    const pane = await look(page, id, 'pane', `${id}-data`)
    const size = `${String(wide.width)} x ${String(wide.height)}`
    console.log(`${id} with data, grown at ${size}: ${JSON.stringify({ grown, pane })}`)
    if (1 - grown.share > MOST_EMPTY) {
      faults.push(
        `${id}: its wide layout uses ${String(Math.round(grown.share * 100))}% of ${size}`,
      )
    }
    if (1 - grown.tall > MOST_EMPTY) {
      faults.push(`${id}: its wide layout uses ${String(Math.round(grown.tall * 100))}% of ${size}`)
    }
    if (grown.over > 0 || pane.over > 0) faults.push(`${id}: wider than its room`)
  }
  expect(faults).toEqual([])

  // WHOOP in the pane, and at its compact width: the three dials in one row, each centred in its
  // third of the row, over charts with the row's own left and right edges: the bedtime beside the
  // bars in the pane, under them at the compact width.
  for (const width of [PANE.width, portalSizes.whoop?.compact ?? 0]) {
    await page.setViewportSize({ width, height: PANE.height })
    await look(page, 'whoop', 'pane', `whoop-data-${String(width)}`)
    const at = await page.locator('[data-place="pane"]').evaluate(dialRow)
    console.log(`WHOOP's dials at ${String(width)} px: ${JSON.stringify(at)}`)
    expect(at).not.toBeNull()
    if (at === null) continue
    expect(new Set(at.tops).size, `one row at ${String(width)} px`).toBe(1)
    const third = (at.row.right - at.row.left) / 3
    at.centres.forEach((c, i) => {
      expect(Math.abs(c - (at.row.left + third * (i + 0.5)))).toBeLessThanOrEqual(1)
    })
    expect(Math.abs(at.charts.left - at.row.left)).toBeLessThanOrEqual(1)
    expect(Math.abs(at.charts.right - at.row.right)).toBeLessThanOrEqual(1)
    expect(at.charts.beside).toBe(width === PANE.width)
  }
})
