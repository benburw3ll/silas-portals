// How Quit That compares what the owner calls a habit or a product (#1164, #1356): case, spacing
// and end punctuation ignored, then a singular or plural form. Habits and products share it, so
// one name means one thing across both.

/** How names, aliases and messages are compared: case, spacing and end punctuation ignored. */
export const normalize = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.!?…,;:]+$/u, '')

/** A name as it is kept: trimmed, its inner spaces one each. */
export const tidyName = (s: string): string => s.trim().replace(/\s+/g, ' ')

/**
 * A normalized ref's singular and plural forms (#1164): a trailing "s" or "es" dropped or added,
 * so "zorble" also reads as "zorbles" and "cigarettes" as "cigarette". Nothing fuzzier.
 */
export function wordForms(key: string): string[] {
  const forms = new Set([`${key}s`, `${key}es`])
  if (key.endsWith('s')) forms.add(key.slice(0, -1))
  if (key.endsWith('es')) forms.add(key.slice(0, -2))
  forms.delete(key)
  forms.delete('')
  return [...forms]
}

/**
 * The one item `ref` names among `list`, by `find()`'s rules: an exact name or alias first, then
 * a singular or plural form, but only when exactly one item has it. Several exact matches (two
 * habits' products carried over with one name) name none.
 */
export function byName<T extends { name: string; aliases: readonly string[] }>(
  list: readonly T[],
  ref: string,
): T | undefined {
  const key = normalize(ref)
  if (key === '') return undefined
  const keys = (item: T) => [item.name, ...item.aliases].map(normalize)
  const exact = list.filter((item) => keys(item).includes(key))
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined
  const forms = new Set(wordForms(key))
  const byForm = list.filter((item) => keys(item).some((n) => forms.has(n)))
  return byForm.length === 1 ? byForm[0] : undefined
}
