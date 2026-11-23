// A plugin rule `pnpm check` runs (#1152): a plugin file doesn't define its own `oneLine`,
// `squash` or `clamp`. @silas/sdk exports the three (packages/sdk/src/text.ts), so a fix to one
// reaches every portal; before, each portal wrote its own and some cut an emoji in half.
// scripts/lib/check-plugins.ts calls this on every source file of every plugin.

/** The helpers @silas/sdk exports, which a plugin imports instead of defining. */
export const SHARED_HELPERS = ['oneLine', 'squash', 'clamp'] as const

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
  return sharedHelpersDefined(source).map(
    (name) =>
      `${file} defines its own "${name}"; import { ${name} } from '@silas/sdk' instead (it exports ${SHARED_HELPERS.join(', ')}), or give a helper that works differently a name that says how`,
  )
}
