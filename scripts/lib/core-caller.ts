// Finds the `core` caller kind (ADR-0036 decision 6). It reaches an internal action, which only
// core's own code may call, so it may be written only in the core files allow-listed here; tests
// may write it too, since they ship nowhere. It is a tripwire for the plain way of writing a
// caller, not a proof: an allow-listed file keeps its caller to itself (never exported), and a
// reviewer reads any new way of building one.

export interface CoreCallerFinding {
  file: string
  line: number
}

/**
 * A `kind` field set to "core", in any quotes, with its key bare or quoted: what a core caller is
 * written with. A class's or an interface's `readonly` field of that kind (the AI ledger's own)
 * isn't a caller.
 */
const CORE_KIND = /(?<!readonly\s+)(?:\bkind|'kind'|"kind")\s*:\s*(['"`])core\1/g

/** A line that is all comment: a doc comment's or a `//` line. */
const COMMENT = /^\s*(\/\/|\/\*\*|\*)/

/** The core files that may call an internal action. Paths use git's forward slashes. */
export const CORE_CALLER_ALLOWED: readonly RegExp[] = [
  // The route the shell's own process posts PC samples to (#510).
  /^apps\/core\/src\/http\/routes\/activity\.ts$/,
  // The owner's own location shared over Telegram, handed to the presence portal (#509).
  /^apps\/core\/src\/telegram\/location\.ts$/,
]

/** Test files ship nowhere, so they may call as core; fixtures and helpers may not. */
const TESTS = /\.test\.tsx?$/

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/

export function scanCoreCaller(file: string, text: string): CoreCallerFinding[] {
  if (!CODE.test(file) || TESTS.test(file) || CORE_CALLER_ALLOWED.some((re) => re.test(file))) {
    return []
  }
  const lines = text.split('\n')
  const findings: CoreCallerFinding[] = []
  // Over the whole text, so a field split across lines is found too.
  for (const match of text.matchAll(CORE_KIND)) {
    const line = text.slice(0, match.index).split('\n').length
    if (!COMMENT.test(lines[line - 1] ?? '')) findings.push({ file, line })
  }
  return findings
}
