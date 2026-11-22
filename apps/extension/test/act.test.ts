// An act in the extension (ADR-0054), with a fake `chrome` whose tabs hold real pages (jsdom).
// Each page function runs as the browser runs it: its text alone, inside the tab's page, so a
// function that leaned on anything outside itself would fail here. The runner works only in the
// tab it opened, step by step, within its caps; every refusal holds whatever core sends; a
// handed-over tab comes forward and is never touched again; `place` presses once, only a
// place-order control, only in a held tab. Synthetic hosts and invented products only.
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  ACT_SWITCHES_KEY,
  ACT_TABS_KEY,
  actingSites,
  actor,
  checkPlace,
  clickControl,
  HELD_KEY,
  HOLD_MS,
  LISTS,
  MAX_STEPS,
  PLACES_PER_DAY,
  pressPlace,
  probeAct,
  setActSwitch,
  typeInto,
  type ActChrome,
  type Outgoing,
} from '../src/act.ts'
import { readPage, setSwitch, type Gate } from '../src/draw.ts'
import { originOf } from '../src/fetch.ts'
import {
  manifestOf,
  MANIFEST_DESCRIPTION,
  OPTIONAL_PERMISSIONS,
  PERMISSIONS,
} from '../src/manifest.ts'
import { ACT_LABEL, hostPage, type View } from '../src/page.ts'

const HOST = 'shop.example.com'
const at = (path: string) => `https://${HOST}${path}`
/** The owner's own tab, which no act may touch. */
const OWNER_TAB = 7

const PAGES: Record<string, string> = {
  [at('/add?item=1')]:
    `<form action="/cart/add"><input type="submit" name="add" value="Continue"></form>`,
  [at('/cart')]: `<div id="cart"><span class="item">Zorbulon lamp</span>
    <input type="submit" name="proceed" value="Proceed to checkout"></div>`,
  [at('/checkout')]: `<div id="review"><span class="total">$12.34</span>
    <span class="card">ending in 4242</span>
    <form action="/checkout/place"><input type="submit" id="placeOrder" name="placeYourOrder1" value="Place your order"></form>
    <button id="buy-now">Buy now</button>
    <a class="change" href="/a/addresses">Change</a>
    <button id="plain">Continue</button>
    <div class="portal-never"><button id="inner">Continue</button></div>
    <input id="note" name="giftMessage" type="text">
    <input id="cc" name="cardnumber" autocomplete="cc-number" type="text">
  </div>`,
  [at('/pw')]: `<input id="user" type="text"><input id="pw" name="field" type="password">`,
  [at('/plain')]: `<input id="q" name="q" type="search"><button id="go">Go</button>`,
  [at('/thanks')]: `<h1>Order placed</h1>`,
  [at('/ap/signin')]: `<form name="signIn"><input type="email"><input type="password"></form>`,
  ['https://elsewhere.example.net/']: `<p>Elsewhere</p>`,
}

/** Where a click on a selector leads. */
const CLICKS: Record<string, string> = {
  'input[name=add]': at('/cart'),
  'input[name=proceed]': at('/checkout'),
  '#placeOrder': at('/thanks'),
  '#go': at('/plain'),
}

interface Tab {
  url: string
  dom: JSDOM
  active: boolean
}

function fakeChrome(play: { allowed?: boolean; clicks?: Record<string, string> } = {}) {
  const store = (m: Map<string, unknown>): ChromeStorageArea => ({
    get: (k) => Promise.resolve(m.has(k) ? { [k]: m.get(k) } : {}),
    set: (items) => {
      for (const [k, v] of Object.entries(items)) m.set(k, v)
      return Promise.resolve()
    },
  })
  const local = new Map<string, unknown>()
  const session = new Map<string, unknown>()
  const origins = new Set(play.allowed === false ? [] : [originOf(HOST)])
  let scripting = true
  const clicks = play.clicks ?? CLICKS
  const page = (url: string) => {
    const dom = new JSDOM(`<html><body>${PAGES[url] ?? ''}</body></html>`, {
      url,
      runScripts: 'outside-only',
    })
    // jsdom has no navigation timing: readPage then answers 200.
    Object.defineProperty(dom.window.performance, 'getEntriesByType', { value: () => [] })
    return dom
  }
  const tabs = new Map<number, Tab>([
    [OWNER_TAB, { url: at('/cart'), dom: page(at('/cart')), active: true }],
  ])
  const created: number[] = []
  const removed: number[] = []
  const focused: number[] = []
  const injected: { tabId: number; frameIds: number[]; world: string; func: unknown }[] = []
  let next = 100
  const go = (tab: Tab, url: string) => {
    tab.url = url
    tab.dom = page(url)
  }
  const api: ChromeScripting = {
    executeScript: (inj) => {
      const func = inj.func as (...a: unknown[]) => unknown
      injected.push({ ...inj.target, world: inj.world, func })
      const tab = tabs.get(inj.target.tabId)
      if (tab === undefined) return Promise.reject(new Error('No tab with id'))
      // The browser runs the function's text in the page, not its closure.
      const code = `(${func.toString()})(...${JSON.stringify(inj.args)})`
      const result = JSON.parse(JSON.stringify(tab.dom.window.eval(code))) as unknown
      const outcome = (result as { outcome?: unknown } | null)?.outcome
      const selector = inj.args[0]
      if (
        (func === clickControl || func === pressPlace) &&
        outcome === 'clicked' &&
        typeof selector === 'string' &&
        clicks[selector] !== undefined
      ) {
        go(tab, clicks[selector])
      }
      return Promise.resolve([{ frameId: 0, result }] as never)
    },
  }
  const c: ActChrome = {
    permissions: {
      contains: (p) =>
        Promise.resolve(
          p.permissions !== undefined ? scripting : (p.origins ?? []).every((o) => origins.has(o)),
        ),
      remove: (p) => {
        if (p.permissions?.includes('scripting') === true) scripting = false
        return Promise.resolve(true)
      },
    },
    storage: { local: store(local), session: store(session) },
    tabs: {
      create: ({ url, active }) => {
        const id = next++
        created.push(id)
        tabs.set(id, { url, dom: page(url), active })
        return Promise.resolve({ id, windowId: 1 })
      },
      get: (id) => {
        const t = tabs.get(id)
        if (t === undefined) return Promise.reject(new Error('No tab with id'))
        // A tab's address shows only on a site the owner allowed.
        const shown = origins.has(originOf(new URL(t.url).hostname)) ? t.url : undefined
        return Promise.resolve({
          id,
          windowId: 1,
          status: 'complete',
          ...(shown === undefined ? {} : { url: shown }),
        })
      },
      update: (id, p) => {
        const t = tabs.get(id)
        if (t === undefined) return Promise.reject(new Error('No tab with id'))
        if (p.url !== undefined) go(t, p.url)
        if (p.active === true) t.active = true
        return Promise.resolve({ id, windowId: 1 })
      },
      remove: (id) => {
        removed.push(id)
        tabs.delete(id)
        return Promise.resolve()
      },
    },
    windows: {
      update: (id) => {
        focused.push(id)
        return Promise.resolve({})
      },
    },
    get scripting() {
      return scripting ? api : undefined
    },
  }
  let clock = Date.parse('2026-01-01T09:00:00.000Z')
  let paused = false
  const gate: Gate = { busy: false }
  let tickets = 0
  const runner = actor(c, {
    declared: [HOST],
    drawn: () => Promise.resolve([HOST]),
    paused: () => paused,
    gate,
    now: () => clock,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    ticket: () => `ticket-${String(++tickets)}`,
    dayOf: () => '2026-01-01',
  })
  return {
    c,
    runner,
    tabs,
    created,
    removed,
    focused,
    injected,
    session,
    local,
    gate,
    pause: (on: boolean) => {
      paused = on
    },
    tick: (ms: number) => {
      clock += ms
    },
  }
}

/** A fake whose act switch is on for the site. */
async function switchedOn(play: Parameters<typeof fakeChrome>[0] = {}) {
  const f = fakeChrome(play)
  await setSwitch(f.c, [HOST], HOST, true)
  await setActSwitch(f.c, [HOST], [HOST], HOST, true)
  return f
}

const cartAct = (extra: object = {}) => ({
  type: 'act',
  id: 'a1',
  steps: [
    { kind: 'open', url: at('/add?item=1') },
    { kind: 'click', selector: 'input[name=add]' },
    { kind: 'wait', selector: '#cart' },
    { kind: 'click', selector: 'input[name=proceed]' },
    { kind: 'wait', selector: '#review' },
    { kind: 'read' },
  ],
  never: ['.portal-never'],
  end: 'hold',
  onStop: 'hand-over',
  ...extra,
})

const actedOf = (out: Outgoing[] | null) => out?.find((o) => o.type === 'acted')

describe('an act in the extension', () => {
  it('ships off: no site acts until the owner turns it on, and only while drawn reading is on', async () => {
    const f = fakeChrome()
    expect(await actingSites(f.c, [HOST], [HOST])).toEqual([])
    expect(actedOf(await f.runner.answer(cartAct()))).toMatchObject({ code: 'act-not-granted' })
    // Not while drawn reading is off for the site.
    await setActSwitch(f.c, [HOST], [], HOST, true)
    expect(await actingSites(f.c, [HOST], [HOST])).toEqual([])
    await setActSwitch(f.c, [HOST], [HOST], HOST, true)
    expect(await actingSites(f.c, [HOST], [HOST])).toEqual([HOST])
    expect(await actingSites(f.c, [HOST], [])).toEqual([])
    expect(f.created).toEqual([])
  })

  it('runs each kind of step in order in its own tab, and holds it under a ticket', async () => {
    const f = await switchedOn()
    const out = await f.runner.answer(cartAct())
    expect(out?.[0]).toEqual({
      type: 'acted',
      id: 'a1',
      ran: 6,
      end: 'held',
      ticket: 'ticket-1',
      code: null,
      page: true,
    })
    expect(out?.[1]).toMatchObject({ type: 'page', id: 'a1', url: at('/checkout') })
    expect((out?.[1] as { html: string }).html).toContain('$12.34')
    expect(f.created).toHaveLength(1)
    const own = f.created[0]
    for (const i of f.injected) {
      expect(i).toMatchObject({ tabId: own, frameIds: [0], world: 'ISOLATED' })
      expect([probeAct, clickControl, typeInto, readPage]).toContain(i.func)
    }
    // The owner's tab was never touched; the held tab is still open, in the background.
    expect(f.tabs.get(OWNER_TAB)?.url).toBe(at('/cart'))
    expect(f.removed).toEqual([])
    expect(f.tabs.get(own ?? -1)?.active).toBe(false)
    expect(f.session.get(HELD_KEY)).toMatchObject([{ tabId: own, ticket: 'ticket-1' }])
  })

  it('types into a plain field and closes its tab', async () => {
    const f = await switchedOn()
    const out = await f.runner.answer({
      type: 'act',
      id: 't1',
      steps: [
        { kind: 'open', url: at('/plain') },
        { kind: 'type', selector: '#q', text: 'zorbulon lamp' },
        { kind: 'click', selector: '#go' },
      ],
      end: 'close',
    })
    expect(actedOf(out)).toMatchObject({ ran: 3, end: 'closed', code: null })
    expect(f.removed).toEqual(f.created)
    expect(f.session.get(ACT_TABS_KEY)).toEqual([])
  })

  it('refuses a bad act before opening anything: too many steps, no open first, another site', async () => {
    const f = await switchedOn()
    const open = { kind: 'open', url: at('/plain') }
    const cases: object[] = [
      { steps: [] },
      { steps: Array.from({ length: MAX_STEPS + 1 }, () => open) },
      { steps: [{ kind: 'wait', selector: '#q' }] },
      { steps: [open, { kind: 'open', url: 'https://elsewhere.example.net/' }] },
      { steps: [{ kind: 'open', url: `http://${HOST}/plain` }] },
      { steps: [open, { kind: 'read' }, { kind: 'wait', selector: '#q' }] },
      { steps: [open, { kind: 'type', selector: '#q', text: 'x'.repeat(201) }] },
      { steps: [open, { kind: 'eval', code: 'alert(1)' }] },
      { steps: [open], end: 'somewhere' },
      // An open never goes where a click may not: a sign-in or a payment page.
      { steps: [{ kind: 'open', url: at('/ap/signin') }] },
      { steps: [{ kind: 'open', url: at('/cpe/yourpayments/wallet') }] },
    ]
    for (const ask of cases) {
      const out = await f.runner.answer({ type: 'act', id: 'b', ...ask })
      expect(actedOf(out), JSON.stringify(ask)).toMatchObject({ code: 'bad-step', ran: 0 })
    }
    expect(f.created).toEqual([])
  })

  it('refuses a site not allowed, not switched on, or while paused, opening nothing', async () => {
    const notAllowed = await switchedOn({ allowed: false })
    expect(actedOf(await notAllowed.runner.answer(cartAct()))).toMatchObject({
      code: 'host-not-allowed',
    })
    const off = fakeChrome()
    await setSwitch(off.c, [HOST], HOST, true)
    expect(actedOf(await off.runner.answer(cartAct()))).toMatchObject({ code: 'act-not-granted' })
    const paused = await switchedOn()
    paused.pause(true)
    expect(actedOf(await paused.runner.answer(cartAct()))).toMatchObject({ code: 'paused' })
    for (const f of [notAllowed, off, paused]) expect(f.created).toEqual([])
  })

  it('stops when the tab leaves the site, or a sign-in shows, and hands it over as it is', async () => {
    const away = await switchedOn({ clicks: { '#go': 'https://elsewhere.example.net/' } })
    const left = await away.runner.answer({
      type: 'act',
      id: 'l',
      steps: [
        { kind: 'open', url: at('/plain') },
        { kind: 'click', selector: '#go' },
        { kind: 'wait', selector: '#q' },
      ],
      onStop: 'hand-over',
    })
    expect(actedOf(left)).toMatchObject({ code: 'left-host', ran: 1, end: 'handed-over' })

    const signIn = await switchedOn()
    const out = await signIn.runner.answer({
      type: 'act',
      id: 's',
      steps: [{ kind: 'open', url: at('/pw') }, { kind: 'read' }],
    })
    expect(actedOf(out)).toMatchObject({
      code: 'needs-sign-in',
      ran: 0,
      end: 'closed',
      page: false,
    })
    expect(signIn.removed).toEqual(signIn.created)
  })

  it('never types into a password or card field, and never clicks a buy control', async () => {
    const tries: [object, string][] = [
      [{ kind: 'type', selector: '#cc', text: '4242' }, 'refused-field'],
      [{ kind: 'type', selector: '#user', text: 'someone' }, 'needs-sign-in'],
      [{ kind: 'click', selector: '#placeOrder' }, 'buy-control'],
      [{ kind: 'click', selector: '#buy-now' }, 'buy-control'],
      [{ kind: 'click', selector: 'a.change' }, 'buy-control'],
      // The portal's own never list.
      [{ kind: 'click', selector: '#inner' }, 'buy-control'],
      [{ kind: 'click', selector: '#missing' }, 'control-not-found'],
    ]
    for (const [s, code] of tries) {
      const f = await switchedOn()
      // A page with a password field is a sign-in: nothing is typed there at all.
      const url = code === 'needs-sign-in' ? at('/pw') : at('/checkout')
      const out = await f.runner.answer({
        type: 'act',
        id: 'n',
        steps: [{ kind: 'open', url }, s],
        never: ['.portal-never'],
      })
      expect(actedOf(out), JSON.stringify(s)).toMatchObject({
        code,
        ran: code === 'needs-sign-in' ? 0 : 1,
      })
      expect(f.tabs.get(f.created[0] ?? -1)).toBeUndefined()
    }
    // A plain control on the same page is clicked.
    const f = await switchedOn()
    const out = await f.runner.answer({
      type: 'act',
      id: 'p',
      steps: [
        { kind: 'open', url: at('/checkout') },
        { kind: 'click', selector: '#plain' },
      ],
    })
    expect(actedOf(out)).toMatchObject({ code: null, ran: 2 })
  })

  it('hands a tab over to the front, never touches it again, and the sweep keeps it', async () => {
    const f = await switchedOn()
    const out = await f.runner.answer({
      type: 'act',
      id: 'h',
      steps: [{ kind: 'open', url: at('/plain') }],
      end: 'hand-over',
    })
    expect(actedOf(out)).toMatchObject({ end: 'handed-over', code: null })
    const own = f.created[0] ?? -1
    expect(f.tabs.get(own)?.active).toBe(true)
    expect(f.focused).toEqual([1])
    expect(f.session.get(ACT_TABS_KEY)).toEqual([])
    const touched = f.injected.length
    await f.runner.sweep()
    await f.runner.expire()
    expect(f.tabs.has(own)).toBe(true)
    expect(f.removed).toEqual([])
    expect(f.injected).toHaveLength(touched)
  })

  it('closes what a worker that died mid-act left, and a hold past its 15 minutes', async () => {
    const f = await switchedOn()
    f.tabs.set(55, { url: at('/cart'), dom: new JSDOM(''), active: false })
    await f.c.storage.session.set({ [ACT_TABS_KEY]: [55] })
    await f.runner.sweep()
    expect(f.removed).toEqual([55])
    expect(f.tabs.has(OWNER_TAB)).toBe(true)

    const g = await switchedOn()
    await g.runner.answer(cartAct())
    g.tick(HOLD_MS + 1)
    await g.runner.expire()
    expect(g.removed).toEqual(g.created)
    expect(await g.runner.held()).toEqual([])
  })

  it('places once, only in the held tab, only a place-order control, only while the page holds', async () => {
    const f = await switchedOn()
    await f.runner.answer(cartAct())
    const own = f.created[0] ?? -1
    const expect4242 = [{ selector: '.card', text: 'ending in 4242' }]
    const place = (extra: object) => ({
      type: 'place',
      id: 'p1',
      ticket: 'ticket-1',
      control: '#placeOrder',
      expect: [{ selector: '.total', text: '$12.34' }, ...expect4242],
      ...extra,
    })
    // Not another ticket, not another control, not a page that changed.
    expect(actedOf(await f.runner.answer(place({ ticket: 'ticket-9' })))).toMatchObject({
      code: 'not-held',
    })
    expect(actedOf(await f.runner.answer(place({ control: '#plain' })))).toMatchObject({
      code: 'not-a-place-control',
      end: 'held',
    })
    expect(
      actedOf(await f.runner.answer(place({ expect: [{ selector: '.total', text: '$99.00' }] }))),
    ).toMatchObject({ code: 'changed', end: 'held' })
    expect(f.tabs.get(own)?.url).toBe(at('/checkout'))

    const out = await f.runner.answer(place({}))
    expect(actedOf(out)).toMatchObject({ code: null, ran: 1, end: 'handed-over', page: true })
    expect(out?.[1]).toMatchObject({ type: 'page', url: at('/thanks') })
    expect(f.tabs.get(own)?.active).toBe(true)
    // The ticket is spent: a second press presses nothing.
    expect(actedOf(await f.runner.answer(place({})))).toMatchObject({ code: 'not-held' })
    expect(f.local.get('placedToday')).toEqual({ day: '2026-01-01', n: 1 })
  })

  it('places at most 3 a day, whatever core sends', async () => {
    const f = await switchedOn()
    await f.c.storage.local.set({ placedToday: { day: '2026-01-01', n: PLACES_PER_DAY } })
    await f.runner.answer(cartAct())
    const out = await f.runner.answer({
      type: 'place',
      id: 'p',
      ticket: 'ticket-1',
      control: '#placeOrder',
      expect: [],
    })
    expect(actedOf(out)).toMatchObject({ code: 'place-limit', end: 'held' })
    expect(f.tabs.get(f.created[0] ?? -1)?.url).toBe(at('/checkout'))
  })

  it('releases a held tab to the owner (Edit) or closes it (Cancel)', async () => {
    const edit = await switchedOn()
    await edit.runner.answer(cartAct())
    const r = await edit.runner.answer({
      type: 'release',
      id: 'r',
      ticket: 'ticket-1',
      how: 'hand-over',
    })
    expect(actedOf(r)).toMatchObject({ end: 'handed-over', code: null })
    expect(edit.tabs.get(edit.created[0] ?? -1)?.active).toBe(true)

    const cancel = await switchedOn()
    await cancel.runner.answer(cartAct())
    const c = await cancel.runner.answer({
      type: 'release',
      id: 'c',
      ticket: 'ticket-1',
      how: 'close',
    })
    expect(actedOf(c)).toMatchObject({ end: 'closed' })
    expect(cancel.removed).toEqual(cancel.created)
    expect(
      actedOf(
        await cancel.runner.answer({ type: 'release', id: 'x', ticket: 'ticket-1', how: 'close' }),
      ),
    ).toMatchObject({ code: 'not-held' })
  })

  it('turning the switch off, or drawn reading off, ends acting there', async () => {
    const f = await switchedOn()
    await setActSwitch(f.c, [HOST], [HOST], HOST, false)
    expect(f.local.get(ACT_SWITCHES_KEY)).toEqual([])
    expect(actedOf(await f.runner.answer(cartAct()))).toMatchObject({ code: 'act-not-granted' })
  })
})

describe('the page functions, on their own', () => {
  const run = <T>(html: string, url: string, f: (...a: never[]) => T, ...args: unknown[]): T => {
    const dom = new JSDOM(`<html><body>${html}</body></html>`, { url, runScripts: 'outside-only' })
    return JSON.parse(
      JSON.stringify(dom.window.eval(`(${f.toString()})(...${JSON.stringify(args)})`)),
    ) as T
  }

  it('know a buy control by its words, its id, its form and the store languages', () => {
    const buy = [
      '<button>Place your order</button>',
      '<input type="submit" value="Buy Now">',
      '<button id="turbo-checkout-pyo-button">Go</button>',
      '<form action="/gp/buy/spc/handlers/static-submit-decoupled.html"><button>Go</button></form>',
      '<button>Jetzt kaufen</button>',
      // A word place itself would press is never an act's to click (amazon.nl).
      '<button>Bestellen</button>',
      '<button>Try Prime free</button>',
      '<a href="/cpe/yourpayments/wallet">Wallet</a>',
      '<button>Use this payment method</button>',
    ]
    for (const html of buy) {
      expect(run(html, at('/x'), clickControl, 'button, input, a', [], LISTS), html).toMatchObject({
        outcome: 'buy-control',
      })
    }
    for (const html of [
      '<button>Proceed to checkout</button>',
      '<input type="submit" value="Add to Cart">',
    ]) {
      expect(run(html, at('/x'), clickControl, 'button, input', [], LISTS), html).toMatchObject({
        outcome: 'clicked',
      })
    }
  })

  it('know a place-order control as the only one place presses', () => {
    const page =
      '<input type="submit" name="placeYourOrder1" value="Place your order"><button id="b">Buy now</button>'
    expect(run(page, at('/x'), checkPlace, 'input', [], LISTS)).toMatchObject({ outcome: 'ok' })
    // The portal's parser joins text runs with a space; the check takes spaces out on both sides.
    const split =
      page + '<p class="t"><span>$</span><span>12.34</span><script>var shown = 1</script></p>'
    expect(
      run(split, at('/x'), checkPlace, 'input', [{ selector: '.t', text: '$ 12.34' }], LISTS),
    ).toMatchObject({ outcome: 'ok' })
    expect(
      run(split, at('/x'), checkPlace, 'input', [{ selector: '.t', text: '$ 12.35' }], LISTS),
    ).toMatchObject({ outcome: 'changed' })
    expect(run(page, at('/x'), checkPlace, '#b', [], LISTS)).toMatchObject({
      outcome: 'not-a-place-control',
    })
    expect(
      run('<span id="s">Place your order</span>', at('/x'), pressPlace, '#s', LISTS),
    ).toMatchObject({
      outcome: 'not-a-place-control',
    })
  })
})

describe('the third switch on the extension pages, and its manifest', () => {
  const view = (row: object): View => ({
    connected: true,
    paused: false,
    hosts: [
      {
        host: HOST,
        allowed: true,
        lastFetchedAt: null,
        drawnDeclared: true,
        drawnOn: true,
        actDeclared: true,
        actOn: false,
        ...row,
      },
    ],
  })

  it('shows off as shipped under the drawn switch, usable only while drawn reading is on', () => {
    const page = hostPage(view({}), HOST)
    expect(page).toMatchObject({
      kind: 'allowed',
      act: { on: false, label: ACT_LABEL, usable: true },
    })
    expect(hostPage(view({ drawnOn: false }), HOST)).toMatchObject({
      act: { usable: false, note: expect.any(String) as unknown },
    })
    expect(hostPage(view({ actDeclared: false }), HOST)).toMatchObject({ act: null })
    expect(hostPage(view({ actOn: true }), HOST)).toMatchObject({ act: { on: true } })
  })

  it('asks for no new permission, and no longer says read-only', () => {
    const m = manifestOf({ version: '0.4.0', key: 'example', hosts: [HOST], drawnHosts: [HOST] })
    expect(m.permissions).toEqual([...PERMISSIONS])
    expect(m.optional_permissions).toEqual([...OPTIONAL_PERMISSIONS])
    expect(m.description).toBe(MANIFEST_DESCRIPTION)
    expect(m.description).not.toMatch(/read-only/i)
    expect(m.description.length).toBeLessThanOrEqual(132)
  })
})
