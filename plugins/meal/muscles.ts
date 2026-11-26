// Which muscle groups a split day's name stands for, for the body figure on Meal's calendar (the
// owner's ask, 2026-11-26): "Back & Traps" lights the back and the traps, "Push" the chest, the
// shoulders and the triceps. Plain gym words only, no AI and nothing of the owner's: a name that
// says none of them lights nothing, and the caller decides what a trained day with no muscle
// shows. No server code here, so the widget imports it.

/** The groups the figure can light (ui/figure.tsx draws one plate or more for each). */
export const MUSCLES = [
  'traps',
  'shoulders',
  'chest',
  'back',
  'biceps',
  'triceps',
  'forearms',
  'abs',
  'glutes',
  'quads',
  'hamstrings',
  'calves',
] as const
export type Muscle = (typeof MUSCLES)[number]

const UPPER: Muscle[] = ['chest', 'back', 'shoulders', 'traps', 'biceps', 'triceps']
const LEGS: Muscle[] = ['quads', 'hamstrings', 'glutes', 'calves']

/** A word or more of a split day's name, and what it lights. The first rows are whole regions. */
const WORDS: [RegExp, readonly Muscle[]][] = [
  [/\b(full|whole|total) ?body\b/, MUSCLES],
  [/\bupper\b/, UPPER],
  [/\b(lower|legs?)\b/, LEGS],
  [/\bpush\b/, ['chest', 'shoulders', 'triceps']],
  [/\bpull\b/, ['back', 'traps', 'biceps']],
  [/\b(chest|pecs?)\b/, ['chest']],
  [/\b(back|lats?)\b/, ['back']],
  [/\b(traps?|trapezius)\b/, ['traps']],
  [/\b(shoulders?|delts?|deltoids?)\b/, ['shoulders']],
  [/\barms?\b/, ['biceps', 'triceps', 'forearms']],
  [/\b(biceps?|bis)\b/, ['biceps']],
  [/\b(triceps?|tris)\b/, ['triceps']],
  [/\bforearms?\b/, ['forearms']],
  [/\b(abs?|core|abdominals?)\b/, ['abs']],
  [/\bglutes?\b/, ['glutes']],
  [/\b(quads?|quadriceps)\b/, ['quads']],
  [/\b(hams?|hamstrings?)\b/, ['hamstrings']],
  [/\b(calf|calves)\b/, ['calves']],
]

/** A name as plain words: lower case, "&" as "and", anything else between words a space. */
const wordsOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    // "Lower back" and "upper back" are the back, not the legs or the whole upper body.
    .replace(/\blower back\b/g, 'back')
    .replace(/\bupper back\b/g, 'back traps')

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
