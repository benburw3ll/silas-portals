// pre-commit hook: refuses staged files that must never be committed and secret-shaped strings.
// Also runs gitleaks when it is installed (CI always runs it).
import { execFileSync, spawnSync } from 'node:child_process'
import { forbiddenPaths, scanAddedLines } from './lib/guards.ts'

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

const staged = git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR')
  .split('\0')
  .filter(Boolean)
const diff = git('diff', '--cached', '-U0', '--no-color', '--no-ext-diff')

const problems = [
  ...forbiddenPaths(staged),
  ...scanAddedLines(diff).map((f) => `${f.file}:${f.line}: possible ${f.kind}`),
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
