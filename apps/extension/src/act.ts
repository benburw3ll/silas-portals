// An act (ADR-0054): what the extension does with core's `act`, `place` and `release` asks. For a
// site a portal declared for acting, the owner allowed, turned drawn reading on for and turned
// "Let Silas click and type on this site" on for (it ships off, and is on only while drawn
// reading is), the extension:
//   1. checks the ask's shape (at most MAX_STEPS steps of five kinds of data: open, wait, click,
//      type, read; the first one opens an https address on the site; a read only last) and the
//      site, the switches and pause, and refuses without opening anything;
//   2. opens the first address in a NEW background tab of its own. It never acts in a tab the
//      owner opened: it only ever touches the id `tabs.create` gave;
//   3. before every step checks again that the tab is there and on the site, that the switches
//      are on and the extension isn't paused, and that no sign-in or robot check shows; then runs
//      the step with one of this file's constant functions, on that tab id, main frame only, in
//      the ISOLATED world. Selectors and text from core are only arguments: no string from core
//      is ever run as code;
//   4. refuses, whatever core sends, to type into a password, one-time code or card field, or to
//      click a buy control, a payment method or address control, a gift card, a membership or a
//      sign-in (BUY: a list shipped here), or anything inside the portal's own `never` selectors;
//   5. ends as the ask says: the tab closed, handed to the owner (brought to the front, then never
//      touched again and never swept) or held for HOLD_MS under a random ticket. Its ids are kept
//      in `chrome.storage.session` until closed or handed over, and a worker that starts closes
//      any left over.
// `place` is the owner's Buy now (ADR-0054 point 7): in a held tab, under its ticket, it presses
// only a control PLACE knows as a place-order control, only while the page still shows what the
// portal's check saw, at most PLACES_PER_DAY a day by the extension's own count, once: the ticket
// is spent before the press. `release` hands a held tab over or closes it. Nothing typed is kept
// or logged. One act, place or drawn read at a time (the gate shared with draw.ts).
import { readPage, selectorOk, type DrawChrome, type Gate } from './draw.ts'
import { hostOf, MAX_PAGE_BYTES, originOf } from './fetch.ts'

/** The most steps one act may have. */
export const MAX_STEPS = 12
/** The whole act, from opening its tab to its last step, inside core's 100 seconds. */
export const ACT_TIMEOUT_MS = 90_000
/** How long one `wait` (or a click's control) is looked for before the act stops. */
export const WAIT_MS = 20_000
/** How long a click's page is given to load before the next step. */
export const SETTLE_MS = 500
/** The longest text one `type` step may type. */
export const MAX_TEXT_CHARS = 200
/** The most `never` selectors a portal may send with one act. */
export const MAX_NEVER = 20
/** The most `expect` texts a place may check. */
export const MAX_EXPECT = 4
/** How long a held tab waits for the owner's Buy now, Edit or Cancel. */
export const HOLD_MS = 15 * 60_000
/** How long the page a place press led to is given to come. */
export const PLACED_MS = 30_000
/** The most orders the extension places in one day, whatever core sends. */
export const PLACES_PER_DAY = 3
export const POLL_MS = 250

/** `chrome.storage.local`: the sites the owner let Silas click and type on. */
export const ACT_SWITCHES_KEY = 'actSites'
/** `chrome.storage.local`: how many places the extension made, and on which day. */
export const PLACED_KEY = 'placedToday'
/** `chrome.storage.session`: the ids of the tabs an act opened and hasn't closed or handed over. */
export const ACT_TABS_KEY = 'actTabs'
/** `chrome.storage.session`: the held tabs, with their ticket and since when. */
export const HELD_KEY = 'heldTabs'

/**
 * What never to click, by the control's and its form's words (case-insensitive patterns, sources
 * of RegExps the page functions build). A buy, place-order or one-click control; a payment method
 * or address control; a gift card; a membership or trial; a sign-in. The store languages Amazon
 * has. Matched anywhere in the control's text, value, label or title.
 */
export const BUY_WORDS: readonly string[] = [
  'place (your )?order',
  'buy now',
  'buy with',
  '1-click',
  'one-click',
  'pay now',
  'complete (your )?(purchase|order)',
  'confirm (your )?(purchase|order)',
  'submit (your )?order',
  'start (your )?(free )?trial',
  'free trial',
  'prime',
  'membership',
  'subscribe',
  'gift ?card',
  'redeem',
  'add (a )?(new )?(credit |debit )?(card|payment|address)',
  'change (the |your )?(payment|card|address)',
  'use this (payment|card|address)',
  '(deliver|ship) to this address',
  'sign[ -]?in',
  'sign[ -]?up',
  'log[ -]?in',
  'jetzt kaufen',
  'kaufen',
  'zahlungspflichtig',
  'bestellung (abschicken|aufgeben)',
  'acheter',
  'passer (votre |la )?commande',
  'valider (votre |la )?commande',
  'comprar',
  'realizar pedido',
  'finalizar (pedido|compra)',
  'acquista',
  "effettua l'ordine",
  'plaats (je |uw )?bestelling',
  'nu kopen',
  'kup teraz',
  'złóż zamówienie',
  'köp nu',
  'lägg beställning',
  'siparişi (onayla|tamamla)',
  'satın al',
  'bestellen',
  'ordina',
  'köp\\b',
  'شراء',
  'اشتر',
  'إتمام الطلب',
  '注文を確定',
  '今すぐ買う',
  '今すぐ購入',
]

/** What never to click, by the control's or its form's id and name. */
export const BUY_IDS: readonly string[] = [
  'place.?(your.?)?order',
  'submit.?order',
  'buy.?now',
  'one.?click',
  '1.?click',
  'turbo.?checkout',
  'pyo',
  'add.?(new.?)?(card|payment|address)',
  'gift.?card',
  'prime',
  'sign.?in',
  'pmts',
]

/** What never to click, by the form action or link it would follow. */
export const BUY_ACTIONS: readonly string[] = [
  'place.?order',
  'placeorder',
  'buy.?now',
  'one.?click',
  'turbo',
  '/spc/handlers/(static-)?submit',
  '/gp/buy/spc/handlers/.*(place|submit)',
  '/checkout/p/.*/(place|submit)',
  '/cpe/yourpayments',
  '/a/addresses',
  '/gp/css/account/address',
  '/gc/',
  '/amazonprime',
  '/prime',
  '/ap/',
]

/** The one control `place` may press: a place-order control, by its id or name. */
export const PLACE_IDS: readonly string[] = [
  '^place.?(your.?)?order',
  'place.?your.?order',
  'submit.?order.?button',
  'placeyourorder',
  'turbo.?checkout.?pyo',
]

/** The one control `place` may press, by its whole words (the control's text, value or label). */
export const PLACE_WORDS: readonly string[] = [
  'place (your )?order',
  'place order and pay',
  'jetzt kaufen',
  'zahlungspflichtig bestellen',
  'kaufen',
  'acheter',
  'passer (votre |la )?commande',
  'valider (votre |la )?commande',
  'comprar',
  'realizar pedido',
  'finalizar pedido',
  'acquista',
  "effettua l'ordine",
  'ordina',
  'plaats (je |uw )?bestelling',
  'bestellen',
  'złóż zamówienie',
  'kup teraz',
  'lägg beställning',
  'köp',
  'siparişi (onayla|tamamla)',
  '注文を確定する',
  'شراء',
]

/** Fields no act types into, by type, autocomplete, name, id, label or placeholder. */
export const SECRET_FIELDS: readonly string[] = [
  'pass',
  'pwd',
  'otp',
  'one.?time',
  'verification.?code',
  'security.?code',
  'auth.?code',
  'cvv',
  'cvc',
  'csc',
  'card.?num',
  'cc.?num',
  'cc-',
  'card.?holder',
  'expir',
  'iban',
  'account.?number',
  'routing',
  '\\bpin\\b',
]

/** Addresses and forms that mean a sign-in, a one-time code or a robot check. */
export const SIGN_IN: readonly string[] = [
  '/ap/signin',
  '/ap/mfa',
  '/ap/cvf',
  '/ap/challenge',
  '/ap/forgotpassword',
  'validatecaptcha',
  '/errors/validatecaptcha',
  'captcha',
]

/** The lists a page function is handed: the extension's own constants, never core's words. */
export interface Lists {
  buyWords: readonly string[]
  buyIds: readonly string[]
  buyActions: readonly string[]
  placeIds: readonly string[]
  placeWords: readonly string[]
  secret: readonly string[]
  signIn: readonly string[]
}

export const LISTS: Lists = Object.freeze({
  buyWords: BUY_WORDS,
  buyIds: BUY_IDS,
  buyActions: BUY_ACTIONS,
  placeIds: PLACE_IDS,
  placeWords: PLACE_WORDS,
  secret: SECRET_FIELDS,
  signIn: SIGN_IN,
})

// --- The page functions --------------------------------------------------------------------
// Each runs in the extension's own tab, in the isolated world, and is a constant: never built
// from core's words. Self-contained: the browser runs a function's text, not its closure, so
// each one builds what it needs inside itself.

/** What every page function answers first: where the tab is, and whether a sign-in shows. */
export interface PageState {
  href: string
  signIn: boolean
}

export interface Probe extends PageState {
  matched: boolean
}

export type ClickOutcome = 'clicked' | 'not-found' | 'buy-control' | 'sign-in'
export type TypeOutcome = 'typed' | 'not-found' | 'refused-field' | 'sign-in'
export type PlaceOutcome = 'ok' | 'not-found' | 'not-a-place-control' | 'changed' | 'sign-in'

/** Whether a selector matches (null is always), and whether a sign-in or robot check shows. */
export function probeAct(selector: string | null, lists: Lists): Probe {
  const any = (srcs: readonly string[], text: string): boolean =>
    text !== '' && srcs.some((s) => new RegExp(s, 'iu').test(text))
  const forms = Array.from(document.forms).map((f) => f.getAttribute('action') ?? '')
  const signIn =
    document.querySelector('input[type=password]') !== null ||
    any(lists.signIn, location.pathname + location.search) ||
    forms.some((a) => any(lists.signIn, a))
  let matched = true
  if (selector !== null) {
    try {
      matched = document.querySelector(selector) !== null
    } catch {
      matched = false
    }
  }
  return { href: location.href, signIn, matched }
}

/**
 * Clicks the first element `selector` matches, unless it, or the control or form it belongs to,
 * is a buy, payment, address, gift card, membership or sign-in control (the shipped lists), or
 * lies inside one of the portal's `never` selectors.
 */
export function clickControl(
  selector: string,
  never: readonly string[],
  lists: Lists,
): PageState & { outcome: ClickOutcome } {
  const state = (outcome: ClickOutcome) => ({
    href: location.href,
    signIn: outcome === 'sign-in',
    outcome,
  })
  const any = (srcs: readonly string[], text: string | null | undefined): boolean =>
    typeof text === 'string' && text !== '' && srcs.some((s) => new RegExp(s, 'iu').test(text))
  if (
    document.querySelector('input[type=password]') !== null ||
    any(lists.signIn, location.pathname + location.search)
  ) {
    return state('sign-in')
  }
  let el: Element | null
  try {
    el = document.querySelector(selector)
  } catch {
    el = null
  }
  if (el === null) return state('not-found')
  for (const n of never) {
    try {
      if (el.closest(n) !== null || el.querySelector(n) !== null) return state('buy-control')
    } catch {
      // A never selector the page can't parse refuses nothing by itself.
    }
  }
  const control =
    el.closest('button, input, a, select, label, [role=button], [role=link], [onclick]') ?? el
  const label = control instanceof HTMLLabelElement ? control.control : null
  const form =
    (control as HTMLInputElement | HTMLButtonElement).form ?? control.closest('form') ?? null
  const words = [
    control.textContent,
    control.getAttribute('value'),
    control.getAttribute('aria-label'),
    control.getAttribute('title'),
    control.getAttribute('alt'),
    label?.textContent,
    label?.getAttribute('value'),
    ...Array.from(control.querySelectorAll('img')).map((i) => i.getAttribute('alt')),
  ]
  const ids = [
    control.id,
    control.getAttribute('name'),
    control.getAttribute('data-testid'),
    el.id,
    el.getAttribute('name'),
    label?.id,
    label?.getAttribute('name'),
    form?.id,
    form?.getAttribute('name'),
  ]
  const actions = [
    form?.getAttribute('action'),
    control.getAttribute('formaction'),
    control.getAttribute('href'),
    label?.getAttribute('formaction'),
  ]
  const whole = (srcs: readonly string[], value: string | null | undefined) => {
    const v = (value ?? '').replace(/\s+/g, ' ').trim()
    return v !== '' && srcs.some((s) => new RegExp(`^(${s})$`, 'iu').test(v))
  }
  if (
    words.some((w) => any(lists.buyWords, w?.replace(/\s+/g, ' ').trim())) ||
    ids.some((i) => any(lists.buyIds, i)) ||
    actions.some((a) => any(lists.buyActions, a)) ||
    // Whatever `place` would press, an act never does.
    words.some((w) => whole(lists.placeWords, w)) ||
    ids.some((i) => any(lists.placeIds, i))
  ) {
    return state('buy-control')
  }
  ;(el as HTMLElement).click()
  return state('clicked')
}

/**
 * Types `text` into the first input or text area `selector` matches, unless it is a password,
 * one-time code or card field, or a sign-in shows. Sets the value and fires `input` and `change`.
 */
export function typeInto(
  selector: string,
  text: string,
  lists: Lists,
): PageState & { outcome: TypeOutcome } {
  const state = (outcome: TypeOutcome) => ({
    href: location.href,
    signIn: outcome === 'sign-in',
    outcome,
  })
  const any = (srcs: readonly string[], value: string | null | undefined): boolean =>
    typeof value === 'string' && value !== '' && srcs.some((s) => new RegExp(s, 'iu').test(value))
  if (
    document.querySelector('input[type=password]') !== null ||
    any(lists.signIn, location.pathname + location.search)
  ) {
    return state('sign-in')
  }
  let el: Element | null
  try {
    el = document.querySelector(selector)
  } catch {
    el = null
  }
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    return state('not-found')
  }
  const type = el instanceof HTMLInputElement ? el.type.toLowerCase() : 'textarea'
  const plain = ['text', 'search', 'number', 'textarea', 'email', 'tel', 'url']
  const named = [
    el.getAttribute('autocomplete'),
    el.getAttribute('name'),
    el.id,
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    el.getAttribute('inputmode') === 'numeric' ? el.getAttribute('maxlength') : null,
    ...Array.from(el.labels ?? []).map((l) => l.textContent),
  ]
  if (!plain.includes(type) || named.some((n) => any(lists.secret, n))) {
    return state('refused-field')
  }
  el.focus()
  el.value = text
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return state('typed')
}

/**
 * Whether `place` may press `control` now: it is a place-order control (PLACE_IDS by id or name,
 * or PLACE_WORDS as its whole words), no sign-in shows, and every `expect` selector's text, with
 * its spaces taken out (the portal's parser joins text runs with one), is exactly what the
 * portal's check saw.
 */
export function checkPlace(
  control: string,
  expect: readonly { selector: string; text: string }[],
  lists: Lists,
): PageState & { outcome: PlaceOutcome } {
  const state = (outcome: PlaceOutcome) => ({
    href: location.href,
    signIn: outcome === 'sign-in',
    outcome,
  })
  const fold = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim()
  const any = (srcs: readonly string[], value: string | null | undefined): boolean =>
    typeof value === 'string' && value !== '' && srcs.some((s) => new RegExp(s, 'iu').test(value))
  const whole = (srcs: readonly string[], value: string) =>
    value !== '' && srcs.some((s) => new RegExp(`^(${s})$`, 'iu').test(value))
  if (
    document.querySelector('input[type=password]') !== null ||
    any(lists.signIn, location.pathname + location.search)
  ) {
    return state('sign-in')
  }
  let el: Element | null
  try {
    el = document.querySelector(control)
  } catch {
    el = null
  }
  if (el === null) return state('not-found')
  const tag = el.tagName.toLowerCase()
  const kind = (el.getAttribute('type') ?? '').toLowerCase()
  const pressable =
    tag === 'button' ||
    (tag === 'input' && (kind === 'submit' || kind === 'button')) ||
    el.getAttribute('role') === 'button'
  const ids = [el.id, el.getAttribute('name')]
  const id = el.id
  const words = [
    el.textContent,
    el.getAttribute('value'),
    el.getAttribute('aria-label'),
    ...Array.from(document.getElementsByTagName('label'))
      .filter((l) => id !== '' && l.htmlFor === id)
      .map((l) => l.textContent),
  ].map(fold)
  const isPlace =
    pressable &&
    (ids.some((i) => any(lists.placeIds, i)) || words.some((w) => whole(lists.placeWords, w)))
  if (!isPlace) return state('not-a-place-control')
  // An element's text as the portal's parser reads it: no script, style, noscript or template.
  const textOf = (root: Element): string => {
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])
    const parts: string[] = []
    const stack: Node[] = [...Array.from(root.childNodes)].reverse()
    while (stack.length > 0) {
      const n = stack.pop()
      if (n === undefined) continue
      if (n.nodeType === Node.TEXT_NODE) parts.push(n.nodeValue ?? '')
      else if (
        n.nodeType === Node.ELEMENT_NODE &&
        !skip.has((n as Element).tagName.toUpperCase())
      ) {
        for (let i = n.childNodes.length - 1; i >= 0; i -= 1) {
          const kid = n.childNodes[i]
          if (kid !== undefined) stack.push(kid)
        }
      }
    }
    return parts.join('')
  }
  for (const e of expect) {
    let shown: Element | null
    try {
      shown = document.querySelector(e.selector)
    } catch {
      shown = null
    }
    const bare = (t: string) => t.replace(/\s+/g, '')
    if (shown === null || bare(textOf(shown)) !== bare(e.text)) return state('changed')
  }
  return state('ok')
}

/** Presses the place-order control, after checkPlace said so: checked again, then one click. */
export function pressPlace(
  control: string,
  lists: Lists,
): PageState & { outcome: 'clicked' | 'not-found' | 'not-a-place-control' } {
  const fold = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim()
  const any = (srcs: readonly string[], value: string | null | undefined): boolean =>
    typeof value === 'string' && value !== '' && srcs.some((s) => new RegExp(s, 'iu').test(value))
  const whole = (srcs: readonly string[], value: string) =>
    value !== '' && srcs.some((s) => new RegExp(`^(${s})$`, 'iu').test(value))
  const out = (outcome: 'clicked' | 'not-found' | 'not-a-place-control') => ({
    href: location.href,
    signIn: false,
    outcome,
  })
  let el: Element | null
  try {
    el = document.querySelector(control)
  } catch {
    el = null
  }
  if (el === null) return out('not-found')
  const tag = el.tagName.toLowerCase()
  const kind = (el.getAttribute('type') ?? '').toLowerCase()
  const pressable =
    tag === 'button' ||
    (tag === 'input' && (kind === 'submit' || kind === 'button')) ||
    el.getAttribute('role') === 'button'
  const ids = [el.id, el.getAttribute('name')]
  const words = [el.textContent, el.getAttribute('value'), el.getAttribute('aria-label')].map(fold)
  const isPlace =
    pressable &&
    (ids.some((i) => any(lists.placeIds, i)) || words.some((w) => whole(lists.placeWords, w)))
  if (!isPlace) return out('not-a-place-control')
  ;(el as HTMLElement).click()
  return out('clicked')
}

// --- The runner ----------------------------------------------------------------------------

export type Step =
  | { kind: 'open'; url: string }
  | { kind: 'wait'; selector: string }
  | { kind: 'click'; selector: string }
  | { kind: 'type'; selector: string; text: string }
  | { kind: 'read' }

/** What stops or refuses an act, a place or a release, as the extension says it to core. */
export type ActCode =
  | 'host-not-allowed'
  | 'paused'
  | 'act-not-granted'
  | 'too-many'
  | 'bad-step'
  | 'timeout'
  | 'too-big'
  | 'left-host'
  | 'needs-sign-in'
  | 'control-not-found'
  | 'buy-control'
  | 'refused-field'
  | 'not-held'
  | 'changed'
  | 'place-limit'
  | 'not-a-place-control'

/** How an act's tab ended. */
export type End = 'closed' | 'handed-over' | 'held'

/** The one answer to an act, a place or a release; a `page` message follows when `page`. */
export interface Acted {
  type: 'acted'
  id: string
  ran: number
  end: End
  ticket: string | null
  code: ActCode | null
  page: boolean
}

export interface PageAnswer {
  type: 'page'
  id: string
  status: number
  url: string
  html: string
}

export type Outgoing = Acted | PageAnswer

interface Held {
  tabId: number
  host: string
  ticket: string
  at: number
}

/** The part of chrome.* an act uses: the worker passes `chrome`, the tests a fake. */
export interface ActChrome extends DrawChrome {
  tabs: DrawChrome['tabs'] & {
    update(tabId: number, p: { active?: boolean; url?: string }): Promise<ChromeTab | undefined>
  }
  windows: { update(windowId: number, p: { focused: boolean }): Promise<unknown> }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

const textOk = (text: unknown): text is string => {
  if (typeof text !== 'string' || text.length > MAX_TEXT_CHARS) return false
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/** An act's steps as the extension takes them, and its site, or null when any is wrong. */
export function checkSteps(steps: unknown): { steps: Step[]; host: string } | null {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) return null
  const out: Step[] = []
  let host: string | null = null
  for (const [i, raw] of steps.entries()) {
    if (!isRecord(raw)) return null
    const kind = raw.kind
    if (i === 0 && kind !== 'open') return null
    if (kind === 'open') {
      const h = typeof raw.url === 'string' ? hostOf(raw.url) : null
      if (h === null || (host !== null && h !== host)) return null
      const where = new URL(raw.url as string)
      const path = where.pathname + where.search
      if ([...BUY_ACTIONS, ...SIGN_IN].some((src) => new RegExp(src, 'iu').test(path))) return null
      host = h
      out.push({ kind, url: raw.url as string })
    } else if (kind === 'wait' || kind === 'click') {
      if (typeof raw.selector !== 'string' || !selectorOk(raw.selector)) return null
      out.push({ kind, selector: raw.selector })
    } else if (kind === 'type') {
      if (typeof raw.selector !== 'string' || !selectorOk(raw.selector) || !textOk(raw.text)) {
        return null
      }
      out.push({ kind, selector: raw.selector, text: raw.text })
    } else if (kind === 'read') {
      if (i !== steps.length - 1) return null
      out.push({ kind })
    } else {
      return null
    }
  }
  return host === null ? null : { steps: out, host }
}

const hostsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((h): h is string => typeof h === 'string') : []

/** The sites whose act switch is on, as kept (off for every site until the owner turns one on). */
export async function actSwitchesOn(c: DrawChrome): Promise<string[]> {
  return hostsIn((await c.storage.local.get(ACT_SWITCHES_KEY))[ACT_SWITCHES_KEY])
}

/**
 * The sites an act may run on now: declared for acting, switched on, and drawn reading on there
 * (allowed, `scripting` granted, its switch on): `drawn` is draw.ts's drawnSites.
 */
export async function actingSites(
  c: DrawChrome,
  declared: readonly string[],
  drawn: readonly string[],
): Promise<string[]> {
  return (await actSwitchesOn(c)).filter((h) => declared.includes(h) && drawn.includes(h))
}

/**
 * Turns a site's act switch on or off: on only for a declared act host whose drawn reading is on
 * (`drawn`). Off closes a checkout the extension held there.
 */
export async function setActSwitch(
  c: DrawChrome,
  declared: readonly string[],
  drawn: readonly string[],
  host: string,
  on: boolean,
): Promise<void> {
  const sites = new Set(await actSwitchesOn(c))
  if (on && declared.includes(host) && drawn.includes(host)) sites.add(host)
  else sites.delete(host)
  await c.storage.local.set({
    [ACT_SWITCHES_KEY]: [...sites].filter((h) => declared.includes(h)).sort(),
  })
}

/** After a drawn switch or a permission changed: an act switch whose drawn reading is off goes. */
export async function pruneActs(c: DrawChrome, drawn: readonly string[]): Promise<void> {
  const kept = (await actSwitchesOn(c)).filter((h) => drawn.includes(h))
  await c.storage.local.set({ [ACT_SWITCHES_KEY]: kept })
}

export interface ActorOptions {
  /** The hosts the portals declare for acting (ACT_HOSTS). */
  declared: readonly string[]
  /** The sites drawn reading is on for now (draw.ts's drawnSites). */
  drawn: () => Promise<readonly string[]>
  paused: () => boolean
  /** One act, place or drawn read at a time: shared with the drawer. */
  gate: Gate
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** A random ticket; the worker's comes from crypto.getRandomValues. */
  ticket?: () => string
  /** The day a place counts on, in the browser's own time: YYYY-MM-DD. */
  dayOf?: (ms: number) => string
}

const TIMED_OUT = Symbol('timed out')

const randomTicket = (): string => {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

const localDay = (ms: number): string => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

class Stop extends Error {
  readonly code: ActCode
  constructor(code: ActCode) {
    super(code)
    this.code = code
  }
}

/** The worker's act runner: `answer` takes core's `act`, `place` and `release` asks. */
export function actor(c: ActChrome, opts: ActorOptions) {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? (() => Date.now())
  const ticketOf = opts.ticket ?? randomTicket
  const dayOf = opts.dayOf ?? localDay
  const { gate } = opts

  const opened = async (): Promise<number[]> => {
    const value = (await c.storage.session.get(ACT_TABS_KEY))[ACT_TABS_KEY]
    return Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : []
  }
  const keep = async (tabId: number) => {
    await c.storage.session.set({ [ACT_TABS_KEY]: [...(await opened()), tabId] })
  }
  const drop = async (tabId: number) => {
    await c.storage.session.set({ [ACT_TABS_KEY]: (await opened()).filter((t) => t !== tabId) })
  }
  const heldTabs = async (): Promise<Held[]> => {
    const value = (await c.storage.session.get(HELD_KEY))[HELD_KEY]
    return Array.isArray(value)
      ? value.filter(
          (h): h is Held =>
            isRecord(h) &&
            Number.isInteger(h.tabId) &&
            typeof h.host === 'string' &&
            typeof h.ticket === 'string' &&
            typeof h.at === 'number',
        )
      : []
  }
  const setHeld = async (held: Held[]) => {
    await c.storage.session.set({ [HELD_KEY]: held })
  }
  const close = async (tabId: number) => {
    await c.tabs.remove(tabId).catch(() => undefined)
    await drop(tabId).catch(() => undefined)
  }
  /** Brings the tab to the front for the owner; from now on the extension never touches it. */
  const handOver = async (tabId: number) => {
    await drop(tabId).catch(() => undefined)
    const tab = await c.tabs.update(tabId, { active: true }).catch(() => undefined)
    const windowId = tab?.windowId ?? (await c.tabs.get(tabId).catch(() => undefined))?.windowId
    if (windowId !== undefined) await c.windows.update(windowId, { focused: true }).catch(() => 0)
  }

  /** Closes the tabs an earlier worker left (an act it died in, a hold), and forgets the holds. */
  const sweep = async (): Promise<void> => {
    for (const tabId of await opened()) await c.tabs.remove(tabId).catch(() => undefined)
    await c.storage.session.set({ [ACT_TABS_KEY]: [], [HELD_KEY]: [] })
  }
  let swept: Promise<void> | null = null

  /** Closes held tabs past HOLD_MS, and any held on a site whose act switch is off now. */
  const expire = async (): Promise<void> => {
    const on = await actingSites(c, opts.declared, await opts.drawn())
    const keepers: Held[] = []
    for (const h of await heldTabs()) {
      if (now() - h.at > HOLD_MS || !on.includes(h.host)) await close(h.tabId)
      else keepers.push(h)
    }
    await setHeld(keepers)
  }

  const before = <T>(deadline: number, p: Promise<T>): Promise<T | typeof TIMED_OUT> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(
        () => {
          resolve(TIMED_OUT)
        },
        Math.max(0, deadline - now()),
      )
    })
    return Promise.race([p, late]).finally(() => {
      clearTimeout(timer)
    })
  }

  /** Runs one of this file's constants in the tab's main frame, isolated; null when it can't. */
  async function run<A extends unknown[]>(
    tabId: number,
    func: (...args: A) => unknown,
    args: A,
    deadline: number,
  ): Promise<unknown> {
    const scripting = c.scripting
    if (scripting === undefined) throw new Stop('act-not-granted')
    let results: { frameId: number; result?: unknown }[] | typeof TIMED_OUT
    try {
      results = await before(
        deadline,
        scripting.executeScript({
          target: { tabId, frameIds: [0] },
          world: 'ISOLATED',
          func,
          args,
        }),
      )
    } catch {
      return null
    }
    if (results === TIMED_OUT) throw new Stop('timeout')
    // What crossed back from the page's tab is checked by its caller, never trusted.
    return results[0]?.result ?? null
  }

  /** The tab, switches and pause are as an act needs them, or the Stop that says why not. */
  async function guard(tabId: number, host: string): Promise<void> {
    if (opts.paused()) throw new Stop('paused')
    if (!(await c.permissions.contains({ origins: [originOf(host)] }))) {
      throw new Stop('host-not-allowed')
    }
    if (!(await actingSites(c, opts.declared, await opts.drawn())).includes(host)) {
      throw new Stop('act-not-granted')
    }
    const tab = await c.tabs.get(tabId).catch(() => null)
    if (tab === null) throw new Stop('timeout')
    // A loaded tab's address shows only on a site the owner allowed: none, or another, is off it.
    if (tab.status === 'complete' && (tab.url === undefined || hostOf(tab.url) !== host)) {
      throw new Stop('left-host')
    }
  }

  /** Waits for the tab's load, then looks at it: on the site, and no sign-in. */
  async function settle(tabId: number, host: string, deadline: number): Promise<void> {
    for (;;) {
      if (now() >= deadline) throw new Stop('timeout')
      const t = await before(deadline, c.tabs.get(tabId)).catch(() => null)
      if (t === null) throw new Stop('timeout')
      if (t === TIMED_OUT) throw new Stop('timeout')
      if (t.status === 'complete') {
        if (t.url === undefined || hostOf(t.url) !== host) throw new Stop('left-host')
        break
      }
      await sleep(POLL_MS)
    }
    const probe = await run(tabId, probeAct, [null, LISTS], deadline)
    if (!isPageState(probe)) throw new Stop(await offOrGone(tabId, host))
    if (hostOf(probe.href) !== host) throw new Stop('left-host')
    if (probe.signIn) throw new Stop('needs-sign-in')
  }

  /** A script couldn't run in the tab: it left the site (no permission there), or it is gone. */
  async function offOrGone(tabId: number, host: string): Promise<ActCode> {
    const tab = await c.tabs.get(tabId).catch(() => null)
    if (tab === null) return 'timeout'
    if (tab.url === undefined || hostOf(tab.url) !== host) return 'left-host'
    return 'timeout'
  }

  const isPageState = (v: unknown): v is PageState =>
    isRecord(v) && typeof v.href === 'string' && typeof v.signIn === 'boolean'

  const outcomeOf = (v: unknown): string | null =>
    isRecord(v) && typeof v.href === 'string' && typeof v.outcome === 'string' ? v.outcome : null

  /** Runs one step in the act's own tab. Throws a Stop; answers the page a `read` read. */
  async function step(
    tabId: number,
    host: string,
    s: Step,
    never: readonly string[],
    deadline: number,
  ): Promise<PageAnswer | null> {
    switch (s.kind) {
      case 'open': {
        await c.tabs.update(tabId, { url: s.url })
        await sleep(POLL_MS)
        await settle(tabId, host, deadline)
        return null
      }
      case 'wait': {
        const until = Math.min(deadline, now() + WAIT_MS)
        for (;;) {
          const probe = await run(tabId, probeAct, [s.selector, LISTS], deadline)
          if (!isPageState(probe)) throw new Stop(await offOrGone(tabId, host))
          if (hostOf(probe.href) !== host) throw new Stop('left-host')
          if (probe.signIn) throw new Stop('needs-sign-in')
          if ((probe as Probe).matched) return null
          if (now() >= until) throw new Stop(now() >= deadline ? 'timeout' : 'control-not-found')
          await sleep(POLL_MS)
        }
      }
      case 'click': {
        const out = await run(tabId, clickControl, [s.selector, never, LISTS], deadline)
        const outcome = outcomeOf(out)
        if (outcome === null) throw new Stop(await offOrGone(tabId, host))
        if (outcome === 'sign-in') throw new Stop('needs-sign-in')
        if (outcome === 'not-found') throw new Stop('control-not-found')
        if (outcome === 'buy-control') throw new Stop('buy-control')
        if (outcome !== 'clicked') throw new Stop('timeout')
        await sleep(SETTLE_MS)
        await settle(tabId, host, deadline)
        return null
      }
      case 'type': {
        const out = await run(tabId, typeInto, [s.selector, s.text, LISTS], deadline)
        const outcome = outcomeOf(out)
        if (outcome === null) throw new Stop(await offOrGone(tabId, host))
        if (outcome === 'sign-in') throw new Stop('needs-sign-in')
        if (outcome === 'not-found') throw new Stop('control-not-found')
        if (outcome === 'refused-field') throw new Stop('refused-field')
        if (outcome !== 'typed') throw new Stop('timeout')
        return null
      }
      case 'read': {
        return await readIn(tabId, host, deadline)
      }
    }
  }

  /** The tab's page, read once by draw.ts's constant; within the fetch's size cap. */
  async function readIn(tabId: number, host: string, deadline: number): Promise<PageAnswer> {
    const out = await run(tabId, readPage, [MAX_PAGE_BYTES], deadline)
    if (
      !isRecord(out) ||
      typeof out.href !== 'string' ||
      typeof out.status !== 'number' ||
      !(typeof out.html === 'string' || out.html === null)
    ) {
      throw new Stop(await offOrGone(tabId, host))
    }
    if (hostOf(out.href) !== host) throw new Stop('left-host')
    if (out.html === null) throw new Stop('too-big')
    if (new TextEncoder().encode(out.html).byteLength > MAX_PAGE_BYTES) throw new Stop('too-big')
    const status =
      Number.isInteger(out.status) && out.status >= 100 && out.status <= 599 ? out.status : 200
    return { type: 'page', id: '', status, url: out.href, html: out.html }
  }

  const acted = (id: string, fields: Partial<Acted>): Acted => ({
    type: 'acted',
    id,
    ran: 0,
    end: 'closed',
    ticket: null,
    code: null,
    page: false,
    ...fields,
  })

  /** Takes the gate for one act or place, or null when another one (or a drawn read) has it. */
  const take = (): (() => void) | null => {
    if (gate.busy) return null
    gate.busy = true
    return () => {
      gate.busy = false
    }
  }

  async function act(m: Record<string, unknown>, id: string): Promise<Outgoing[]> {
    const checked = checkSteps(m.steps)
    const never = Array.isArray(m.never) ? m.never : []
    const end = m.end ?? 'close'
    const onStop = m.onStop ?? 'close'
    if (
      checked === null ||
      never.length > MAX_NEVER ||
      !never.every((n) => typeof n === 'string' && selectorOk(n)) ||
      !['close', 'hand-over', 'hold'].includes(end as string) ||
      !['close', 'hand-over'].includes(onStop as string)
    ) {
      return [acted(id, { code: 'bad-step' })]
    }
    const { steps, host } = checked
    if (
      !opts.declared.includes(host) ||
      !(await c.permissions.contains({ origins: [originOf(host)] }))
    ) {
      return [acted(id, { code: 'host-not-allowed' })]
    }
    if (opts.paused()) return [acted(id, { code: 'paused' })]
    if (
      c.scripting === undefined ||
      !(await actingSites(c, opts.declared, await opts.drawn())).includes(host)
    ) {
      return [acted(id, { code: 'act-not-granted' })]
    }
    const release = take()
    if (release === null) return [acted(id, { code: 'too-many' })]
    try {
      swept ??= sweep().catch(() => undefined)
      await swept
      return await runAct(id, steps, host, never as string[], end as string, onStop as string)
    } finally {
      release()
    }
  }

  async function runAct(
    id: string,
    steps: Step[],
    host: string,
    never: string[],
    end: string,
    onStop: string,
  ): Promise<Outgoing[]> {
    const deadline = now() + ACT_TIMEOUT_MS
    const first = steps[0] as Extract<Step, { kind: 'open' }>
    const creating = c.tabs.create({ url: first.url, active: false })
    const tab = await before(deadline, creating).catch(() => null)
    if (tab === TIMED_OUT || tab?.id === undefined) {
      if (tab === TIMED_OUT) {
        creating
          .then((late) => (late.id === undefined ? undefined : c.tabs.remove(late.id)))
          .catch(() => undefined)
      }
      return [acted(id, { code: 'timeout' })]
    }
    const tabId = tab.id
    await keep(tabId)
    let ran = 0
    let page: PageAnswer | null = null
    try {
      await settle(tabId, host, deadline)
      ran = 1
      for (const s of steps.slice(1)) {
        await guard(tabId, host)
        page = await step(tabId, host, s, never, deadline)
        ran += 1
      }
    } catch (err) {
      const code = err instanceof Stop ? err.code : 'timeout'
      if (onStop === 'hand-over') await handOver(tabId)
      else await close(tabId)
      return [acted(id, { ran, code, end: onStop === 'hand-over' ? 'handed-over' : 'closed' })]
    }
    const out: Outgoing[] = []
    if (end === 'hold') {
      // One checkout held at a time: an earlier one is closed.
      for (const h of await heldTabs()) await close(h.tabId)
      const ticket = ticketOf()
      await setHeld([{ tabId, host, ticket, at: now() }])
      out.push(acted(id, { ran, end: 'held', ticket, page: page !== null }))
    } else if (end === 'hand-over') {
      await handOver(tabId)
      out.push(acted(id, { ran, end: 'handed-over', page: page !== null }))
    } else {
      await close(tabId)
      out.push(acted(id, { ran, end: 'closed', page: page !== null }))
    }
    if (page !== null) out.push({ ...page, id })
    return out
  }

  const isExpect = (v: unknown): v is { selector: string; text: string } =>
    isRecord(v) && typeof v.selector === 'string' && selectorOk(v.selector) && textOk(v.text)

  async function place(m: Record<string, unknown>, id: string): Promise<Outgoing[]> {
    const expect = Array.isArray(m.expect) ? m.expect : null
    if (
      typeof m.ticket !== 'string' ||
      m.ticket.length > 64 ||
      typeof m.control !== 'string' ||
      !selectorOk(m.control) ||
      expect === null ||
      expect.length > MAX_EXPECT ||
      !expect.every(isExpect)
    ) {
      return [acted(id, { code: 'bad-step' })]
    }
    const control = m.control
    await expire()
    const held = (await heldTabs()).find((h) => h.ticket === m.ticket)
    if (held === undefined) return [acted(id, { code: 'not-held' })]
    if (opts.paused()) return [acted(id, { code: 'paused' })]
    const release = take()
    if (release === null) return [acted(id, { code: 'too-many' })]
    try {
      return await pressFor(id, held, control, expect)
    } catch (err) {
      // A stop before the press: the checkout stays held for the owner's Edit or Cancel.
      return [acted(id, { code: err instanceof Stop ? err.code : 'timeout', end: 'held' })]
    } finally {
      release()
    }
  }

  async function pressFor(
    id: string,
    held: Held,
    control: string,
    expect: readonly { selector: string; text: string }[],
  ): Promise<Outgoing[]> {
    const deadline = now() + PLACED_MS
    await guard(held.tabId, held.host)
    const day = dayOf(now())
    const count = (await c.storage.local.get(PLACED_KEY))[PLACED_KEY]
    const today = isRecord(count) && count.day === day && typeof count.n === 'number' ? count.n : 0
    if (today >= PLACES_PER_DAY) return [acted(id, { code: 'place-limit', end: 'held' })]
    const check = outcomeOf(await run(held.tabId, checkPlace, [control, expect, LISTS], deadline))
    const refusal: Partial<Record<string, ActCode>> = {
      'sign-in': 'needs-sign-in',
      'not-found': 'control-not-found',
      'not-a-place-control': 'not-a-place-control',
      changed: 'changed',
    }
    if (check !== 'ok') {
      return [acted(id, { code: refusal[check ?? ''] ?? 'timeout', end: 'held' })]
    }
    // The ticket is spent and the day counted before the press: it is pressed once.
    await setHeld((await heldTabs()).filter((h) => h.ticket !== held.ticket))
    await c.storage.local.set({ [PLACED_KEY]: { day, n: today + 1 } })
    const was = await c.tabs.get(held.tabId).catch(() => null)
    let pressed: string | null
    try {
      pressed = outcomeOf(await run(held.tabId, pressPlace, [control, LISTS], deadline))
    } catch {
      pressed = null
    }
    if (pressed !== 'clicked') {
      await handOver(held.tabId)
      return [
        acted(id, {
          code: pressed === 'not-a-place-control' ? pressed : 'control-not-found',
          end: 'handed-over',
        }),
      ]
    }
    // The page the press led to: once the address changed and it loaded, or the time is up.
    let page: PageAnswer | null
    try {
      await sleep(SETTLE_MS)
      for (;;) {
        if (now() >= deadline) break
        const t = await c.tabs.get(held.tabId).catch(() => null)
        if (t === null) break
        if (t.status === 'complete' && t.url !== was?.url) break
        await sleep(POLL_MS)
      }
      page = await readIn(held.tabId, held.host, deadline)
    } catch {
      page = null
    }
    await handOver(held.tabId)
    return [
      acted(id, { ran: 1, end: 'handed-over', page: page !== null }),
      ...(page === null ? [] : [{ ...page, id }]),
    ]
  }

  async function releaseHeld(m: Record<string, unknown>, id: string): Promise<Outgoing[]> {
    if (typeof m.ticket !== 'string' || !['hand-over', 'close'].includes(m.how as string)) {
      return [acted(id, { code: 'bad-step' })]
    }
    await expire()
    const held = (await heldTabs()).find((h) => h.ticket === m.ticket)
    if (held === undefined) return [acted(id, { code: 'not-held' })]
    await setHeld((await heldTabs()).filter((h) => h.ticket !== held.ticket))
    if (m.how === 'hand-over') {
      await handOver(held.tabId)
      return [acted(id, { end: 'handed-over' })]
    }
    await close(held.tabId)
    return [acted(id, { end: 'closed' })]
  }

  /** The answers to one `act`, `place` or `release` ask, or null for a message that isn't one. */
  async function answer(message: unknown): Promise<Outgoing[] | null> {
    if (!isRecord(message) || typeof message.id !== 'string') return null
    const { id } = message
    if (message.type === 'act') return await act(message, id)
    if (message.type === 'place') return await place(message, id)
    if (message.type === 'release') return await releaseHeld(message, id)
    return null
  }

  return {
    answer,
    sweep: () => (swept ??= sweep().catch(() => undefined)),
    expire: () => expire().catch(() => undefined),
    /** The tickets held now, for nothing but the tests. */
    held: async () => (await heldTabs()).map((h) => h.ticket),
  }
}
