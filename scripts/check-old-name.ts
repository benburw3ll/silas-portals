// pnpm check step: refuses the product's old name outside history and the migration code
// (see lib/old-name.ts, ADR-0018).
import { repoFiles, readText } from './lib/files.ts'
import { scanOldName } from './lib/old-name.ts'

const findings = repoFiles().flatMap((f) => {
  const text = readText(f)
  return text === null ? [] : scanOldName(f, text)
})

if (findings.length > 0) {
  console.error(
    [
      'The old product name:',
      ...findings.map((f) => `  ${f.file}:${String(f.line)}`),
      'Say Silas Portals (the assistant is Silas). Only history and the code that adopts an old install keep it (ADR-0018).',
    ].join('\n'),
  )
  process.exit(1)
}
