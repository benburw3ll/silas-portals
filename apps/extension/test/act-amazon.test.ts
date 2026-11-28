// The extension's act engine over the Amazon portal's saved Fresh page shapes (#1336, rung 3), in
// jsdom: the act is exactly the one the portal sends (plugins/amazon/fixtures/acts/local-fill.json,
// which a plugin test holds equal to what localSteps() builds), so its steps, never list and pace
// are read from there and none of its selectors are written here. The fake store behind the pages
// counts every press: the Fresh add by where its form posts, and the buy box's main row.
//
// jsdom lays nothing out, so "can be seen" comes from style here (`hidden`, `display: none` from
// Amazon's `aok-hidden`, `visibility`); a real browser also needs a box (the rung-4 spec,
// e2e/act.spec.ts). The pages are hand-written shapes with invented products, never saved pages.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LISTS, pressMarked, probeAct, type Outgoing } from '../src/act.ts'
import { fakeBrowser } from './fake-browser.ts'

const fixtures = new URL('../../../plugins/amazon/fixtures/', import.meta.url)
const saved = (name: string) => readFileSync(new URL(`pages/${name}`, fixtures), 'utf8')

interface Fill {
  host: string
  units: string[]
  pace: number
  never: string[]
  steps: { kind: string; url?: string; selector?: string; or?: string[]; expect?: string }[]
}
const FILL = JSON.parse(readFileSync(new URL('acts/local-fill.json', fixtures), 'utf8')) as Fill
const HOST = FILL.host
const at = (path: string) => `https://${HOST}${path}`

const SHAPES = {
  open: saved('product-fresh-open.html'),
  folded: saved('product-fresh-folded.html'),
  nested: saved('product-fresh-nested.html'),
  renamed: saved('product-fresh-renamed.html'),
  signIn: saved('sign-in.html'),
  robot: saved('robot-check.html'),
}
const ADDED = saved('product-fresh-added.html')
type Shape = keyof typeof SHAPES

/** The fake store: the product pages in one shape, the confirmation (or none) after an add. */
function store(shape: Shape, opts: { confirms?: boolean; throttle?: boolean } = {}) {
  const cart = new Map<string, number>()
  let mainRow = 0
  const f = fakeBrowser({
    host: HOST,
    ...(opts.throttle === true ? { throttle: true } : {}),
    page: (url) => {
      const u = new URL(url)
      if (u.pathname.startsWith('/dp/')) return SHAPES[shape]
      if (u.pathname.startsWith('/cart/smart-wagon')) return ADDED
      return '<p>Example store</p>'
    },
    route: (p) => {
      if (p.id === 'add-to-cart-button' || p.form?.includes('/handle-buy-box/') === true) {
        mainRow += 1
        return null
      }
      if (p.form?.includes('/cart/add-to-cart/local-market/') !== true) return null
      const asin = new URL(p.url).pathname.split('/')[2] ?? ''
      cart.set(asin, (cart.get(asin) ?? 0) + 1)
      // The add's answer: the confirmation, or the product page again with none.
      return opts.confirms === false ? p.url : at(`/cart/smart-wagon?newItems=${asin}`)
    },
  })
  return { ...f, cart, mainRow: () => mainRow }
}

const fill = (extra: object = {}) => ({
  type: 'act',
  id: 'fresh',
  steps: FILL.steps,
  never: FILL.never,
  pace: FILL.pace,
  end: 'close',
  onStop: 'close',
  ...extra,
})

const actedOf = (out: Outgoing[] | null) => out?.find((o) => o.type === 'acted')

/** Each of the act's clicks, as the extension asked for it. */
const click = FILL.steps.find((s) => s.kind === 'click')
const wait = FILL.steps.find((s) => s.kind === 'wait')

describe('the Fresh add over the saved page shapes', () => {
  it('tells a control that can be seen from one folded away, on the saved pages', () => {
    const look = (shape: Shape) => {
      const dom = new JSDOM(SHAPES[shape], {
        url: at('/dp/B0EXFRESH1'),
        runScripts: 'outside-only',
      })
      // The page function's text alone, run in the page, as the browser runs it.
      const args = [[click?.selector], { unseen: false, never: [], mark: null }, LISTS]
      return dom.window.eval(`(${probeAct.toString()})(...${JSON.stringify(args)})`) as {
        seen: boolean
        matched: boolean
      }
    }
    expect(look('open')).toMatchObject({ seen: true, matched: true })
    expect(look('folded')).toMatchObject({ seen: false, matched: true })
  })

  it('fills 3 units of 2 products from the open Fresh row, each add confirmed', async () => {
    const f = store('open')
    await f.switchOn()
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: null, ran: FILL.steps.length, end: 'closed' })
    expect(Object.fromEntries(f.cart)).toEqual({ B0EXFRESH1: 2, B0EXFRESH2: 1 })
    expect(new Set(f.pressed.map((p) => p.id))).toEqual(new Set(['add-to-cart-button-grocery']))
    expect(f.mainRow()).toBe(0)
    // Each press ran in the page's main world, with nothing but its mark.
    const presses = f.injected.filter((i) => i.func === pressMarked)
    expect(presses.map((i) => [i.world, i.args])).toEqual([
      ['MAIN', ['mark-1']],
      ['MAIN', ['mark-2']],
      ['MAIN', ['mark-3']],
    ])
  })

  it('presses the folded Fresh row’s own control through `unseen`, and never the open main row', async () => {
    const f = store('folded')
    await f.switchOn()
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: null, ran: FILL.steps.length })
    expect(Object.fromEntries(f.cart)).toEqual({ B0EXFRESH1: 2, B0EXFRESH2: 1 })
    expect(f.pressed.map((p) => p.id)).toEqual(Array(3).fill('add-to-cart-button-grocery'))
    expect(f.mainRow()).toBe(0)
  })

  it('tries the controls in the portal’s order, not the page’s', async () => {
    const f = store('renamed')
    await f.switchOn()
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: null, ran: FILL.steps.length })
    // The form's own button, by where it posts (the first fallback), before the quick add that
    // comes first on the page and later in the list.
    expect(f.pressed.map((p) => p.id)).toEqual(Array(3).fill('alm-atc-button-v2'))
    const pick = f.injected.find(
      (i) => i.func === probeAct && (i.args[1] as { mark: unknown }).mark !== null,
    )
    expect(pick?.args[0]).toEqual([click?.selector, ...(click?.or ?? [])])
  })

  it('stops `not-confirmed` when no confirmation shows: a hidden alert template doesn’t count', async () => {
    const f = store('open', { confirms: false })
    await f.switchOn()
    const out = await f.runner.answer(fill())
    // The open and the wait ran; the click pressed once and saw nothing confirm it.
    expect(actedOf(out)).toMatchObject({ code: 'not-confirmed', ran: 2, end: 'closed' })
    expect(Object.fromEntries(f.cart)).toEqual({ B0EXFRESH1: 1 })
  })

  it('refuses the Fresh control nested inside form#addToCart as a buy control, pressing nothing', async () => {
    const f = store('nested')
    await f.switchOn()
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: 'buy-control', ran: 2 })
    expect(f.pressed).toEqual([])
    expect(f.injected.filter((i) => i.world === 'MAIN')).toEqual([])
  })

  it('never presses the main row, on any shape', async () => {
    for (const shape of ['open', 'folded', 'nested', 'renamed'] as const) {
      for (const confirms of [true, false]) {
        const f = store(shape, { confirms })
        await f.switchOn()
        await f.runner.answer(fill())
        expect(f.mainRow(), shape).toBe(0)
        expect(
          f.pressed.filter((p) => p.id === 'add-to-cart-button' || p.id === 'buy-now-button'),
          shape,
        ).toEqual([])
      }
    }
  })

  it('stops on a sign-in or a robot check, and hands the tab over when the act says so', async () => {
    for (const shape of ['signIn', 'robot'] as const) {
      const handed = store(shape)
      await handed.switchOn()
      const out = await handed.runner.answer(fill({ onStop: 'hand-over' }))
      expect(actedOf(out), shape).toMatchObject({
        code: 'needs-sign-in',
        ran: 0,
        end: 'handed-over',
      })
      const tab = handed.tabs.get(handed.created[0] ?? -1)
      expect(tab?.active, shape).toBe(true)
      expect(handed.pressed, shape).toEqual([])

      const closed = store(shape)
      await closed.switchOn()
      expect(actedOf(await closed.runner.answer(fill())), shape).toMatchObject({
        code: 'needs-sign-in',
        end: 'closed',
      })
      expect(closed.removed, shape).toEqual(closed.created)
    }
  })

  it('paces the items a fixed 2.5 seconds apart on a fake clock, the same every time', async () => {
    expect(FILL.pace).toBeGreaterThanOrEqual(2_000)
    expect(FILL.pace).toBeLessThanOrEqual(3_000)
    const runs: number[][] = []
    for (let i = 0; i < 2; i += 1) {
      const f = store('open')
      await f.switchOn()
      await f.runner.answer(fill())
      runs.push(f.sleeps)
      const opens = FILL.steps.filter((s) => s.kind === 'open').length
      expect(f.sleeps.filter((ms) => ms === FILL.pace)).toHaveLength(opens - 1)
    }
    expect(runs[1]).toEqual(runs[0])
  })

  it('waits for the add control as the portal asks: a folded one ends the wait', async () => {
    // The wait is for any of the store's add controls or its form, seen or folded away.
    expect(wait).toMatchObject({ unseen: true })
    const f = store('folded', { throttle: true })
    await f.switchOn()
    const begin = f.clock()
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: null })
    // No wait ran long: the folded control ended each at once, timers once a second or not.
    expect(f.clock() - begin).toBeLessThan(30_000)
  })
})
