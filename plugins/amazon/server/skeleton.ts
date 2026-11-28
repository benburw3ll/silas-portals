// A changed page's skeleton (#1017, #1340): when an order page reads as one but gives no order, a
// card on it is in a shape the reader doesn't know, or a fill's act stopped on a product page,
// the page's structure goes to a file in the home's log folder so the reader can be fixed without
// anyone's orders being seen. Structure only: each element's tag, its class names and its depth;
// its `id`; a form's `action` path; an input's, a button's or a link's `name`, `type` and
// `role`; and a link's path when it leads to a cart. A class name holding a digit or mixed case is
// masked, and in every kept attribute a run of 6 or more letters and digits that holds a digit
// (an order id, a product id, an offer id, a session token) is "#", so none can ride along. Never
// a text, a `value`, a `title`, an `aria-label`, an `alt`, a query string or any other attribute.
// At most MAX_SKELETON_BYTES. The file's name is the portal's own constant, never anything from
// the page. It is the one file the portal writes outside its tables, blobs and secrets, under the
// home's log folder as #1017 asks: a diagnostic with no owner content, never read back.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginContext } from '@silas/sdk'
import { attr, parseHtml, walk, type Element } from './html.ts'

/**
 * The most a skeleton holds. Kept at 200 KB with the attributes added (#1340): the inside of an
 * `svg` (icons' paths) is left out to make room, as the walk already leaves out scripts and styles.
 */
export const MAX_SKELETON_BYTES = 200 * 1024

/**
 * The pages a skeleton is written for, each to its own file. A fill writes one per stop and store
 * kind (#1340): the product page a press left that showed no confirmation, and the product page
 * that showed no add control, each for a local-market store and for the main store.
 */
export const SKELETON_KINDS = [
  'orders',
  'order-details',
  'cart',
  'product-not-confirmed-local',
  'product-not-confirmed-main',
  'product-missing-local',
  'product-missing-main',
] as const
export type SkeletonKind = (typeof SKELETON_KINDS)[number]

/** How a skeleton is written: to the home's log folder, or a test's stand-in. */
export type WriteSkeleton = (ctx: PluginContext, kind: SkeletonKind, text: string) => Promise<void>

/**
 * A class name as the skeleton keeps it: a plain one as it is; one with a digit, or a capital
 * after a small letter (a widget's or a session's token, `aBcDeF`), as "#".
 */
const classWord = (word: string): string | null => {
  if (word === '') return null
  if (/\d/.test(word) || /[a-z][A-Z]/.test(word)) return '#'
  return /^[A-Za-z_-][A-Za-z_-]{0,59}$/.test(word) ? word : '?'
}

/** A tag name as the skeleton keeps it. */
const tagWord = (tag: string): string => (/^[a-z][a-z0-9-]{0,30}$/.test(tag) ? tag : '?')

/** The longest attribute a skeleton line keeps, once masked. */
const MAX_ATTR_CHARS = 80

/**
 * An attribute as the skeleton keeps it (#1340): every run of 6 or more letters and digits that
 * holds a digit as "#", any character but a letter, a digit or `_ . / = - :` as "?", at most
 * MAX_ATTR_CHARS; null when empty.
 */
export const attrWord = (raw: string): string | null => {
  const kept = raw
    .trim()
    .replace(/[A-Za-z0-9]{6,}/g, (run) => (/\d/.test(run) ? '#' : run))
    .replace(/[^A-Za-z0-9_./=:#-]/g, '?')
    .slice(0, MAX_ATTR_CHARS)
  return kept === '' ? null : kept
}

/** An address's path alone: no scheme, no host, no query string, no fragment. */
const pathOf = (raw: string): string => {
  const bare = raw.trim().split(/[?#]/)[0] ?? ''
  const absolute = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)?$/i.exec(bare)
  return absolute === null ? bare : (absolute[1] ?? '/')
}

/** The tags whose `name`, `type` and `role` a line keeps. */
const CONTROLS: ReadonlySet<string> = new Set(['input', 'button', 'a'])

/** An element's kept attributes, CSS-like: `#id`, then `[name=…]` pieces. */
function attrsOf(el: Element): string {
  const out: string[] = []
  const id = attrWord(attr(el, 'id') ?? '')
  if (id !== null) out.push(`#${id}`)
  const put = (name: string, raw: string | null) => {
    const v = raw === null ? null : attrWord(raw)
    if (v !== null) out.push(`[${name}=${v}]`)
  }
  if (el.tagName === 'form') put('action', pathOf(attr(el, 'action') ?? ''))
  if (CONTROLS.has(el.tagName)) {
    put('name', attr(el, 'name'))
    put('type', attr(el, 'type'))
    put('role', attr(el, 'role'))
  }
  if (el.tagName === 'a') {
    const path = pathOf(attr(el, 'href') ?? '')
    if (path.includes('/cart/')) put('href', path)
  }
  return out.join('')
}

/**
 * The page's structure: one line per element, `<depth>:<tag>.<class>.<class>#<id>[<name>=<v>]`,
 * in document order, and nothing else of the page. Cut at MAX_SKELETON_BYTES with a last line
 * saying so.
 */
export function skeletonOf(html: string): string {
  const lines: string[] = []
  let bytes = 0
  let svgAt: number | null = null
  for (const { el, depth } of walk(parseHtml(html))) {
    // An svg's own line stays; its inside (an icon's shapes) never says what a control is.
    if (svgAt !== null && depth > svgAt) continue
    svgAt = el.tagName === 'svg' ? depth : null
    const classes = (attr(el, 'class') ?? '')
      .split(/\s+/)
      .slice(0, 20)
      .map(classWord)
      .filter((c): c is string => c !== null)
    const line = `${String(Math.min(depth, 999))}:${[tagWord(el.tagName), ...classes].join('.')}${attrsOf(el)}`
    // Tags, class words and masked attributes are ASCII: a character is a byte.
    if (bytes + line.length + 1 > MAX_SKELETON_BYTES - 16) {
      lines.push('(cut)')
      break
    }
    lines.push(line)
    bytes += line.length + 1
  }
  return `${lines.join('\n')}\n`
}

/** Writes a skeleton to `<home>\logs\amazon-<kind>.skeleton.txt`; nothing with no data home. */
export const writeSkeletonFile: WriteSkeleton = async (ctx, kind, text) => {
  if (ctx.dataHome === null) return
  const dir = join(ctx.dataHome, 'logs')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `amazon-${kind}.skeleton.txt`), text, 'utf8')
}

/** Makes the skeleton of a page and writes it; a failure to write is logged, never thrown. */
export async function keepSkeleton(
  ctx: PluginContext,
  write: WriteSkeleton,
  kind: SkeletonKind,
  html: string,
): Promise<void> {
  try {
    const text = skeletonOf(html)
    await write(ctx, kind, text)
    ctx.log.info({ kind, bytes: text.length }, 'page skeleton written')
  } catch (err) {
    ctx.log.warn(
      { kind, err: err instanceof Error ? err.name : 'unknown' },
      'page skeleton not written',
    )
  }
}
