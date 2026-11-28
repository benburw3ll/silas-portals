// The extension's page (page.ts has its words). As the toolbar popup: linked or not, the allowed
// sites first, each with Remove, when it was last read and its drawn switch, then the other sites
// a portal declares folded under one line, each with Allow, and at the foot "Pause all reading"
// with what it does (core then answers `paused`). While paused, a notice at the top says so, with
// Resume reading as its main button (#1031). Opened in a tab for one site (`?host=`, core's
// `open`, ADR-0053): that site alone, with a big Allow, then its drawn switch, then "You can close
// this tab", under the same paused notice. Allow asks through the browser's own permission
// prompt, which only a press on this page can open.
//
// A site a portal reads drawn (ADR-0052) gets, once allowed, one more switch, off until the owner
// turns it on: "Read pages after the browser draws them". Turning it on asks the browser for
// `scripting` from that click; turning it off stops drawn reads there, and the last one off gives
// `scripting` back (the worker does that). A site a portal acts on (ADR-0054) gets a third, under it:
// "Let Silas click and type on this site", off, usable only while drawn reading is on there.
import { originOf } from './fetch.ts'
import {
  actSwitch,
  DRAWN_LABEL,
  DRAWN_SENTENCE,
  hostOfPage,
  hostPage,
  isView,
  lastReadText,
  NO_SITES,
  pauseControl,
  siteList,
  STARTING,
  statusLine,
  switchOfPage,
  type HostRow,
  type PausedNotice,
  type View,
} from './page.ts'

const root = document.getElementById('root')
const onlyHost = hostOfPage(location.search)
/** The switch core's open pointed the page at (ADR-0079): marked and scrolled to, never set. */
const atSwitch = switchOfPage(location.search)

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

/** Pauses or resumes every read; the worker tells core. */
function setPaused(paused: boolean): void {
  void ask({ type: 'pause', paused }).then((next) => render(next))
}

/** The notice at the top while paused, Resume reading its main button. */
function pausedNotice(n: PausedNotice): HTMLElement {
  const box = el('div')
  box.className = 'paused'
  box.setAttribute('role', 'status')
  const resume = el('button', n.resume)
  resume.className = 'big'
  resume.addEventListener('click', () => {
    setPaused(false)
  })
  box.append(el('h2', n.title), el('p', n.line), resume)
  return box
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

/** The act switch of one allowed site (ADR-0054): drawn reading already holds `scripting`. */
function actBox(host: string, row: NonNullable<ReturnType<typeof actSwitch>>): HTMLElement {
  const box = el('div')
  box.className = 'drawn act'
  const label = el('label')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = row.on
  input.disabled = !row.usable
  input.addEventListener('change', () => {
    void ask({ type: 'acting', host, on: input.checked }).then((next) => render(next))
  })
  label.append(input, document.createTextNode(` ${row.label}`))
  if (row.asked !== null) {
    // Core's open pointed here (ADR-0079): the switch is marked, and still only the owner's press.
    box.classList.add('asked')
    const why = el('p', row.asked)
    why.setAttribute('role', 'status')
    box.append(why)
  }
  box.append(label, el('p', row.sentence))
  if (row.note !== null) box.append(el('p', row.note))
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
  const page = hostPage(v, host, atSwitch)
  const all = document.createElement('a')
  all.href = 'popup.html'
  all.textContent = 'All sites'
  all.className = 'all'
  if (page.kind === 'starting') return starting()
  const out: HTMLElement[] = page.paused === null ? [] : [pausedNotice(page.paused)]
  if (page.kind === 'unknown') return [...out, el('p', page.text), all]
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
    if (page.act !== null) out.push(actBox(host, page.act))
    out.push(el('p', page.done))
  }
  if (page.note !== null) out.push(el('p', page.note))
  out.push(all)
  return out
}

/** One site's row: an allowed one with Remove, its last read and its drawn switch; else Allow. */
function siteRow(h: HostRow): HTMLElement {
  const row = el('li')
  row.append(el('span', h.allowed ? `${h.host} · ${lastReadText(h.lastFetchedAt)} ` : `${h.host} `))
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
  const acting = h.allowed ? actSwitch(h) : null
  if (acting !== null) row.append(actBox(h.host, acting))
  return row
}

function listOf(rows: HostRow[]): HTMLElement {
  const list = el('ul')
  for (const h of rows) list.append(siteRow(h))
  return list
}

/** Every site, as the toolbar popup shows it. */
function fullList(v: View): HTMLElement[] {
  const control = pauseControl(v)
  const out: HTMLElement[] = control.kind === 'paused' ? [pausedNotice(control)] : []
  out.push(el('p', statusLine(v)))
  const sites = siteList(v)
  if (sites.allowed.length > 0) out.push(listOf(sites.allowed))
  if (sites.others.length > 0) {
    const fold = document.createElement('details')
    fold.open = sites.othersOpen
    fold.append(el('summary', sites.othersSummary), listOf(sites.others))
    out.push(fold)
  }
  if (v.hosts.length === 0) out.push(el('p', NO_SITES))
  if (control.kind === 'pause') {
    const foot = el('div')
    foot.className = 'foot'
    const pause = el('button', control.button)
    pause.className = 'quiet'
    pause.addEventListener('click', () => {
      setPaused(true)
    })
    const line = el('p', control.line)
    line.className = 'muted'
    foot.append(pause, line)
    out.push(foot)
  }
  return out
}

async function render(view?: View): Promise<void> {
  const v = view ?? (await ask({ type: 'view' }))
  if (root === null) return
  root.replaceChildren(
    ...(onlyHost !== null ? onePage(v, onlyHost) : v === undefined ? starting() : fullList(v)),
  )
  // Opened at the act switch: brought into view, unchanged.
  root.querySelector('.asked')?.scrollIntoView({ block: 'center' })
}

if (onlyHost !== null) document.body.classList.add('page')
void render()
