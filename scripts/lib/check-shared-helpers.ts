// A plugin rule `pnpm check` runs (#1152): a plugin file doesn't define its own copy of a helper
// a shared package exports: @silas/sdk's text helpers (packages/sdk/src/text.ts) and command
// reply, and @silas/ui's hooks (packages/ui/src/hooks.ts). A fix to one then reaches every
// portal; before, each portal wrote its own and some cut an emoji in half (DC-22 moved more).
// scripts/lib/check-plugins.ts calls this on every source file of every plugin.

/**
 * Each helper a plugin imports instead of defining, with the package that exports it. A name
 * joins only once no plugin keeps a copy of its own.
 */
export const SHARED_HOMES = {
  oneLine: '@silas/sdk',
  squash: '@silas/sdk',
  clamp: '@silas/sdk',
  noLinks: '@silas/sdk',
  answering: '@silas/sdk',
  useFocusRing: '@silas/ui',
} as const

type SharedHelper = keyof typeof SHARED_HOMES

/** The shared helpers' names. */
export const SHARED_HELPERS = Object.keys(SHARED_HOMES) as SharedHelper[]

/** The shared helpers one package exports, in SHARED_HOMES' order. */
const exportedBy = (home: string) => SHARED_HELPERS.filter((name) => SHARED_HOMES[name] === home)

const NAMES = SHARED_HELPERS.join('|')

/**
 * A statement that defines one of the names: a function, or a `const`, `let` or `var`, at the
 * start of a line (indented or not, exported or not). A longer name (`clampHue`, `oneLineText`)
 * is not one of them, and neither is a property, a parameter or an import.
 */
const DEFINES = new RegExp(
  String.raw`^[ \t]*(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function(?:\s+|\s*\*\s*)|(?:const|let|var)\s+)(${NAMES})(?![\w$])`,
  'gm',
)

/** The source without its block comments, so an example inside one isn't read as code. */
const withoutBlockComments = (source: string) => source.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1')

/** A test or a test's helper, by its path inside the plugin's folder ("/" separators). */
const isTest = (file: string) => file.startsWith('test/') || /\.test\.[cm]?tsx?$/.test(file)

/** The shared helpers' names `source` defines for itself, each once, in the order found. */
export function sharedHelpersDefined(source: string): string[] {
  const found = [...withoutBlockComments(source).matchAll(DEFINES)].map((m) => m[1] ?? '')
  return [...new Set(found)]
}

/**
 * Problems with one plugin file, `file` being its path inside plugins/<id>/. Tests are left
 * alone: a test may name a value whatever it likes.
 */
export function sharedHelperProblems(file: string, source: string): string[] {
  if (isTest(file)) return []
  return sharedHelpersDefined(source).map((name) => {
    const home = SHARED_HOMES[name as SharedHelper]
    return `${file} defines its own "${name}"; import { ${name} } from '${home}' instead (it exports ${exportedBy(home).join(', ')}), or give a helper that works differently a name that says how`
  })
}
