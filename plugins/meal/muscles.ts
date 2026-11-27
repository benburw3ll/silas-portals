// Which muscle groups a split day's name stands for, for the body figure on Meal's calendar (the
// owner's ask, 2026-11-26): "Back & Traps" lights the back and the traps, "Push" the chest, the
// front delts and the triceps, "Pull" the lats, the mid back, the traps, the rear delts and the
// biceps. Plain gym words only, no AI and nothing of the owner's: a name that says none of them
// lights nothing, and the caller decides what a trained day with no muscle shows. A word for a
// region ("shoulders", "back", "legs", "core") lights every part of it, so the group names of the
// figure's first drawing still read as they did. No server code here, so the widget imports it.

/** The groups the figure can light (ui/figure.tsx draws one plate or more for each). */
export const MUSCLES = [
  'traps',
  'frontDelts',
  'rearDelts',
  'chest',
  'lats',
  'midBack',
  'lowerBack',
  'biceps',
  'triceps',
  'forearms',
  'abs',
  'obliques',
  'glutes',
  'adductors',
  'quads',
  'hamstrings',
  'calves',
] as const
export type Muscle = (typeof MUSCLES)[number]

const SHOULDERS: Muscle[] = ['frontDelts', 'rearDelts']
const BACK: Muscle[] = ['lats', 'midBack', 'lowerBack']
const CORE: Muscle[] = ['abs', 'obliques']
const LEGS: Muscle[] = ['glutes', 'adductors', 'quads', 'hamstrings', 'calves']
const UPPER: Muscle[] = ['chest', 'lats', 'midBack', ...SHOULDERS, 'traps', 'biceps', 'triceps']

/** A word or more of a split day's name, and what it lights. The first rows are whole regions. */
const WORDS: [RegExp, readonly Muscle[]][] = [
  [/\b(full|whole|total) ?body\b/, MUSCLES],
  [/\bupper\b/, UPPER],
  [/\blower\b/, [...LEGS, 'lowerBack']],
  [/\blegs?\b/, LEGS],
  [/\bpush\b/, ['chest', 'frontDelts', 'triceps']],
  [/\bpull\b/, ['lats', 'midBack', 'traps', 'rearDelts', 'biceps']],
  [/\b(chest|pecs?)\b/, ['chest']],
  [/\bback\b/, BACK],
  [/\blowerback\b/, ['lowerBack']],
  [/\bupperback\b/, ['lats', 'midBack', 'traps']],
  [/\bmidback\b/, ['midBack']],
  [/\blats?\b/, ['lats']],
  [/\b(traps?|trapezius)\b/, ['traps']],
  [/\b(shoulders?|delts?|deltoids?)\b/, SHOULDERS],
  [/\bfrontdelts\b/, ['frontDelts']],
  [/\breardelts\b/, ['rearDelts']],
  [/\barms?\b/, ['biceps', 'triceps', 'forearms']],
  [/\b(biceps?|bis)\b/, ['biceps']],
  [/\b(triceps?|tris)\b/, ['triceps']],
  [/\bforearms?\b/, ['forearms']],
  [/\bcore\b/, CORE],
  [/\b(abs?|abdominals?)\b/, ['abs']],
  [/\bobliques?\b/, ['obliques']],
  [/\bglutes?\b/, ['glutes']],
  [/\b(adductors?|inner thighs?)\b/, ['adductors']],
  [/\b(quads?|quadriceps)\b/, ['quads']],
  [/\b(hams?|hamstrings?)\b/, ['hamstrings']],
  [/\b(calf|calves)\b/, ['calves']],
]

/**
 * A name as plain words: lower case, "&" as "and", anything else between words a space. The
 * two-word parts are joined into one word, so "lower back" is the lower back and never the
 * legs, and "rear delts" are the rear delts and never every delt.
 */
const wordsOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\blower back\b/g, 'lowerback')
    .replace(/\bupper back\b/g, 'upperback')
    .replace(/\b(mid|middle) back\b/g, 'midback')
    .replace(/\b(rear|posterior) delts?\b/g, 'reardelts')
    .replace(/\b(front|anterior) delts?\b/g, 'frontdelts')

/** Whether a logged name is a rest day ("Rest", "Rest day"), as server/training.ts reads it. */
export const isRestName = (name: string): boolean => /^rest( day)?$/.test(wordsOf(name))

/** The groups the split days `names` train, in MUSCLES' order; empty when no name says one. */
export function musclesOf(names: readonly string[]): Muscle[] {
  const lit = new Set<Muscle>()
  for (const name of names) {
    const words = wordsOf(name)
    for (const [word, groups] of WORDS) {
      if (word.test(words)) for (const g of groups) lit.add(g)
    }
  }
  return MUSCLES.filter((m) => lit.has(m))
}
