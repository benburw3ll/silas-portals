// pnpm check step: refuses the `core` caller kind outside core's allow-listed files (see
// lib/core-caller.ts, ADR-0036 decision 6).
import { readText, repoFiles } from './lib/files.ts'
import { scanCoreCaller } from './lib/core-caller.ts'

const findings = repoFiles().flatMap((f) => {
  const text = readText(f)
  return text === null ? [] : scanCoreCaller(f, text)
})

if (findings.length > 0) {
  console.error(
    [
      'The core caller kind outside its allow-list:',
      ...findings.map((f) => `  ${f.file}:${String(f.line)}`),
      "Only core's own code calls an internal action (ADR-0036): add the file to CORE_CALLER_ALLOWED in scripts/lib/core-caller.ts only when it is core's and holds a token no window or portal has.",
    ].join('\n'),
  )
  process.exit(1)
}
