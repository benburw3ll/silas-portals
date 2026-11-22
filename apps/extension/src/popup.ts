// The extension's popup: linked or not, each host a portal declares with Allow or Remove and when
// it last gave a page, and a Pause switch (core then answers `paused`). Allow asks through the
// browser's own permission prompt, which only a press in the popup can open.
//
// A site a portal reads drawn (ADR-0052) gets, once allowed, one more switch, off until the owner
// turns it on: "Read pages after the browser draws them". Turning it on asks the browser for
// `scripting` from that click; turning it off stops drawn reads there, and the last one off gives
// `scripting` back (the worker does that).
import { originOf } from './fetch.ts'

interface View {
  connected: boolean
  paused: boolean
  hosts: {
    host: string
    allowed: boolean
    lastFetchedAt: string | null
    drawnDeclared: boolean
    drawnOn: boolean
  }[]
}

/** The switch's words: what drawn reading is, in one sentence. */
const DRAWN_LABEL = 'Read pages after the browser draws them'
const DRAWN_SENTENCE =
  'The extension opens the page in a background tab of its own, reads its text once the browser drew it and closes the tab; it still never clicks, types or posts.'

const root = document.getElementById('root')

async function ask(message: object): Promise<View> {
  return (await chrome.runtime.sendMessage(message)) as View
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

async function render(view?: View): Promise<void> {
  const v = view ?? (await ask({ type: 'view' }))
  if (root === null) return
  root.replaceChildren()
  root.append(
    el(
      'p',
      v.connected
        ? 'Linked to Silas Portals.'
        : 'Not linked: run "cli browser link" on the hub, or link it on the hub\'s Settings page.',
    ),
  )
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
  root.append(list)
  const pause = el('button', v.paused ? 'Resume' : 'Pause')
  pause.addEventListener('click', () => {
    void ask({ type: 'pause', paused: !v.paused }).then((next) => render(next))
  })
  root.append(pause)
}

void render()
