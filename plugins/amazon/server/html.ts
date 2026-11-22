// A small reader over parse5's tree for the pages the owner's browser fetched (ADR-0051): the
// elements a selector names, an element's text and its attributes. Pure: no ctx, no I/O, and
// nothing in a page runs. Selectors are a narrow subset of CSS, enough for pages.ts's table:
// `tag#id.class[attr][attr=value][attr^=value]`, joined by spaces for "inside of". Nothing else
// (no `>`, `+`, `:not`), so a selector says exactly what it matches.
import { parse, type DefaultTreeAdapterMap } from 'parse5'

export type Element = DefaultTreeAdapterMap['element']
type Parent = DefaultTreeAdapterMap['parentNode']

interface Attr {
  name: string
  op: 'has' | 'is' | 'starts'
  value: string
}

interface Compound {
  tag: string | null
  id: string | null
  classes: string[]
  attrs: Attr[]
}

const COMPOUND = /^([a-z][a-z0-9]*)?((?:[#.][\w-]+|\[[\w-]+(?:\^?=[^\]]*)?\])*)$/i
const PART = /([#.])([\w-]+)|\[([\w-]+)(?:(\^?=)([^\]]*))?\]/g

const parsed = new Map<string, Compound[]>()

/** A selector's compounds, outermost first; it throws on a shape the subset doesn't read. */
function compile(selector: string): Compound[] {
  const known = parsed.get(selector)
  if (known !== undefined) return known
  const out = selector
    .trim()
    .split(/\s+/)
    .map((piece) => {
      const m = COMPOUND.exec(piece)
      if (m === null) throw new Error(`selector "${selector}" is outside the subset`)
      const c: Compound = { tag: m[1]?.toLowerCase() ?? null, id: null, classes: [], attrs: [] }
      for (const p of (m[2] ?? '').matchAll(PART)) {
        if (p[1] === '#') c.id = p[2] ?? null
        else if (p[1] === '.') c.classes.push(p[2] ?? '')
        else {
          const value = (p[5] ?? '').replace(/^["']|["']$/g, '')
          c.attrs.push({
            name: (p[3] ?? '').toLowerCase(),
            op: p[4] === '=' ? 'is' : p[4] === '^=' ? 'starts' : 'has',
            value,
          })
        }
      }
      return c
    })
  parsed.set(selector, out)
  return out
}

const isElement = (n: DefaultTreeAdapterMap['childNode']): n is Element => 'tagName' in n

/** An attribute's value, or null when the element has none. */
export const attr = (el: Element, name: string): string | null =>
  el.attrs.find((a) => a.name === name)?.value ?? null

const classesOf = (el: Element): Set<string> => new Set((attr(el, 'class') ?? '').split(/\s+/))

function matches(el: Element, c: Compound): boolean {
  if (c.tag !== null && el.tagName !== c.tag) return false
  if (c.id !== null && attr(el, 'id') !== c.id) return false
  if (c.classes.length > 0) {
    const has = classesOf(el)
    if (!c.classes.every((k) => has.has(k))) return false
  }
  return c.attrs.every((a) => {
    const v = attr(el, a.name)
    if (v === null) return false
    return a.op === 'has' || (a.op === 'is' ? v === a.value : v.startsWith(a.value))
  })
}

/** Every element under `root`, in document order (a <template>'s content included). */
function* descendants(root: Parent): Generator<Element> {
  const stack: DefaultTreeAdapterMap['childNode'][] = [...root.childNodes].reverse()
  while (stack.length > 0) {
    const n = stack.pop()
    if (n === undefined || !isElement(n)) continue
    yield n
    const kids = n.tagName === 'template' ? (n as DefaultTreeAdapterMap['template']).content : n
    for (let i = kids.childNodes.length - 1; i >= 0; i -= 1) {
      const kid = kids.childNodes[i]
      if (kid !== undefined) stack.push(kid)
    }
  }
}

/** Every element under `root` the selector matches, in document order. */
export function all(root: Parent, selector: string): Element[] {
  const [head, ...rest] = compile(selector)
  if (head === undefined) return []
  let found = [...descendants(root)].filter((el) => matches(el, head))
  for (const c of rest) {
    const next = new Set<Element>()
    for (const el of found) for (const d of descendants(el)) if (matches(d, c)) next.add(d)
    found = [...descendants(root)].filter((el) => next.has(el))
  }
  return found
}

/** The first element under `root` the selector matches, or null. */
export const first = (root: Parent, selector: string): Element | null =>
  all(root, selector)[0] ?? null

/** Whether anything under `root` matches. */
export const has = (root: Parent, selector: string): boolean => first(root, selector) !== null

const SKIP = new Set(['script', 'style', 'noscript', 'template'])

/** The most characters text() reads by default: more than any name or price a reader keeps. */
export const TEXT_CHARS = 4000

/**
 * An element's text, its runs of white space made one space, trimmed, at most `most` characters.
 * Scripts are skipped. It walks with a stack of its own, so no page, however deep, overflows the
 * call stack, and it stops reading once it has enough.
 */
export function text(el: Element | null, most = TEXT_CHARS): string {
  if (el === null) return ''
  const parts: string[] = []
  let length = 0
  const stack: DefaultTreeAdapterMap['childNode'][] = [...el.childNodes].reverse()
  while (stack.length > 0 && length <= most) {
    const n = stack.pop()
    if (n === undefined) continue
    if (n.nodeName === '#text') {
      const value = (n as DefaultTreeAdapterMap['textNode']).value
      parts.push(value)
      length += value.length + 1
    } else if (isElement(n) && !SKIP.has(n.tagName)) {
      for (let i = n.childNodes.length - 1; i >= 0; i -= 1) {
        const kid = n.childNodes[i]
        if (kid !== undefined) stack.push(kid)
      }
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, most)
}

/** Every element under `root` with its depth below it (1 for a child), in document order. */
export function* walk(root: Parent): Generator<{ el: Element; depth: number }> {
  const stack: { node: DefaultTreeAdapterMap['childNode']; depth: number }[] = []
  for (let i = root.childNodes.length - 1; i >= 0; i -= 1) {
    const kid = root.childNodes[i]
    if (kid !== undefined) stack.push({ node: kid, depth: 1 })
  }
  while (stack.length > 0) {
    const top = stack.pop()
    if (top === undefined || !isElement(top.node)) continue
    yield { el: top.node, depth: top.depth }
    if (SKIP.has(top.node.tagName)) continue
    for (let i = top.node.childNodes.length - 1; i >= 0; i -= 1) {
      const kid = top.node.childNodes[i]
      if (kid !== undefined) stack.push({ node: kid, depth: top.depth + 1 })
    }
  }
}

/** Whether `el` lies inside an element `inside` holds, walking up at most `most` parents. */
export function within(el: Element, inside: ReadonlySet<Element>, most = 10_000): boolean {
  let at: unknown = el.parentNode
  for (let i = 0; i < most; i += 1) {
    // The document, a template's content or nothing: the top.
    if (typeof at !== 'object' || at === null || !('tagName' in at)) return false
    if (inside.has(at as Element)) return true
    at = (at as Element).parentNode
  }
  return false
}

/** The page as a tree. parse5 never throws on bad HTML: it repairs it as a browser would. */
export const parseHtml = (html: string): DefaultTreeAdapterMap['document'] => parse(html)
