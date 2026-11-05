// pnpm check step: refuses personal values in the new platform's code (see lib/personal.ts).
// The owner's name comes from profile.local.json in this checkout, when there is one.
import { readText, repoFiles } from './lib/files.ts'
import { ownerNameWords, scanFile } from './lib/personal.ts'

const names = ownerNameWords(readText('profile.local.json'))

const findings = repoFiles().flatMap((f) => {
  const text = readText(f)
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
