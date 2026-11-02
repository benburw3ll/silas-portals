// pnpm check step: refuses personal values in the new platform's code (see lib/personal.ts).
// The owner's name comes from profile.local.json in this checkout, when there is one.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { ownerNameWords, scanFile } from './lib/personal.ts'

const read = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// Tracked files plus new ones not yet added, so a check before committing sees them too.
const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  },
)
  .split('\0')
  .filter(Boolean)
const names = ownerNameWords(read('profile.local.json'))

const findings = files.flatMap((f) => {
  const text = read(f)
  return text === null ? [] : scanFile(f, text, names)
})

if (findings.length > 0) {
  const what = {
    'user-path': 'a Windows user folder',
    'time-zone': 'a hard-coded time zone (use the owner profile)',
    'owner-name': "the owner's name",
  }
  console.error(
    [
      'Personal values in code:',
      ...findings.map((f) => `  ${f.file}:${String(f.line)}: ${what[f.kind]}`),
    ].join('\n'),
  )
  console.error('These belong in the owner profile or settings (AGENTS.md hard rule 2).')
  process.exit(1)
}
