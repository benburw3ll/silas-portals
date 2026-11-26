// pulse.mjs [--json] [--days N]: the numbers the assayer judges from, in one read of GitHub and the
// repo. Velocity (PRs merged, issues closed) over 7 and N days (default 14); each outcome's open and
// closed counts in build order with a projection at the current rate; the buildable frontier (open,
// Todo, every dependency closed, not later or parked); what waits on the owner; what merged since
// the last staged release build; the open PRs with their age. Read-only. Progress goes to stderr.
// The GitHub reads and the repo's settings come from the owner's user-level scribe
// (~/.claude/skills/scribe), pointed at this checkout through SCRIBE_ROOT so it reads this repo's
// .claude/board.json wherever pulse is run from.
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.SCRIBE_ROOT ??= resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
const {
  fetchIssues, fetchMilestones, fetchProject, fetchPulls, localGit, log, milestoneCode, parseArgs,
  docsRoot, readBody, repoRoot, roadmap, sh,
} = await import(pathToFileURL(join(homedir(), '.claude', 'skills', 'scribe', 'scripts', 'lib.mjs')).href)

const { flags } = parseArgs(process.argv.slice(2), ['days'])
const span = Number(flags.days ?? 14)
// A span of 0, a negative one or one that isn't a number would print Infinity or NaN a day.
if (!Number.isInteger(span) || span < 1) {
  console.error('Usage: pulse.mjs [--json] [--days N], N a whole number of days, 1 or more')
  process.exit(2)
}
const root = repoRoot()
const now = Date.now()
const DAY = 24 * 3600 * 1000
const daysAgo = (iso) => (iso ? (now - Date.parse(iso)) / DAY : null)

log('reading the Project, the issues, the milestones and the PRs…')
// A milestone card (label `milestone card`: the Project's Milestones board, one issue per open
// milestone) is not work: it never counts as an issue closed, buildable or waiting on the owner.
const isCard = (i) => (i.labels ?? []).includes('milestone card')
const fullProject = fetchProject()
const project = { ...fullProject, items: fullProject.items.filter((i) => !isCard(i)) }
const issues = fetchIssues().filter((i) => !isCard(i))
const milestones = fetchMilestones()
const merged = fetchPulls('merged', 300)
const open = fetchPulls('open')
const road = roadmap(docsRoot())
const git = localGit(root)
const byNumber = new Map(issues.map((i) => [i.number, i]))
const items = new Map(project.items.filter((i) => i.kind === 'issue').map((i) => [i.number, i]))
const codeOf = (i) => milestoneCode(i.milestone)

// ---------------------------------------------------------------- velocity

const within = (iso, days) => iso !== null && daysAgo(iso) !== null && daysAgo(iso) <= days
const merged7 = merged.filter((p) => within(p.mergedAt, 7))
const mergedN = merged.filter((p) => within(p.mergedAt, span))
const closed7 = issues.filter((i) => i.state === 'CLOSED' && within(i.closedAt, 7))
const closedN = issues.filter((i) => i.state === 'CLOSED' && within(i.closedAt, span))
const closeRate = closedN.length / span
const byOutcome = (list) => {
  const m = new Map()
  for (const x of list) {
    const code = x.closes ? [...new Set(x.closes.map((n) => codeOf(byNumber.get(n) ?? {})))].filter(Boolean).join('+') || 'no issue' : codeOf(x) ?? 'no milestone'
    m.set(code, (m.get(code) ?? 0) + 1)
  }
  return [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')
}

// ---------------------------------------------------------------- outcomes

const outcomes = milestones
  .filter((m) => road.order.has(m.code))
  .sort((a, b) => road.order.get(a.code) - road.order.get(b.code))
  .map((m) => {
    const mine = issues.filter((i) => i.milestone === m.title)
    const closedLately = mine.filter((i) => i.state === 'CLOSED' && within(i.closedAt, span)).length
    const waiting = mine.filter((i) => i.state === 'OPEN' && items.get(i.number)?.status === 'Needs Benny').length
    const later = mine.filter((i) => i.state === 'OPEN' && (i.labels.includes('later') || i.labels.includes('parked'))).length
    const row = road.rows.find((r) => r.code === m.code)
    return {
      code: m.code, title: m.title, order: road.order.get(m.code), open: m.open, closed: m.closed, closedLately, waiting, later,
      roadmap: row?.status ?? '-', state: m.state,
      daysAtRate: closeRate > 0 && m.open - later > 0 ? Math.round((m.open - later) / closeRate) : null,
    }
  })

// ---------------------------------------------------------------- the frontier

const frontier = []
const blocked = []
for (const issue of issues) {
  if (issue.state !== 'OPEN') continue
  const item = items.get(issue.number)
  const order = road.order.get(codeOf(issue))
  if (order === undefined) continue
  if (issue.labels.some((l) => ['later', 'parked', 'codex', 'codex: claimed'].includes(l))) continue
  if (item?.status === 'Needs Benny' || item?.status === 'In Progress') continue
  const deps = readBody(issue.body).depends.filter((d) => byNumber.has(d))
  const openDeps = deps.filter((d) => byNumber.get(d).state === 'OPEN')
  const entry = { number: issue.number, title: issue.title, code: codeOf(issue), order, area: item?.area ?? '-', openDeps }
  if (openDeps.length) blocked.push(entry)
  else frontier.push(entry)
}
const byOrder = (a, b) => a.order - b.order || a.number - b.number
frontier.sort(byOrder)
blocked.sort(byOrder)

const inProgress = project.items.filter((i) => i.kind === 'issue' && i.status === 'In Progress' && byNumber.get(i.number)?.state === 'OPEN')
const needsOwner = project.items.filter((i) => i.status === 'Needs Benny')
const drafts = project.items.filter((i) => i.kind === 'draft')

// ---------------------------------------------------------------- merged since the last staged build

let staged = null
const releases = git.worktrees.filter((w) => /[\\/]release-[0-9a-f]{7}$/.test(w.path))
for (const w of releases) {
  const sha = w.path.slice(-7)
  let date = null
  try {
    date = sh('git', ['-C', root, 'log', '-1', '--format=%cI', sha])
  } catch {
    continue
  }
  if (!staged || Date.parse(date) > Date.parse(staged.date)) staged = { sha, date, path: w.path }
}
let sinceStaged = null
if (staged) {
  let commits = null
  try {
    commits = Number(sh('git', ['-C', root, 'rev-list', '--count', `${staged.sha}..origin/main`]))
  } catch {
    commits = null
  }
  const prs = merged.filter((p) => p.mergedAt && Date.parse(p.mergedAt) > Date.parse(staged.date))
  sinceStaged = { commits, prs: prs.length, prsByOutcome: byOutcome(prs), days: Math.round(daysAgo(staged.date) * 10) / 10 }
}

// ---------------------------------------------------------------- print

const data = {
  span,
  velocity: { merged7: merged7.length, mergedN: mergedN.length, closed7: closed7.length, closedN: closedN.length, closeRatePerDay: Math.round(closeRate * 100) / 100, mergedByOutcome: byOutcome(mergedN), closedByOutcome: byOutcome(closedN) },
  outcomes,
  frontier,
  blocked,
  inProgress: inProgress.map((i) => ({ number: i.number, title: i.title })),
  needsOwner: needsOwner.map((i) => ({ number: i.number, title: i.title, kind: i.kind })),
  drafts: drafts.length,
  staged,
  sinceStaged,
  openPulls: open.map((p) => ({ number: p.number, title: p.title, days: Math.round(daysAgo(p.createdAt) * 10) / 10, draft: p.isDraft })),
}

if (flags.json) {
  console.log(JSON.stringify(data, null, 2))
} else {
  const v = data.velocity
  const lines = []
  lines.push(`# Pulse, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '')
  lines.push('## Velocity', '')
  lines.push(`- PRs merged: ${v.merged7} in 7 days, ${v.mergedN} in ${span} days (${v.mergedByOutcome || 'none'})`)
  lines.push(`- Issues closed: ${v.closed7} in 7 days, ${v.closedN} in ${span} days, about ${v.closeRatePerDay} a day (${v.closedByOutcome || 'none'})`)
  lines.push('', '## Outcomes, in build order', '')
  lines.push('| # | Outcome | Open | Closed | Closed lately | Needs owner | Later | Days at this rate | Roadmap |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const o of outcomes) lines.push(`| ${o.order} | ${o.title}${o.state === 'CLOSED' ? ' (closed)' : ''} | ${o.open} | ${o.closed} | ${o.closedLately} | ${o.waiting} | ${o.later} | ${o.daysAtRate ?? '-'} | ${o.roadmap} |`)
  lines.push('', `"Days at this rate" divides the open issues (minus later and parked) by the ${span}-day close rate; it says nothing about use.`)
  lines.push('', `## Buildable now (${frontier.length}: open, Todo, every dependency closed, not later or parked)`, '')
  for (const f of frontier.slice(0, 12)) lines.push(`- #${f.number} (${f.code}, ${f.area}) ${f.title}`)
  if (frontier.length > 12) lines.push(`- … and ${frontier.length - 12} more, later in the order`)
  lines.push('', `## Blocked by open dependencies (${blocked.length})`, '')
  for (const b of blocked.slice(0, 8)) lines.push(`- #${b.number} (${b.code}) ${b.title}: waits on ${b.openDeps.map((d) => `#${d}`).join(', ')}`)
  if (blocked.length > 8) lines.push(`- … and ${blocked.length - 8} more`)
  lines.push('', `## In progress (${inProgress.length})`, '')
  for (const i of inProgress) lines.push(`- #${i.number} ${i.title}`)
  lines.push('', `## Waiting on the owner (${needsOwner.length} Needs Benny, ${drafts.length} drafts)`, '')
  for (const i of needsOwner) lines.push(`- ${i.kind === 'draft' ? 'draft' : `#${i.number}`} ${i.title}`)
  lines.push('', '## Merged since the last staged build', '')
  if (staged && sinceStaged) {
    lines.push(`- Newest staged build: release-${staged.sha}, from a commit of ${staged.date.slice(0, 10)}, ${sinceStaged.days} days ago. Whether it is installed is the owner's to say.`)
    lines.push(`- Since then: ${sinceStaged.commits ?? '?'} commits on main, ${sinceStaged.prs} PRs merged (${sinceStaged.prsByOutcome || 'none'}).`)
  } else lines.push('- No release-<sha> worktree found here, so nothing to compare against.')
  lines.push('', `## Open PRs (${open.length})`, '')
  for (const p of data.openPulls) lines.push(`- #${p.number} ${p.title} (${p.days} days${p.draft ? ', draft' : ''})`)
  console.log(lines.join('\n'))
}
