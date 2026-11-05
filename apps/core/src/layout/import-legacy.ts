// Brings a widget's place and lock over from v0.1's data\layout.json, at its cutover
// (docs/migration/cutover-template.md). v0.1 kept each window's WPF Left/Top: pixels at the
// primary monitor's scale, across the whole virtual screen. They're saved as they are, under the
// setup "legacy", and the shell converts them (apps/desktop/src-tauri/src/layout.rs).
// Idempotent: a place that hasn't changed in v0.1 is left alone, so a second run changes nothing
// and a widget dragged since keeps its newer place. A lock is only brought over if none is saved.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { parseJsonOrUndefined, stripBom } from '../legacy/text.ts'
import { LEGACY_SETUP, type LayoutStore } from './store.ts'

export const LEGACY_LAYOUT_FILE = join('data', 'layout.json')
/** The monitor key of a v0.1 position: it's on the virtual screen, not one monitor. */
export const LEGACY_MONITOR = 'virtual'

const LegacyPosition = z.object({ left: z.number(), top: z.number() })
const LegacyLocks = z.record(z.string(), z.boolean())

/**
 * v0.1 widgets that kept their place in a file of their own instead of layout.json: the meal
 * widget saved its window's Left/Top in its tracker. Used only when layout.json has no place.
 */
export const OWN_PLACE_FILES: Readonly<Record<string, string>> = {
  meal: join('data', 'meal-tracker.json'),
}

const OwnPlace = z.object({ left: z.number(), top: z.number() })

async function ownPlace(
  legacyRoot: string,
  widget: string,
): Promise<z.output<typeof OwnPlace> | undefined> {
  const file = Object.hasOwn(OWN_PLACE_FILES, widget) ? OWN_PLACE_FILES[widget] : undefined
  if (file === undefined) return undefined
  const raw = await readFile(join(legacyRoot, file), 'utf8').catch(() => null)
  if (raw === null) return undefined
  return OwnPlace.safeParse(parseJsonOrUndefined(stripBom(raw))).data
}

export class LegacyLayoutError extends Error {
  override name = 'LegacyLayoutError'
}

export interface LayoutImport {
  widget: string
  position: 'imported' | 'unchanged' | 'none'
  lock: 'imported' | 'kept' | 'none'
}

export async function importLegacyLayout(
  store: LayoutStore,
  legacyRoot: string,
  widgets: readonly string[],
  at = new Date(),
): Promise<LayoutImport[]> {
  const file = join(legacyRoot, LEGACY_LAYOUT_FILE)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new LegacyLayoutError(`No ${LEGACY_LAYOUT_FILE} in ${legacyRoot}.`)
    }
    throw err
  }
  const json = parseJsonOrUndefined(stripBom(raw))
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new LegacyLayoutError(`${file} isn't a JSON object.`)
  }
  const entries = json as Record<string, unknown>
  // A bad locks object loses the locks, not the positions.
  const locks = LegacyLocks.safeParse(entries.locks).data ?? {}

  const results: LayoutImport[] = []
  for (const widget of widgets) {
    const result: LayoutImport = { widget, position: 'none', lock: 'none' }
    const legacy =
      (Object.hasOwn(entries, widget)
        ? LegacyPosition.safeParse(entries[widget]).data
        : undefined) ?? (await ownPlace(legacyRoot, widget))
    if (legacy !== undefined) {
      const saved = (await store.positions(widget)).find((p) => p.setup === LEGACY_SETUP)
      if (saved?.x === legacy.left && saved.y === legacy.top) {
        result.position = 'unchanged'
      } else {
        const position = { setup: LEGACY_SETUP, monitor: LEGACY_MONITOR }
        await store.savePosition(widget, { ...position, x: legacy.left, y: legacy.top }, at)
        result.position = 'imported'
      }
    }
    const locked = Object.hasOwn(locks, widget) ? locks[widget] : undefined
    if (locked !== undefined) {
      if ((await store.lock(widget)) === undefined) {
        await store.setLocked(widget, locked, at)
        result.lock = 'imported'
      } else {
        result.lock = 'kept'
      }
    }
    results.push(result)
  }
  return results
}
