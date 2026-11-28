// An act in the extension (ADR-0054, ADR-0079), with a fake browser whose tabs hold real pages
// (jsdom, test/fake-browser.ts). The runner works only in the tab it opened, step by step, within
// its caps; every refusal holds whatever core sends; a handed-over tab comes forward and is never
// touched again; `place` presses once, only a place-order control, only in a held tab. With
// nobody at the PC: with no window open the act opens its own, unfocused and minimized, and
// reuses it; no act focuses a window or makes a tab active; a wait counts real time when timers
// are throttled; the press runs in the page's main world on the one element the isolated world
// chose. Synthetic hosts and invented products only.
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  ACT_SWITCHES_KEY,
  ACT_TABS_KEY,
  ACT_TIMEOUT_MS,
  actingSites,
  actor,
  afterPress,
  checkPlace,
  checkSteps,
  HELD_KEY,
  HOLD_MS,
  LISTS,
  MAX_OR,
  MAX_PACE_MS,
  MAX_STEPS,
  PLACES_PER_DAY,
  PRESS_MARK,
  pressMarked,
  pressPlace,
  probeAct,
  setActSwitch,
  typeInto,
  WAIT_MS,
  type Outgoing,
} from '../src/act.ts'
import { readPage, setSwitch } from '../src/draw.ts'
import {
  manifestOf,
  MANIFEST_DESCRIPTION,
  OPTIONAL_PERMISSIONS,
  PERMISSIONS,
} from '../src/manifest.ts'
import { ACT_LABEL, ACT_SENTENCE, hostPage, type View } from '../src/page.ts'
import { HOLDER_URL, OWN_WINDOW_KEY, type OwnWindow } from '../src/window.ts'
import { fakeBrowser, focusing, OWNER_TAB, OWNER_WINDOW, type FakeOptions } from './fake-browser.ts'

const HOST = 'shop.example.com'
const at = (path: string) => `https://${HOST}${path}`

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
  [at('/shy')]: `<div style="display:none"><button id="folded">Add</button></div>
    <div hidden><button id="hid">Add</button></div>
    <p id="ghost" style="visibility:hidden">Added</p>
    <button id="shown">Add</button>`,
  [at('/two')]: `<div style="display:none"><button id="fresh-folded">Add</button></div>
    <button id="fresh-shown">Add</button>`,
  ['https://elsewhere.example.net/']: `<p>Elsewhere</p>`,
}

/** Where a press on an element leads, by the selector it matches. */
const CLICKS: Record<string, string> = {
  'input[name=add]': at('/cart'),
  'input[name=proceed]': at('/checkout'),
  '#placeOrder': at('/thanks'),
  '#go': at('/plain'),
}

const routeBy =
  (clicks: Record<string, string>): NonNullable<FakeOptions['route']> =>
  (_p, target) => {
    for (const [selector, to] of Object.entries(clicks)) if (target.matches(selector)) return to
    return null
  }

function fake(play: Partial<FakeOptions> & { clicks?: Record<string, string> } = {}) {
  return fakeBrowser({
    host: HOST,
    page: (url) => PAGES[url],
    route: routeBy(play.clicks ?? CLICKS),
    ...play,
  })
}

/** A fake whose act switch is on for the site. */
async function switchedOn(play: Parameters<typeof fake>[0] = {}) {
  const f = fake(play)
  await f.switchOn()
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
    const f = fake()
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
      expect(i).toMatchObject({ tabId: own, frameIds: [0] })
      expect([probeAct, typeInto, readPage, pressMarked, afterPress]).toContain(i.func)
      // Only the press runs in the page's main world.
      expect(i.world).toBe(i.func === pressMarked ? 'MAIN' : 'ISOLATED')
    }
    // The owner's tab was never touched; the held tab is still open, in the background.
    expect(f.tabs.get(OWNER_TAB)?.url).toBe(at('/'))
    expect(f.tabs.get(OWNER_TAB)?.active).toBe(true)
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
    const click = { kind: 'click', selector: '#go' }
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
      // ADR-0079's fields, and nothing else.
      { steps: [open, { ...click, script: 'x' }] },
      { steps: [open, { ...click, unseen: false }] },
      { steps: [open, { kind: 'type', selector: '#q', text: 'x', unseen: true }] },
      { steps: [open, { ...click, or: [] }] },
      { steps: [open, { ...click, or: Array.from({ length: MAX_OR + 1 }, () => '#go') }] },
      { steps: [open, { ...click, or: ['#go', ''] }] },
      { steps: [open, { ...click, expect: 'x'.repeat(201) }] },
      { steps: [open, { ...click, expect: ['#done'] }] },
      { steps: [open, { kind: 'wait', selector: '#q', expect: '#q' }] },
      { steps: [open], pace: -1 },
      { steps: [open], pace: MAX_PACE_MS + 1 },
      { steps: [open], pace: 2.5 },
      { steps: [open], pace: '2500' },
    ]
    for (const ask of cases) {
      const out = await f.runner.answer({ type: 'act', id: 'b', ...ask })
      expect(actedOf(out), JSON.stringify(ask)).toMatchObject({ code: 'bad-step', ran: 0 })
    }
    expect(f.created).toEqual([])
    // The contract's shapes are taken.
    expect(
      checkSteps([
        open,
        { kind: 'wait', selector: '#q', unseen: true },
        { ...click, or: ['#q', '#go'], expect: '#done, .ok', unseen: true },
      ])?.steps[2],
    ).toEqual({
      kind: 'click',
      selector: '#go',
      or: ['#q', '#go'],
      expect: '#done, .ok',
      unseen: true,
    })
  })

  it('refuses a site not allowed, not switched on, or while paused, opening nothing', async () => {
    const notAllowed = await switchedOn({ allowed: false })
    expect(actedOf(await notAllowed.runner.answer(cartAct()))).toMatchObject({
      code: 'host-not-allowed',
    })
    const off = fake()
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
      // A fallback never reaches past a refusal: every one seen refused.
      [{ kind: 'click', selector: '#buy-now', or: ['#placeOrder', '#inner'] }, 'buy-control'],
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
      // Nothing was pressed, and nothing ran in the page's main world.
      expect(f.pressed, JSON.stringify(s)).toEqual([])
      expect(f.injected.filter((i) => i.world === 'MAIN')).toEqual([])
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
    expect(f.pressed.map((p) => p.id)).toEqual(['plain'])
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
    expect(f.calls.filter((x) => x.api === 'windows.update')).toEqual([
      { api: 'windows.update', args: [OWNER_WINDOW, { focused: true }] },
    ])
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
    f.tabs.set(55, {
      url: at('/cart'),
      dom: new JSDOM(''),
      active: false,
      windowId: OWNER_WINDOW,
      pending: null,
    })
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

describe('an act with nobody at the PC (ADR-0079)', () => {
  const fill = (id = 'u') => ({
    type: 'act',
    id,
    steps: [
      { kind: 'open', url: at('/plain') },
      { kind: 'wait', selector: '#go' },
      { kind: 'click', selector: '#go' },
    ],
    end: 'close',
    onStop: 'close',
  })

  it('with no window open, opens one of its own, unfocused and minimized, and runs', async () => {
    const f = await switchedOn({ noWindow: true })
    const out = await f.runner.answer(fill())
    expect(actedOf(out)).toMatchObject({ code: null, ran: 3 })
    const made = f.calls.filter((x) => x.api === 'windows.create')
    expect(made).toEqual([
      { api: 'windows.create', args: [{ url: HOLDER_URL, state: 'minimized' }] },
    ])
    const { windowId: own, holderId } = f.session.get(OWN_WINDOW_KEY) as OwnWindow
    expect(f.windows.get(own)).toEqual({ focused: false, state: 'minimized' })
    // Kept with its holder tab, the blank page that keeps it open between acts.
    expect(f.tabs.get(holderId)).toMatchObject({ url: HOLDER_URL, windowId: own })
    // The act's tab opened in that window, in the background, and was closed; the window stays.
    expect(f.calls.find((x) => x.api === 'tabs.create')?.args).toEqual([
      { url: at('/plain'), active: false, windowId: own },
    ])
    expect(f.removed).toEqual(f.created)
    expect(f.pressed.map((p) => p.id)).toEqual(['go'])
  })

  it('reuses that window for the next act, and a worker that starts again closes it', async () => {
    const f = await switchedOn({ noWindow: true })
    await f.runner.answer(fill('u1'))
    const own = (f.session.get(OWN_WINDOW_KEY) as OwnWindow).windowId
    // The owner opens a window meanwhile: the act still goes to its own.
    await f.c.windows.create({ url: at('/'), focused: true })
    const out = await f.runner.answer(fill('u2'))
    expect(actedOf(out)).toMatchObject({ code: null, ran: 3 })
    expect(f.calls.filter((x) => x.api === 'windows.create')).toHaveLength(2)
    expect(f.calls.filter((x) => x.api === 'tabs.create').map((x) => x.args)).toEqual([
      [{ url: at('/plain'), active: false, windowId: own }],
      [{ url: at('/plain'), active: false, windowId: own }],
    ])
    // The next worker's first act sweeps the window an earlier one opened.
    const next = actor(f.c, f.options())
    await next.sweep()
    expect(f.windows.has(own)).toBe(false)
    expect(f.session.get(OWN_WINDOW_KEY)).toBeNull()
  })

  it('never closes the owner’s tab: an own window the owner opened a tab in is theirs from then on', async () => {
    const f = await switchedOn({ noWindow: true })
    await f.runner.answer(fill('u1'))
    const { windowId: own, holderId } = f.session.get(OWN_WINDOW_KEY) as OwnWindow
    // The owner restores the act's window and opens a page there; an act's tab is left over too.
    const mine = await f.c.tabs.create({ url: at('/cart'), active: true, windowId: own })
    const leftover = await f.c.tabs.create({ url: at('/plain'), active: false, windowId: own })
    await f.c.storage.session.set({ [ACT_TABS_KEY]: [leftover.id] })
    // A worker that starts again closes only the extension's own tabs there.
    const next = actor(f.c, f.options())
    await next.sweep()
    expect(f.windows.has(own)).toBe(true)
    expect(f.tabs.has(mine.id ?? -1)).toBe(true)
    expect(f.tabs.has(holderId)).toBe(false)
    expect(f.tabs.has(leftover.id ?? -1)).toBe(false)
    expect(f.calls.filter((x) => x.api === 'windows.remove')).toEqual([])
    expect(f.session.get(OWN_WINDOW_KEY)).toBeNull()
    // The next act opens its tab in a new window of its own, never in the owner's.
    const out = await next.answer(fill('u2'))
    expect(actedOf(out)).toMatchObject({ code: null, ran: 3 })
    const made = (f.session.get(OWN_WINDOW_KEY) as OwnWindow).windowId
    expect(made).not.toBe(own)
    expect(f.windows.get(made)).toEqual({ focused: false, state: 'minimized' })
    expect(f.calls.filter((x) => x.api === 'tabs.create').at(-1)?.args).toEqual([
      { url: at('/plain'), active: false, windowId: made },
    ])
    // And a worker after that sweeps the new one, and still leaves the owner's.
    await actor(f.c, f.options()).sweep()
    expect(f.windows.has(made)).toBe(false)
    expect(f.windows.has(own)).toBe(true)
    expect(f.tabs.has(mine.id ?? -1)).toBe(true)
  })

  it('reuses no own window the owner opened a tab in, even with no restart between', async () => {
    const f = await switchedOn({ noWindow: true })
    await f.runner.answer(fill('u1'))
    const { windowId: own, holderId } = f.session.get(OWN_WINDOW_KEY) as OwnWindow
    const mine = await f.c.tabs.create({ url: at('/cart'), active: true, windowId: own })
    const out = await f.runner.answer(fill('u2'))
    expect(actedOf(out)).toMatchObject({ code: null, ran: 3 })
    // Its holder, the extension's own tab, is closed; the owner's window and tab are as they were.
    expect(f.tabs.has(holderId)).toBe(false)
    expect(f.tabs.get(mine.id ?? -1)).toMatchObject({ windowId: own, active: true })
    expect(f.tabs.get(mine.id ?? -1)?.url).toBe(at('/cart'))
    const made = (f.session.get(OWN_WINDOW_KEY) as OwnWindow).windowId
    expect(made).not.toBe(own)
    expect(
      f.calls
        .filter((x) => x.api === 'tabs.create')
        .filter((x) => {
          const p = x.args[0] as { windowId?: number; url: string }
          return p.windowId === own && p.url === at('/plain')
        }),
    ).toHaveLength(1)
  })

  it('never focuses a window or makes a tab active, in the owner’s window, its own, or on a stop', async () => {
    const inOwners = await switchedOn()
    await inOwners.runner.answer(fill())
    await inOwners.runner.answer(cartAct({ end: 'close', onStop: 'close' }))
    const inOwn = await switchedOn({ noWindow: true })
    await inOwn.runner.answer(fill())
    const stopped = await switchedOn()
    expect(
      actedOf(
        await stopped.runner.answer({
          ...fill(),
          steps: [
            { kind: 'open', url: at('/plain') },
            { kind: 'click', selector: '#missing' },
          ],
        }),
      ),
    ).toMatchObject({ code: 'control-not-found' })
    for (const f of [inOwners, inOwn, stopped]) {
      expect(f.calls.length).toBeGreaterThan(0)
      expect(focusing(f.calls)).toEqual([])
    }
    expect(inOwners.tabs.get(OWNER_TAB)?.active).toBe(true)
    expect(inOwners.windows.get(OWNER_WINDOW)).toEqual({ focused: true, state: 'normal' })
    // A hand-over is the portal's ask, and the one time a tab comes forward: its own minimized
    // window is shown for the owner, and is the owner's from then on.
    const handed = await switchedOn({ noWindow: true })
    await handed.runner.answer({ ...fill(), end: 'hand-over' })
    const own = handed.calls.find((x) => x.api === 'windows.create')
    expect(own).toBeDefined()
    expect(focusing(handed.calls)).toHaveLength(2)
    expect(handed.session.get(OWN_WINDOW_KEY)).toBeNull()
  })

  it('ends a wait inside its time when timers fire only once a second', async () => {
    // A control that never shows: control-not-found, at most one throttled tick past WAIT_MS.
    const f = await switchedOn({ throttle: true })
    const begin = f.clock()
    const out = await f.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/plain') },
        { kind: 'wait', selector: '#never' },
      ],
    })
    expect(actedOf(out)).toMatchObject({ code: 'control-not-found', ran: 1 })
    expect(f.clock() - begin).toBeGreaterThanOrEqual(WAIT_MS)
    expect(f.clock() - begin).toBeLessThanOrEqual(WAIT_MS + 1_000 + 1_000)
    // Real time, never turns: a throttled poll is a second, so far fewer looks than at 250 ms.
    const looks = f.injected.filter((i) => i.func === probeAct).length
    expect(looks).toBeLessThanOrEqual(WAIT_MS / 1_000 + 3)

    // Slow waits that would run past the act's own 90 seconds stop it there, inside core's 100.
    const slow = [1, 2, 3, 4, 5].map((n) => ({
      url: at('/plain'),
      at: n * 19_000,
      html: `<p id="l${String(n)}">Ready</p>`,
    }))
    const g = await switchedOn({ throttle: true, later: slow })
    const start = g.clock()
    const long = await g.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/plain') },
        ...slow.map((_, i) => ({ kind: 'wait', selector: `#l${String(i + 1)}` })),
      ],
    })
    expect(actedOf(long)).toMatchObject({ code: 'timeout', ran: 5 })
    expect(g.clock() - start).toBeGreaterThanOrEqual(ACT_TIMEOUT_MS)
    expect(g.clock() - start).toBeLessThanOrEqual(ACT_TIMEOUT_MS + 1_000)

    // A control the page draws 5 seconds in ends the wait then.
    const h = await switchedOn({
      throttle: true,
      later: [{ url: at('/plain'), at: 5_000, html: '<p id="late">Ready</p>' }],
    })
    const from = h.clock()
    const late = await h.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/plain') },
        { kind: 'wait', selector: '#late' },
      ],
    })
    expect(actedOf(late)).toMatchObject({ code: null, ran: 2 })
    expect(h.clock() - from).toBeLessThan(7_000)
  })

  it('presses from the main world only the element the isolated world chose, by its one mark', async () => {
    const f = await switchedOn()
    const out = await f.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/two') },
        { kind: 'click', selector: '#missing', or: ['#fresh-folded', '#fresh-shown'] },
      ],
    })
    expect(actedOf(out)).toMatchObject({ code: null, ran: 2 })
    // The isolated pick, then the main world's press with nothing but the mark, then the check.
    const press = f.injected.findIndex((i) => i.func === pressMarked)
    const order = f.injected.slice(press - 1, press + 2).map((i) => [i.func, i.world, i.args])
    expect(order[0]?.[0]).toBe(probeAct)
    expect((order[0]?.[2] as unknown[])[0]).toEqual(['#missing', '#fresh-folded', '#fresh-shown'])
    expect(order[0]?.[1]).toBe('ISOLATED')
    expect(order[1]).toEqual([pressMarked, 'MAIN', ['mark-1']])
    expect(order[2]).toEqual([afterPress, 'ISOLATED', ['mark-1']])
    // The one that can be seen, though a folded one came first in the list; the mark is gone.
    expect(f.pressed.map((p) => p.id)).toEqual(['fresh-shown'])
    const doc = f.tabs.get(f.created[0] ?? -1)?.dom.window.document
    expect(doc?.querySelectorAll(`[${PRESS_MARK}]`).length ?? 0).toBe(0)
  })

  it('a page that moves the mark onto a buy control gets no press there: the act stops', async () => {
    const f = await switchedOn({
      between: (doc) => {
        // A hostile page script, between the pick and the press.
        doc.querySelector(`[${PRESS_MARK}]`)?.removeAttribute(PRESS_MARK)
        doc.querySelector('#buy-now')?.setAttribute(PRESS_MARK, 'mark-1')
      },
    })
    const out = await f.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/checkout') },
        { kind: 'click', selector: '#plain' },
      ],
    })
    expect(actedOf(out)).toMatchObject({ code: 'buy-control', ran: 1 })
    expect(f.pressed).toEqual([])

    // A mark copied onto a second element: nothing is pressed at all.
    const g = await switchedOn({
      between: (doc) => {
        doc.querySelector('#note')?.setAttribute(PRESS_MARK, 'mark-1')
      },
    })
    const twice = await g.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/checkout') },
        { kind: 'click', selector: '#plain' },
      ],
    })
    expect(actedOf(twice)).toMatchObject({ code: 'control-not-found', ran: 1 })
    expect(g.pressed).toEqual([])
  })

  it('takes the pace before each later page, fixed and never random', async () => {
    const f = await switchedOn()
    const out = await f.runner.answer({
      ...fill(),
      steps: [
        { kind: 'open', url: at('/plain') },
        { kind: 'open', url: at('/plain') },
        { kind: 'open', url: at('/plain') },
      ],
      pace: 2_500,
    })
    expect(actedOf(out)).toMatchObject({ code: null, ran: 3 })
    expect(f.sleeps.filter((ms) => ms === 2_500)).toHaveLength(2)
  })
})

describe('the page functions, on their own', () => {
  const run = <T>(html: string, url: string, f: (...a: never[]) => T, ...args: unknown[]): T => {
    const dom = new JSDOM(`<html><body>${html}</body></html>`, { url, runScripts: 'outside-only' })
    return JSON.parse(
      JSON.stringify(dom.window.eval(`(${f.toString()})(...${JSON.stringify(args)})`)),
    ) as T
  }
  const pick = { unseen: false, never: [], mark: 'm' }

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
      expect(run(html, at('/x'), probeAct, ['button, input, a'], pick, LISTS), html).toMatchObject({
        outcome: 'buy-control',
      })
    }
    for (const html of [
      '<button>Proceed to checkout</button>',
      '<input type="submit" value="Add to Cart">',
    ]) {
      expect(run(html, at('/x'), probeAct, ['button, input'], pick, LISTS), html).toMatchObject({
        outcome: 'chosen',
      })
    }
  })

  it('see an element only when it can be seen: not hidden, not display none, not invisible', () => {
    const page = PAGES[at('/shy')] ?? ''
    const look = { unseen: false, never: [], mark: null }
    for (const id of ['#folded', '#hid', '#ghost']) {
      expect(run(page, at('/shy'), probeAct, [id], look, LISTS), id).toMatchObject({
        seen: false,
        matched: true,
      })
    }
    expect(run(page, at('/shy'), probeAct, ['#shown'], look, LISTS)).toMatchObject({ seen: true })
    // A pick takes one that can't be seen only with `unseen`, and only when none can be.
    expect(run(page, at('/shy'), probeAct, ['#folded'], pick, LISTS)).toMatchObject({
      outcome: 'not-found',
    })
    expect(
      run(page, at('/shy'), probeAct, ['#folded'], { ...pick, unseen: true }, LISTS),
    ).toMatchObject({ outcome: 'chosen' })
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
      act: { on: false, label: ACT_LABEL, usable: true, asked: null },
    })
    expect(hostPage(view({ drawnOn: false }), HOST)).toMatchObject({
      act: { usable: false, note: expect.any(String) as unknown },
    })
    expect(hostPage(view({ actDeclared: false }), HOST)).toMatchObject({ act: null })
    expect(hostPage(view({ actOn: true }), HOST)).toMatchObject({ act: { on: true } })
  })

  it('asks for no new permission, and no longer says read-only', () => {
    const m = manifestOf({ version: '0.5.0', key: 'example', hosts: [HOST], drawnHosts: [HOST] })
    expect(m.permissions).toEqual([...PERMISSIONS])
    expect(m.optional_permissions).toEqual([...OPTIONAL_PERMISSIONS])
    expect(m.description).toBe(MANIFEST_DESCRIPTION)
    expect(m.description).not.toMatch(/read-only/i)
    expect(m.description.length).toBeLessThanOrEqual(132)
  })

  it('says Silas may fill the cart while nobody is at the PC, and what is still never done', () => {
    expect(ACT_SENTENCE).toMatch(/nobody is at the PC/)
    expect(ACT_SENTENCE).toMatch(/minimized window of its own/)
    expect(ACT_SENTENCE).toMatch(/never types a password, code or card number/)
    expect(ACT_SENTENCE).toMatch(/never presses buy, place order or one-click/)
    expect(ACT_SENTENCE).toMatch(/only your own Buy now places an order/)
  })
})
