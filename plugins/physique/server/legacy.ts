// v0.1's Physique files (widgets\physique\physique-widget.ps1), read and written the way v0.1
// does, so a shadow import mirrors them and an export can be read by v0.1 again after a
// rollback. JSON is compared by value: v0.1 reads it with ConvertFrom-Json, so PowerShell's
// ConvertTo-Json layout doesn't need copying.

/** v0.1's built-in judge prompt ($DEFPROMPT), used until the owner saves one. */
export const DEFAULT_PROMPT =
  'You are a constructive fitness coach and stylist. Score shoulders/arms, chest, back width, midsection, grooming, and overall out of 10. Then give: top 3 training/diet priorities, grooming advice, and fashion advice. If a photo shows an outfit, critique the outfit. Return JSON with scores, physique_notes, grooming, fashion, priorities.'

/** v0.1's built-in focus list ($FOCUS), shown before any judgement. */
export const DEFAULT_FOCUS = ['Training consistency', 'Nutrition', 'Grooming']

/** Where v0.1 keeps things, under Documents\Physique (also the export's layout). */
export const CHECKINS_FILE = 'checkins.json'
export const INSPIRATION_FILE = 'inspiration.json'
export const SETTINGS_FILE = 'settings.json'
export const PROMPT_FILE = 'prompt.txt'
export const PHOTOS = 'photos'
export const INSPIRATION = 'inspiration'
export const ARCHIVE = 'inspiration/archive'

/** The image files v0.1 accepts ($IMGX), by extension. */
export const IMAGE_FILE = /\.(jpe?g|png|bmp|gif|webp|tiff?|heic)$/i

export type Entry = Record<string, unknown>

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')

/**
 * A JSON list as v0.1 writes it (one entry may come back as a bare object), keeping entries
 * that have `key`, as v0.1's LoadData and LoadInspo do. Throws on bad JSON.
 */
export function parseList(bytes: Uint8Array, key: 'date' | 'file'): Entry[] {
  const raw = text(bytes).trim()
  if (raw === '') return []
  const json: unknown = JSON.parse(raw)
  const list = Array.isArray(json) ? json : [json]
  return list.filter(
    (e): e is Entry =>
      e !== null && typeof e === 'object' && !Array.isArray(e) && Boolean((e as Entry)[key]),
  )
}

/** settings.json's compare_inspiration, or null when the file or the value isn't there. */
export function parseCompare(bytes: Uint8Array | null): boolean | null {
  if (bytes === null) return null
  try {
    const json = JSON.parse(text(bytes)) as { compare_inspiration?: unknown }
    return json.compare_inspiration === undefined || json.compare_inspiration === null
      ? null
      : Boolean(json.compare_inspiration)
  } catch {
    return null
  }
}

/** default-focus.txt: one area per non-blank line, or null for none. */
export function parseFocus(bytes: Uint8Array | null): string[] | null {
  if (bytes === null) return null
  const lines = text(bytes)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  return lines.length === 0 ? null : lines
}

/** default-prompt.txt, trimmed, or null for none (v0.1 ignores an empty one). */
export function parsePrompt(bytes: Uint8Array | null): string | null {
  if (bytes === null) return null
  const t = text(bytes).trim()
  return t === '' ? null : t
}

/** An entry's photo names: v0.1 writes an array, but one name may come back as a string. */
export function photosOf(entry: Entry): string[] {
  const p = entry.photos
  if (typeof p === 'string') return p === '' ? [] : [p]
  if (!Array.isArray(p)) return []
  return p.filter((x): x is string => typeof x === 'string' && x !== '')
}

export const renderList = (list: readonly Entry[]): string => `${JSON.stringify(list, null, 2)}\n`

/** Deep equality of parsed JSON, as v0.1 would see it. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  }
  if (typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)) {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => sameJson((a as Entry)[k], (b as Entry)[k]))
  }
  return false
}

function parts(at: Date, timeZone: string): Record<string, string> {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
}

/** "20261031-071500": v0.1's file-name stamp (Get-Date -f 'yyyyMMdd-HHmmss'), in the zone. */
export function stamp(at: Date, timeZone: string): string {
  const p = parts(at, timeZone)
  return `${p.year ?? ''}${p.month ?? ''}${p.day ?? ''}-${p.hour ?? ''}${p.minute ?? ''}${p.second ?? ''}`
}

/** "2026-10-31T07:15:00.123-06:00": local time with its offset, as v0.1's (Get-Date).ToString('o'). */
export function localIso(at: Date, timeZone: string): string {
  const p = parts(at, timeZone)
  const local = `${p.year ?? ''}-${p.month ?? ''}-${p.day ?? ''}T${p.hour ?? ''}:${p.minute ?? ''}:${p.second ?? ''}`
  const offset = Math.round(
    (Date.parse(`${local}Z`) - Math.floor(at.getTime() / 1000) * 1000) / 60_000,
  )
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const ms = String(at.getUTCMilliseconds()).padStart(3, '0')
  return `${local}.${ms}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** A file name to keep as v0.1's "original": no folders, at most 200 characters. */
export const cleanName = (name: string | undefined): string =>
  (name ?? '').split(/[\\/]/).pop()?.slice(0, 200) ?? ''
