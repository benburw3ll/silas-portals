// pnpm check step: refuses personal values in the code and in the docs (see lib/personal.ts).
// The owner's name comes from profile.local.json in the main checkout or else git's user.name;
// without either (CI) it says the name check is off. A finding names the file, the line and the
// kind, never the value. A file it cannot read or decode fails the check, never passes silently.
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { repoFiles } from './lib/files.ts'
import {
  type PersonalFinding,
  UNREADABLE,
  decodeText,
  isScanned,
  localOwnerNames,
  noOwnerName,
  scanFile,
} from './lib/personal.ts'

const names = localOwnerNames()
if (names.length === 0) console.log(noOwnerName('check-personal'))

const unreadable: string[] = []

/**
 * A tracked file's findings. A symlink is never followed (it may point out of the repo): its
 * target's path, which is what git commits, is the text scanned.
 */
function scan(file: string): PersonalFinding[] {
  try {
    if (lstatSync(file).isSymbolicLink()) return scanFile(file, readlinkSync(file), names)
  } catch (e) {
    // Deleted from the working tree, not yet staged: nothing here to scan (CI has every file).
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    unreadable.push(file)
    return []
  }
  let text: string | null
  try {
    text = decodeText(readFileSync(file))
  } catch {
    text = null
  }
  if (text === null) {
    unreadable.push(file)
    return []
  }
  return scanFile(file, text, names)
}

const findings = repoFiles().filter(isScanned).flatMap(scan)

if (findings.length > 0 || unreadable.length > 0) {
  const what = {
    'user-path': 'a Windows user folder',
    'time-zone': 'a hard-coded time zone (use the owner profile)',
    'utc-offset': "a time stamp with an offset of the owner's kind (use Z or another offset)",
    'owner-name': "the owner's name",
    'listed-word': 'a word the owner keeps out of the docs (scripts/lib/personal.ts)',
  }
  console.error(
    [
      'Personal values in code or docs:',
      ...unreadable.map((f) => `  ${f}: ${UNREADABLE}`),
      ...findings.map((f) => `  ${f.file}:${String(f.line)}: ${what[f.kind]}`),
    ].join('\n'),
  )
  console.error('These belong in the owner profile or settings (AGENTS.md hard rule 2).')
  process.exit(1)
}
