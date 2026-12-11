// The checks behind the git hooks in lefthook.yml. They are pure functions over git's output so
// they can be unit-tested; the scripts in scripts/ only collect that output and report.
import { secretShapeIn } from '../../packages/sdk/src/secret-shapes.ts'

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
    pattern: /(^|\/)(\.[\w-]+-home|\.evals)\//,
    why: 'the fixture, e2e, README-shot and eval homes stay local',
  },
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

// The secret shapes live in the SDK (packages/sdk/src/secret-shapes.ts), where core's memory store
// refuses the same ones (#151).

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
  // A file's header comes before its first hunk: inside a hunk, "+++ " is an added line that
  // starts with "++ ", scanned like any other.
  let inHunk = false
  for (const text of diff.split('\n')) {
    if (text.startsWith('diff --git ')) {
      inHunk = false
    } else if (!inHunk && text.startsWith('+++ ')) {
      file = text.slice(4).replace(/^b\//, '')
    } else if (text.startsWith('@@')) {
      inHunk = true
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0)
    } else if (text.startsWith('+')) {
      if (!text.includes(ALLOW_MARKER)) {
        const kind = secretShapeIn(text)
        if (kind !== null) findings.push({ file, line, kind })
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
