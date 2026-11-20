// `pnpm lint`'s arguments (scripts/lint.ts): whether they name files or folders to lint. A value
// that follows one of ESLint's options that take a value (`--cache-location .eslintcache`,
// `-c eslint.config.js`) is that option's, not a path to lint, even when it names a file.

/** ESLint's options that take the next argument as their value. */
const TAKES_VALUE = new Set([
  '-c',
  '--config',
  '--cache-location',
  '--cache-strategy',
  '--concurrency',
  '--flag',
  '-f',
  '--format',
  '--ignore-pattern',
  '--max-warnings',
  '-o',
  '--output-file',
  '--parser',
  '--parser-options',
  '--plugin',
  '--rule',
  '--resolve-plugins-relative-to',
])

/** Whether `args` name a file or folder (one `exists` finds) other than an option's value. */
export function namesPaths(args: readonly string[], exists: (arg: string) => boolean): boolean {
  return args.some(
    (arg, i) => !arg.startsWith('-') && !TAKES_VALUE.has(args[i - 1] ?? '') && exists(arg),
  )
}
