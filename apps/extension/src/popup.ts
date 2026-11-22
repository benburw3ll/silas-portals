// The extension's popup: linked or not, each host a portal declares with Allow or Remove and when
// it last gave a page, and a Pause switch (core then answers `paused`). Allow asks through the
// browser's own permission prompt, which only a press in the popup can open.
import { originOf } from './fetch.ts'

interface View {
  connected: boolean
  paused: boolean
  hosts: { host: string; allowed: boolean; lastFetchedAt: string | null }[]
}

const root = document.getElementById('root')

async function ask(message: object): Promise<View> {
  return (await chrome.runtime.sendMessage(message)) as View
}

function el(tag: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  if (text !== undefined) e.textContent = text
  return e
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
