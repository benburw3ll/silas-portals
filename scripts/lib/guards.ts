// The checks behind the git hooks in lefthook.yml. They are pure functions over git's output so
// they can be unit-tested; the scripts in scripts/ only collect that output and report.

interface PathRule {
  pattern: RegExp
  why: string
}

const FORBIDDEN_PATHS: readonly PathRule[] = [
  {
    pattern: /^(data|secrets|archive)\//,
    why: 'runtime data, secrets and archives never leave this machine',
  },
  { pattern: /(^|\/)\.dev-home\//, why: 'dev data homes stay local' },
  { pattern: /(^|\/)\.dev-bot-home\//, why: "the dev bot's home holds its token and key" },
  {
    pattern: /(^|\/)profile\.local\.json$/,
    why: 'the owner profile import holds personal content',
  },
  { pattern: /\.key$/i, why: 'key files belong in secrets/' },
  { pattern: /(^|\/)\.env(\.(?!example$)[^/]+)?$/, why: 'env files hold secrets' },
]

/** One message per staged path that must never be committed. Paths use git's forward slashes. */
export function forbiddenPaths(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const rule = FORBIDDEN_PATHS.find((r) => r.pattern.test(path))
    return rule ? [`${path}: never commit this (${rule.why})`] : []
  })
}

const SECRET_PATTERNS: readonly { kind: string; pattern: RegExp }[] = [
  { kind: 'Anthropic API key', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'xAI API key', pattern: /\bxai-[A-Za-z0-9]{40,}/ },
  { kind: 'OpenAI-style API key', pattern: /\bsk-(proj-)?[A-Za-z0-9]{32,}/ },
  { kind: 'Telegram bot token', pattern: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/ },
  { kind: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/ },
  { kind: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'JSON web token', pattern: /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/ },
  { kind: 'Silas Portals API token', pattern: /\bwb_[A-Za-z0-9_-]{40,}/ },
]

/** A line containing this marker is not scanned; use it only for deliberate fake values. */
export const ALLOW_MARKER = 'guard:allow-secret'

export interface SecretFinding {
  file: string
  line: number
  kind: string
}

/**
 * Scans the added lines of a unified diff (`git diff --cached -U0`) for secret-shaped strings.
 * Findings carry the file, line and kind only, never the matched text.
 */
export function scanAddedLines(diff: string): SecretFinding[] {
  const findings: SecretFinding[] = []
  let file = ''
  let line = 0
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      file = text.slice(4).replace(/^b\//, '')
    } else if (text.startsWith('@@')) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0)
    } else if (text.startsWith('+')) {
      if (!text.includes(ALLOW_MARKER)) {
        const hit = SECRET_PATTERNS.find((p) => p.pattern.test(text))
        if (hit) findings.push({ file, line, kind: hit.kind })
      }
      line++
    }
  }
  return findings
}

const COMMIT_TYPES = 'build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
const HEADER = new RegExp(`^(${COMMIT_TYPES})(\\([\\w./-]+\\))?!?: \\S`)
const MAX_HEADER = 100

/** Null when the message's first line is a Conventional Commits header, otherwise why it isn't. */
export function checkCommitMessage(message: string): string | null {
  const header = message.split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#'))
  if (header === undefined) return 'The commit message is empty.'
  if (/^(Merge |Revert "|(fixup|squash|amend)! )/.test(header)) return null
  if (!HEADER.test(header)) {
    return `"${header}" is not a Conventional Commits header. Use "type(scope): summary", where type is one of ${COMMIT_TYPES.replaceAll('|', ', ')}.`
  }
  if (header.length > MAX_HEADER) {
    return `The first line is ${header.length} characters; keep it to ${MAX_HEADER}.`
  }
  return null
}

/** Null unless the push (git's pre-push stdin: "<local ref> <sha> <remote ref> <sha>" lines) targets main. */
export function checkPushRefs(stdin: string): string | null {
  const toMain = stdin
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/)[2])
    .some((remoteRef) => remoteRef === 'refs/heads/main')
  return toMain
    ? 'Pushing to main is blocked. Push a branch and open a PR (see AGENTS.md "Workflow").'
    : null
}
