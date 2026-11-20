// pre-commit hook: refuses staged files that must never be committed, secret-shaped strings and
// personal values in staged code or docs (#791). Also runs gitleaks when it is installed (CI
// always runs it).
import { execFileSync, spawnSync } from 'node:child_process'
import { readText } from './lib/files.ts'
import { forbiddenPaths, scanAddedLines } from './lib/guards.ts'
import { isScanned, ownerNameWords, scanFile } from './lib/personal.ts'

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

const staged = git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR')
  .split('\0')
  .filter(Boolean)
const diff = git('diff', '--cached', '-U0', '--no-color', '--no-ext-diff')

// The personal-values scan on what is staged, read from the index (never the working tree,
// which may differ from what the commit would hold). A file git can't show (a conflict, a
// submodule) is left to `pnpm check`. The finding names the line and the kind, not the value.
const names = ownerNameWords(readText('profile.local.json'))
const personal = staged.filter(isScanned).flatMap((file) => {
  let text: string
  try {
    text = git('show', `:0:${file}`)
  } catch {
    return []
  }
  return scanFile(file, text, names)
})

const problems = [
  ...forbiddenPaths(staged),
  ...scanAddedLines(diff).map((f) => `${f.file}:${f.line}: possible ${f.kind}`),
  ...personal.map(
    (f) => `${f.file}:${String(f.line)}: ${f.kind} (a personal value; scripts/lib/personal.ts)`,
  ),
]

const gitleaks = spawnSync(
  'gitleaks',
  ['git', '--pre-commit', '--staged', '--redact', '--no-banner'],
  {
    stdio: 'inherit',
  },
)
if (gitleaks.error) {
  console.warn(
    'guard-staged: gitleaks is not installed, so only the built-in checks ran. Install it with: winget install Gitleaks.Gitleaks',
  )
} else if (gitleaks.status !== 0) {
  problems.push('gitleaks reported a likely secret (see above)')
}

if (problems.length > 0) {
  console.error(['Commit blocked:', ...problems.map((p) => `  - ${p}`)].join('\n'))
  console.error('Unstage these (git restore --staged <path>). Never bypass this hook.')
  process.exit(1)
}
