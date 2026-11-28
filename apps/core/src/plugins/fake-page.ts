// A small reader of hand-written pages for the dev fake browser (browser-fake.ts, #1330): a tree of
// elements from a fixture's HTML, and a CSS selector matcher for the shapes the portals' acts use.
// It ships in core's runtime (SILAS_BROWSER=fake), so it takes no parser dependency, and it reads
// only the repo's own fixture files: nothing in a page runs.
//
// The tree: start and end tags with their attributes (quoted, unquoted or bare), void elements,
// `/>`, comments and the doctype skipped, and the text of script, style, title and textarea kept
// whole. An end tag closes the nearest open element of its name. No entities but &amp; &lt; &gt;
// &quot; and &#39; in attribute values, no implied end tags (`<p>` or `<li>` left open stays open).
//
// Selectors: a comma list of compounds joined by a space (inside of) or `>` (child of); a compound
// is a tag or `*`, then any of `#id`, `.class` and `[attr]`, `[attr=v]`, `[attr*=v]`, `[attr^=v]`,
// `[attr$=v]`, `[attr~=v]`, with the value quoted or bare. Anything else (a pseudo-class such as
// `:not()`, `+` or `~` between compounds, a namespace) throws a SelectorError, so a selector the
// fake can't read fails loudly instead of matching nothing.

export interface PageNode {
  /** The lower-case tag name; `#root` for the page itself. */
  readonly tag: string
  readonly attrs: ReadonlyMap<string, string>
  readonly children: PageNode[]
  readonly parent: PageNode | null
  /** The node's own text, in the order it came (children's text not included). */
  text: string
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
const RAW = new Set(['script', 'style', 'textarea', 'title'])

const decode = (value: string): string =>
  value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')

const SPACE = /\s/

/** The page's tree, under a `#root` node. */
export function parsePage(html: string): PageNode {
  const root: PageNode = { tag: '#root', attrs: new Map(), children: [], parent: null, text: '' }
  const lower = html.toLowerCase()
  const n = html.length
  let cur = root
  let i = 0
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      cur.text += html.slice(i)
      break
    }
    cur.text += html.slice(i, lt)
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end === -1 ? n : end + 3
      continue
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt)
      i = end === -1 ? n : end + 1
      continue
    }
    if (html.startsWith('</', lt)) {
      const end = html.indexOf('>', lt)
      const name = html
        .slice(lt + 2, end === -1 ? n : end)
        .trim()
        .toLowerCase()
      for (let e: PageNode | null = cur; e !== null && e !== root; e = e.parent) {
        if (e.tag === name) {
          cur = e.parent ?? root
          break
        }
      }
      i = end === -1 ? n : end + 1
      continue
    }
    const named = /^<([a-zA-Z][\w-]*)/.exec(html.slice(lt, lt + 80))
    if (named === null) {
      cur.text += '<'
      i = lt + 1
      continue
    }
    const tag = (named[1] ?? '').toLowerCase()
    let j = lt + named[0].length
    const attrs = new Map<string, string>()
    let closed = false
    while (j < n) {
      while (j < n && SPACE.test(html[j] ?? '')) j++
      if (j >= n) break
      if (html[j] === '>') {
        j++
        break
      }
      if (html.startsWith('/>', j)) {
        closed = true
        j += 2
        break
      }
      if (html[j] === '/') {
        j++
        continue
      }
      const attr = /^[^\s=>/]+/.exec(html.slice(j, j + 256))
      if (attr === null) {
        j++
        continue
      }
      const name = attr[0].toLowerCase()
      j += attr[0].length
      while (j < n && SPACE.test(html[j] ?? '')) j++
      let value = ''
      if (html[j] === '=') {
        j++
        while (j < n && SPACE.test(html[j] ?? '')) j++
        const quote = html[j]
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, j + 1)
          value = html.slice(j + 1, end === -1 ? n : end)
          j = end === -1 ? n : end + 1
        } else {
          value = /^[^\s>]*/.exec(html.slice(j, j + 4096))?.[0] ?? ''
          j += value.length
        }
      }
      if (!attrs.has(name)) attrs.set(name, decode(value))
    }
    const el: PageNode = { tag, attrs, children: [], parent: cur, text: '' }
    cur.children.push(el)
    if (RAW.has(tag) && !closed) {
      const close = lower.indexOf(`</${tag}`, j)
      el.text = html.slice(j, close === -1 ? n : close)
      const end = close === -1 ? -1 : html.indexOf('>', close)
      i = end === -1 ? n : end + 1
      continue
    }
    if (!VOID.has(tag) && !closed) cur = el
    i = j
  }
  return root
}

/** The text of a node and everything inside it, spaces folded. */
export function textOf(node: PageNode): string {
  const parts: string[] = [node.text]
  for (const c of node.children) parts.push(textOf(c))
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/** A selector outside the fake's subset (see the header). */
export class SelectorError extends Error {
  override name = 'SelectorError'
}

type Op = 'has' | '=' | '*=' | '^=' | '$=' | '~='

interface Compound {
  tag: string | null
  ids: string[]
  classes: string[]
  attrs: { name: string; op: Op; value: string }[]
}

/** One complex selector, outermost first, each with how it joins the one before. */
type Complex = { compound: Compound; join: ' ' | '>' }[]

const compiled = new Map<string, Complex[]>()

function compile(selector: string): Complex[] {
  const known = compiled.get(selector)
  if (known !== undefined) return known
  const s = selector
  let i = 0
  const fail = (): never => {
    throw new SelectorError('A selector is outside what the fake browser reads.')
  }
  const ws = () => {
    while (i < s.length && SPACE.test(s[i] ?? '')) i++
  }
  const ident = (): string => {
    const m = /^-?[A-Za-z_][\w-]*/.exec(s.slice(i))
    if (m === null) return fail()
    i += m[0].length
    return m[0]
  }
  const compound = (): Compound => {
    const c: Compound = { tag: null, ids: [], classes: [], attrs: [] }
    let any = false
    if (s[i] === '*') {
      i++
      any = true
    } else if (/[A-Za-z]/.test(s[i] ?? '')) {
      c.tag = ident().toLowerCase()
      any = true
    }
    for (;;) {
      const ch = s[i]
      if (ch === '#') {
        i++
        c.ids.push(ident())
      } else if (ch === '.') {
        i++
        c.classes.push(ident())
      } else if (ch === '[') {
        i++
        ws()
        const name = ident().toLowerCase()
        ws()
        let op: Op = 'has'
        let value = ''
        if (s[i] !== ']') {
          const m = /^[*^$~]?=/.exec(s.slice(i))
          if (m === null) return fail()
          op = m[0] as Op
          i += m[0].length
          ws()
          const quote = s[i]
          if (quote === '"' || quote === "'") {
            const end = s.indexOf(quote, i + 1)
            if (end === -1) return fail()
            value = s.slice(i + 1, end)
            i = end + 1
          } else {
            const bare = /^[^\s\]]+/.exec(s.slice(i))
            if (bare === null) return fail()
            value = bare[0]
            i += value.length
          }
          ws()
          if (s[i] !== ']') return fail()
        }
        i++
        c.attrs.push({ name, op, value })
      } else break
      any = true
    }
    return any ? c : fail()
  }
  const list: Complex[] = []
  for (;;) {
    ws()
    const parts: Complex = []
    let join: ' ' | '>' = ' '
    for (;;) {
      parts.push({ compound: compound(), join })
      const before = i
      ws()
      if (i >= s.length || s[i] === ',') break
      if (s[i] === '>') {
        i++
        ws()
        join = '>'
      } else if (i > before) join = ' '
      else fail()
    }
    list.push(parts)
    if (i >= s.length) break
    i++
  }
  compiled.set(selector, list)
  return list
}

function fits(el: PageNode, c: Compound): boolean {
  if (c.tag !== null && el.tag !== c.tag) return false
  for (const id of c.ids) if (el.attrs.get('id') !== id) return false
  if (c.classes.length > 0) {
    const classes = (el.attrs.get('class') ?? '').split(/\s+/)
    if (!c.classes.every((k) => classes.includes(k))) return false
  }
  for (const a of c.attrs) {
    const v = el.attrs.get(a.name)
    if (v === undefined) return false
    const ok =
      a.op === 'has' ||
      (a.op === '=' && v === a.value) ||
      (a.op === '*=' && a.value !== '' && v.includes(a.value)) ||
      (a.op === '^=' && a.value !== '' && v.startsWith(a.value)) ||
      (a.op === '$=' && a.value !== '' && v.endsWith(a.value)) ||
      (a.op === '~=' && v.split(/\s+/).includes(a.value))
    if (!ok) return false
  }
  return true
}

const isElement = (n: PageNode | null): n is PageNode => n !== null && n.tag !== '#root'

function fitsComplex(el: PageNode, parts: Complex, k: number): boolean {
  const part = parts[k]
  if (part === undefined || !fits(el, part.compound)) return false
  if (k === 0) return true
  if (part.join === '>') return isElement(el.parent) && fitsComplex(el.parent, parts, k - 1)
  for (let p = el.parent; isElement(p); p = p.parent) if (fitsComplex(p, parts, k - 1)) return true
  return false
}

/** Whether `el` matches `selector`, in the whole page (a SelectorError for one it can't read). */
export const matches = (el: PageNode, selector: string): boolean =>
  compile(selector).some((parts) => fitsComplex(el, parts, parts.length - 1))

/** Every element inside `node` that matches `selector`, in the page's order. */
export function queryAll(node: PageNode, selector: string): PageNode[] {
  compile(selector)
  const out: PageNode[] = []
  const walk = (n: PageNode) => {
    for (const c of n.children) {
      if (matches(c, selector)) out.push(c)
      walk(c)
    }
  }
  walk(node)
  return out
}

/** `el` or the nearest element around it that matches `selector`, or null. */
export function closest(el: PageNode, selector: string): PageNode | null {
  for (let e: PageNode | null = el; isElement(e); e = e.parent) if (matches(e, selector)) return e
  return null
}

/**
 * Whether an element can be seen: it and everything around it has a box, as the page's layout
 * decides without painting. The fake reads only what a hand-written page says of itself: the
 * `hidden` attribute, an inline `display: none` or `visibility: hidden`, and a hidden input.
 */
export function seen(el: PageNode): boolean {
  for (let e: PageNode | null = el; isElement(e); e = e.parent) {
    if (e.attrs.has('hidden')) return false
    const style = (e.attrs.get('style') ?? '').replace(/\s+/g, '').toLowerCase()
    if (style.includes('display:none') || style.includes('visibility:hidden')) return false
    if (e.tag === 'input' && (e.attrs.get('type') ?? '').toLowerCase() === 'hidden') return false
  }
  return true
}
