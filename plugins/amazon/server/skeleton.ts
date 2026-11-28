// A changed page's skeleton (#1017): when an order page reads as one but gives no order, or a
// card on it is in a shape the reader doesn't know, the page's structure goes to a file in the
// home's log folder so the reader can be fixed without anyone's orders being seen. Structure
// only: each element's tag and its class names, with its depth. No text, no attribute value
// (no id, no link, no picture, no data- value), and a class name holding a digit or mixed case
// is masked, so a per-session token can't ride along. At most MAX_SKELETON_BYTES. The file's name is the
// portal's own constant, never anything from the page. It is the one file the portal writes
// outside its tables, blobs and secrets, under the home's log folder as #1017 asks: a diagnostic
// with no owner content, never read back by the portal.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginContext } from '@silas/sdk'
import { attr, parseHtml, walk } from './html.ts'

/** The most a skeleton holds. */
export const MAX_SKELETON_BYTES = 200 * 1024

/** The pages a skeleton is written for, each to its own file: a fill's stopped product page too. */
export type SkeletonKind = 'orders' | 'order-details' | 'cart' | 'product'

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

/**
 * The page's structure: one line per element, `<depth>:<tag>.<class>.<class>`, in document
 * order, and nothing else of the page. Cut at MAX_SKELETON_BYTES with a last line saying so.
 */
export function skeletonOf(html: string): string {
  const lines: string[] = []
  let bytes = 0
  for (const { el, depth } of walk(parseHtml(html))) {
    const classes = (attr(el, 'class') ?? '')
      .split(/\s+/)
      .slice(0, 20)
      .map(classWord)
      .filter((c): c is string => c !== null)
    const line = `${String(Math.min(depth, 999))}:${[tagWord(el.tagName), ...classes].join('.')}`
    // Tags and class words are ASCII: a character is a byte.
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
