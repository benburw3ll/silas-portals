// Physique's files in v0.1's layout (its physique-widget.ps1), for the owner's export folders,
// and v0.1's defaults and naming.

/** v0.1's built-in judge prompt ($DEFPROMPT), used until the owner saves one. */
export const DEFAULT_PROMPT =
  'You are a constructive fitness coach and stylist. Score shoulders/arms, chest, back width, midsection, grooming, and overall out of 10. Then give: top 3 training/diet priorities, grooming advice, and fashion advice. If a photo shows an outfit, critique the outfit. Return JSON with scores, physique_notes, grooming, fashion, priorities.'

/** v0.1's built-in focus list ($FOCUS), shown before any judgement. */
export const DEFAULT_FOCUS = ['Training consistency', 'Nutrition', 'Grooming']

/** The export's layout, as v0.1 kept things under Documents\Physique. */
export const CHECKINS_FILE = 'checkins.json'
export const INSPIRATION_FILE = 'inspiration.json'
export const SETTINGS_FILE = 'settings.json'
export const PROMPT_FILE = 'prompt.txt'
export const PHOTOS = 'photos'
export const INSPIRATION = 'inspiration'
export const ARCHIVE = 'inspiration/archive'

export type Entry = Record<string, unknown>

/** An entry's photo names: v0.1 writes an array, but one name may come back as a string. */
export function photosOf(entry: Entry): string[] {
  const p = entry.photos
  if (typeof p === 'string') return p === '' ? [] : [p]
  if (!Array.isArray(p)) return []
  return p.filter((x): x is string => typeof x === 'string' && x !== '')
}

/** An entry's kind (#682): only "candid" is candid, so one saved before kinds is a check-in. */
export const kindOf = (entry: Entry): 'checkin' | 'candid' =>
  entry.kind === 'candid' ? 'candid' : 'checkin'

export const renderList = (list: readonly Entry[]): string => `${JSON.stringify(list, null, 2)}\n`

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

/** "2026-10-31T07:15:00.123+01:00": local time with its offset, as v0.1's (Get-Date).ToString('o'). */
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
