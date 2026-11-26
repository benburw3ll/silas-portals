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
// fills (ADR-0069 decision 6: the pane's width, and only more height). The rule only: no portal
// has an expectation of its own. A portal that waits on its set-up (core's state, #206) shows its
// steps, not its layout: it is measured and reported, not held. Portals that are off in the dev
// home (a network bridge, an outside account) aren't opened. With SILAS_E2E_SHOTS set, each body
// is captured in both places for a look.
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
const SKIP: Readonly<Record<string, string>> = {
  // Its body is being rebuilt on another branch.
  github: 'fixed in #1270 / after O38 merges',
  // Its body is being rebuilt on another branch.
  amazon: 'fixed in #1270 / after O38 merges',
  // Its wide layout is another builder's in this run.
  deals: 'fixed in #1270 / after O38 merges',
  // Photos arrive only through a door (a Telegram photo), and no action makes one, so the dev
  // home has none and the body shows its empty line: held once the fixtures can seed a photo.
  photos: 'no photo can be seeded in the e2e home yet',
}

const shots = process.env.SILAS_E2E_SHOTS

interface Sizes {
  compact: number
  wide: { width: number; height: number }
  tile: 1 | 2
}

interface Look {
  /** Share of the window's width between the leftmost and the rightmost thing drawn. */
  share: number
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
async function look(page: Page, id: string, place: 'grown' | 'pane'): Promise<Look> {
  // A new document each time: the page reads its hash once, as the shell loads it.
  await page.goto('about:blank')
  await page.goto(`/widget.html#/${id}?view=focus&place=${place}`)
  const where = page.locator(`[data-place="${place}"]`)
  await expect(where.locator('section h1').first()).toBeVisible()
  const seen: string[] = []
  let last: Look = { share: 0, over: 0, loading: true }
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
    await page.screenshot({ path: `${shots}/1271-${id}-${place}.png`, caret: 'initial' })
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
  if (!(box instanceof HTMLElement) || !(narrowest instanceof HTMLElement) || body === null) {
    return { share: 0, over: Infinity, loading: true }
  }
  const header = body.querySelector(':scope > header')
  let left = Infinity
  let right = -Infinity
  const add = (l: number, r: number) => {
    if (r - l < 1) return
    left = Math.min(left, l)
    right = Math.max(right, r)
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
    if (picture || controls.has(tag) || painted(s)) add(l, rr)
    // A chart or a picture counts whole; its parts add nothing.
    if (picture) return
    const innerL = clips ? l : clipL
    const innerR = clips ? rr : clipR
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '') {
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const t of range.getClientRects()) {
          if (t.width > 0 && t.height > 0) add(Math.max(t.left, innerL), Math.min(t.right, innerR))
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
  return {
    share: Math.round(share * 1000) / 1000,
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
    const own: string[] = []
    if (1 - grown.share > MOST_EMPTY) {
      own.push(
        `${id}: its wide layout uses ${String(used)}% of the ${String(wide.width)} px it asks for`,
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
      pane.over > 0 ? `yes, ${String(pane.over)} px` : 'no',
      grown.over > 0 ? `yes, ${String(grown.over)} px` : 'no',
      held ?? (own.length > 0 ? 'FAILS' : 'ok'),
    ])
    if (held === null) faults.push(...own)
  }
  const head = ['portal', 'wide asked', 'share used', 'pane overflow', 'wide overflow', '']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)))
  const line = (r: string[]) =>
    r
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd()
  console.log(['', line(head), ...rows.map(line), ''].join('\n'))
  expect(faults).toEqual([])
})
