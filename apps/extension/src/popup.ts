// The extension's page (page.ts has its words). As the toolbar popup: linked or not, each host a
// portal declares with Allow or Remove and when it last gave a page, and a Pause switch (core then
// answers `paused`). Opened in a tab for one site (`?host=`, core's `open`, ADR-0053): that site
// alone, with a big Allow, then its drawn switch, then "You can close this tab". Allow asks
// through the browser's own permission prompt, which only a press on this page can open.
//
// A site a portal reads drawn (ADR-0052) gets, once allowed, one more switch, off until the owner
// turns it on: "Read pages after the browser draws them". Turning it on asks the browser for
// `scripting` from that click; turning it off stops drawn reads there, and the last one off gives
// `scripting` back (the worker does that).
import { originOf } from './fetch.ts'
import {
  DRAWN_LABEL,
  DRAWN_SENTENCE,
  hostOfPage,
  hostPage,
  isView,
  NOT_LINKED,
  STARTING,
  type View,
} from './page.ts'

const root = document.getElementById('root')
const onlyHost = hostOfPage(location.search)

/** The worker's view, or undefined while it gives none (it is starting). */
async function ask(message: object): Promise<View | undefined> {
  try {
    const answer: unknown = await chrome.runtime.sendMessage(message)
    return isView(answer) ? answer : undefined
  } catch {
    return undefined
  }
}

function el(tag: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  if (text !== undefined) e.textContent = text
  return e
}

/** The drawn switch of one allowed site. */
function drawnSwitch(host: string, on: boolean): HTMLElement {
  const box = el('div')
  box.className = 'drawn'
  const label = el('label')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = on
  input.addEventListener('change', () => {
    if (input.checked) {
      // The browser's own prompt, from this click: the owner's grant is the decision.
      void chrome.permissions.request({ permissions: ['scripting'] }).then(async (granted) => {
        await render(granted ? await ask({ type: 'drawn', host, on: true }) : undefined)
      })
    } else {
      void ask({ type: 'drawn', host, on: false }).then((next) => render(next))
    }
  })
  label.append(input, document.createTextNode(` ${DRAWN_LABEL}`))
  box.append(label, el('p', DRAWN_SENTENCE))
  return box
}

/** The worker gave no answer: say so, with Try again. */
function starting(): HTMLElement[] {
  const again = el('button', 'Try again')
  again.addEventListener('click', () => void render())
  return [el('p', STARTING), again]
}

/** The page for one site, opened in a tab by core's `open`. */
function onePage(v: View | undefined, host: string): HTMLElement[] {
  const page = hostPage(v, host)
  const all = document.createElement('a')
  all.href = 'popup.html'
  all.textContent = 'All sites'
  all.className = 'all'
  if (page.kind === 'starting') return starting()
  if (page.kind === 'unknown') return [el('p', page.text), all]
  const out: HTMLElement[] = []
  if (page.kind === 'ask') {
    out.push(el('h1', page.title), ...page.lines.map((line) => el('p', line)))
    const allow = el('button', page.allow)
    allow.className = 'big'
    allow.addEventListener('click', () => {
      void chrome.permissions.request({ origins: [originOf(host)] }).then(() => render())
    })
    out.push(allow)
  } else {
    out.push(el('h1', page.title))
    if (page.drawn !== null) out.push(drawnSwitch(host, page.drawn.on))
    out.push(el('p', page.done))
  }
  if (page.note !== null) out.push(el('p', page.note))
  out.push(all)
  return out
}

/** Every site, as the toolbar popup shows it. */
function fullList(v: View): HTMLElement[] {
  const list = el('ul')
  for (const h of v.hosts) {
    const row = el('li')
    const when = h.lastFetchedAt === null ? 'never read' : `read ${h.lastFetchedAt}`
    row.append(el('span', `${h.host} · ${h.allowed ? when : 'not allowed'} `))
    const button = el('button', h.allowed ? 'Remove' : 'Allow')
    button.addEventListener('click', () => {
      const origins = [originOf(h.host)]
      const change = h.allowed
        ? chrome.permissions.remove({ origins })
        : chrome.permissions.request({ origins })
      void change.then(() => render())
    })
    row.append(button)
    if (h.allowed && h.drawnDeclared) row.append(drawnSwitch(h.host, h.drawnOn))
    list.append(row)
  }
  if (v.hosts.length === 0) list.append(el('li', 'No portal asks for a page yet.'))
  const pause = el('button', v.paused ? 'Resume' : 'Pause')
  pause.addEventListener('click', () => {
    void ask({ type: 'pause', paused: !v.paused }).then((next) => render(next))
  })
  return [el('p', v.connected ? 'Linked to Silas Portals.' : NOT_LINKED), list, pause]
}

async function render(view?: View): Promise<void> {
  const v = view ?? (await ask({ type: 'view' }))
  if (root === null) return
  root.replaceChildren(
    ...(onlyHost !== null ? onePage(v, onlyHost) : v === undefined ? starting() : fullList(v)),
  )
}

if (onlyHost !== null) document.body.classList.add('page')
void render()
