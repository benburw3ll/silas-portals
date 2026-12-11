// Finds the product's old name (ADR-0018). It may stay only in history and in the code that
// adopts an install from before the rename; everywhere else it is Silas Portals, and the
// assistant is Silas.

export interface OldNameFinding {
  file: string
  line: number
}

const OLD_NAME = /widget[\s_-]?butler/i

/** Where the old name may stay. Paths use git's forward slashes. */
export const OLD_NAME_ALLOWED: readonly RegExp[] = [
  // Accepted ADRs up to the rename itself, and the migration records: history.
  /^docs\/adr\/00(0\d|1[0-8])-[^/]+\.md$/,
  /^docs\/migration\//,
  /^docs\/legacy\//,
  // The code that adopts an old install, and its test.
  /^apps\/core\/src\/ops\/legacy-home\.ts$/,
  /^apps\/core\/test\/legacy-home\.test\.ts$/,
  /^apps\/desktop\/src-tauri\/src\/legacy_home\.rs$/,
]

const BINARY = /\.(png|ico|icns|jpe?g|gif|webp|woff2?|ttf|otf|mp4|zip|db)$/i

export function scanOldName(file: string, text: string): OldNameFinding[] {
  if (BINARY.test(file) || OLD_NAME_ALLOWED.some((re) => re.test(file))) return []
  const findings: OldNameFinding[] = []
  text.split('\n').forEach((content, i) => {
    if (OLD_NAME.test(content)) findings.push({ file, line: i + 1 })
  })
  return findings
}
