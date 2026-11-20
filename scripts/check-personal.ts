// pnpm check step: refuses personal values in the new platform's code and in the docs (see
// lib/personal.ts). The owner's name comes from profile.local.json in this checkout, when there
// is one. A finding names the file, the line and the kind, never the value.
import { readText, repoFiles } from './lib/files.ts'
import { isScanned, ownerNameWords, scanFile } from './lib/personal.ts'

const names = ownerNameWords(readText('profile.local.json'))

const findings = repoFiles()
  .filter(isScanned)
  .flatMap((f) => {
    const text = readText(f)
    return text === null ? [] : scanFile(f, text, names)
  })

if (findings.length > 0) {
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
      ...findings.map((f) => `  ${f.file}:${String(f.line)}: ${what[f.kind]}`),
    ].join('\n'),
  )
  console.error('These belong in the owner profile or settings (AGENTS.md hard rule 2).')
  process.exit(1)
}
