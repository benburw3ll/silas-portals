#!/usr/bin/env node
// Picks the batch Codex should take next on Silas Portals, and says why every other candidate
// was skipped. The batch is the top pick plus every other free issue with its label (`codex` or
// `codex-safe`) in its milestone: one branch and one pull request for all of them (ADR-0042).
// REST only (`gh api`), so GitHub's GraphQL rate limit cannot stall it.
//
//   node pick.mjs             the pick and its batch, then the skipped candidates with reasons
//   node pick.mjs --issue 301 is this one issue free for Codex? (the owner named it)
//   node pick.mjs --json      the same, as JSON
//
// Exit codes: 0 a pick (or the named issue is free), 3 nothing to pick (or the named issue is
// not free), 2 the board could not be read (pick nothing; wait a minute and run it again).
import { execFileSync } from 'node:child_process'

const REPO = 'benburw3ll/silas-portals'
const PROJECT = 'users/benburw3ll/projectsV2/1'
// Project field ids for the REST API (`gh api users/benburw3ll/projectsV2/1/fields`).
const FIELD = { status: 440023809, version: 440023891, buildOrder: 440023892, agent: 440023893 }
const BUSY_STATUS = new Set(['Done', 'In Progress', 'Needs Benny'])

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const named = args.includes('--issue') ? Number(args[args.indexOf('--issue') + 1]) : null
if (args.includes('--issue') && !Number.isInteger(named)) {
  console.error('--issue takes an issue number')
  process.exit(2)
}

function api(path) {
  const out = execFileSync('gh', ['api', '--paginate', '--slurp', path], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return JSON.parse(out).flat()
}

let issues, items, pulls, branches
try {
  issues = api(`repos/${REPO}/issues?state=open&per_page=100`).filter((i) => !i.pull_request)
  const fields = Object.values(FIELD)
    .map((id) => `fields[]=${id}`)
    .join('&')
  items = api(`${PROJECT}/items?per_page=100&${fields}`)
  pulls = api(`repos/${REPO}/pulls?state=open&per_page=100`)
  branches = api(`repos/${REPO}/branches?per_page=100`).map((b) => b.name)
} catch (err) {
  const text = String(err.stderr || err.message)
  console.error(`Could not read the board: ${text.trim().split('\n')[0]}`)
  console.error('Pick nothing. Wait a minute or two, then run this again.')
  process.exit(2)
}

const openNumbers = new Set(issues.map((i) => i.number))
const fieldValue = (item, id) => {
  const f = item.fields?.find((x) => x.id === id)
  const v = f?.value
  if (v == null) return null
  if (typeof v === 'object') return v.name?.raw ?? v.name ?? null
  return v
}
const board = new Map()
for (const item of items) {
  if (item.content_type !== 'Issue' || !item.content?.number) continue
  if (item.content.repository_url && !item.content.repository_url.endsWith(`/${REPO}`)) continue
  board.set(item.content.number, {
    status: fieldValue(item, FIELD.status),
    version: fieldValue(item, FIELD.version),
    buildOrder: fieldValue(item, FIELD.buildOrder),
    agent: fieldValue(item, FIELD.agent),
  })
}

/** Open PRs and remote branches that already point at an issue: someone else is on it. */
function takenBy(n) {
  const ref = new RegExp(`(^|[^0-9])${n}-`)
  const mention = new RegExp(`#${n}(?![0-9])`)
  const prs = pulls
    .filter((p) => ref.test(p.head.ref) || mention.test(p.title) || mention.test(p.body ?? ''))
    .map((p) => `PR #${p.number} (${p.head.ref})`)
  const refs = branches.filter((b) => ref.test(b.replace(/^[^/]+\//, ''))).map((b) => `branch ${b}`)
  return [...prs, ...refs]
}

function dependsOn(issue) {
  const line = (issue.body ?? '').split('\n').find((l) => /\*\*Depends on:?\*\*/i.test(l)) ?? ''
  return [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))
}

function judge(issue) {
  const labels = issue.labels.map((l) => l.name)
  const has = (l) => labels.includes(l)
  const card = board.get(issue.number)
  const lane = has('codex') ? 'codex' : has('codex-safe') ? 'codex-safe' : null
  const skip = []
  if (!lane) skip.push('not marked codex or codex-safe')
  if (has('codex: claimed')) skip.push('already `codex: claimed` (a run is on it, or one stopped)')
  if (has('parked') || has('later')) skip.push('labelled parked or later')
  if (!card) skip.push('not on the Project (Claude files it there first)')
  else {
    if (BUSY_STATUS.has(card.status)) skip.push(`Project Status is ${card.status}`)
    if (card.version && card.version !== 'v1') skip.push(`Version ${card.version}, not v1`)
  }
  const taken = takenBy(issue.number)
  if (taken.length) skip.push(`already started: ${taken.join(', ')}`)
  const deps = dependsOn(issue).filter((d) => openNumbers.has(d))
  if (deps.length) skip.push(`depends on open ${deps.map((d) => `#${d}`).join(', ')}`)
  if (issue.issue_dependencies_summary?.blocked_by > 0) skip.push('blocked by an open issue')
  if (!/\*\*Done when\*\*/i.test(issue.body ?? '')) skip.push('no Done when list to build to')
  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    milestone: issue.milestone?.title ?? null,
    lane,
    buildOrder: card?.buildOrder ?? null,
    status: card?.status ?? null,
    agent: card?.agent ?? null,
    forCodex: /\*\*For Codex\*\*|^#+\s*For Codex/im.test(issue.body ?? ''),
    labels,
    skip,
  }
}

const rank = (a, b) =>
  (a.lane === 'codex' ? 0 : 1) - (b.lane === 'codex' ? 0 : 1) ||
  (a.buildOrder ?? 99) - (b.buildOrder ?? 99) ||
  a.number - b.number

if (named !== null) {
  const issue = issues.find((i) => i.number === named)
  const verdict = issue
    ? judge(issue)
    : { number: named, skip: ['not an open issue in the repo'], lane: null }
  // The owner naming an issue is the hand-over, so a missing label is no reason to refuse it.
  verdict.skip = verdict.skip.filter((s) => s !== 'not marked codex or codex-safe')
  if (asJson) console.log(JSON.stringify(verdict, null, 2))
  else if (verdict.skip.length === 0)
    console.log(`FREE #${named}: ${verdict.title}\n${verdict.url}`)
  else console.log(`NOT FREE #${named}:\n- ${verdict.skip.join('\n- ')}`)
  process.exit(verdict.skip.length === 0 ? 0 : 3)
}

const judged = issues
  .filter((i) => i.labels.some((l) => ['codex', 'codex-safe'].includes(l.name)))
  .map(judge)
  .sort(rank)
const free = judged.filter((j) => j.skip.length === 0)
const pick = free[0] ?? null
const batch = pick ? free.filter((j) => j.lane === pick.lane && j.milestone === pick.milestone) : []

if (asJson) {
  console.log(
    JSON.stringify({ pick, batch, others: judged.filter((j) => !batch.includes(j)) }, null, 2),
  )
} else {
  if (pick) {
    const why = [
      pick.lane === 'codex'
        ? 'labelled codex (handed to Codex)'
        : 'codex-safe, nothing labelled codex is free',
      `Build order ${pick.buildOrder ?? 'unset'}`,
      pick.milestone ? `milestone "${pick.milestone}"` : 'no milestone',
      'lowest number among equals',
    ]
    console.log(`PICK #${pick.number}: ${pick.title}\n${pick.url}\nWhy: ${why.join('; ')}`)
    console.log(
      `Lane: ${pick.lane}. For Codex section: ${pick.forCodex ? 'yes' : 'no (build to the issue body)'}`,
    )
    console.log(
      `\nBATCH (${batch.length}, one branch and one pull request, in this order): ${batch.map((j) => `#${j.number}`).join(', ')}`,
    )
    for (const j of batch)
      console.log(
        `- #${j.number} ${j.title} (For Codex section: ${j.forCodex ? 'yes' : 'no'})\n  ${j.url}`,
      )
  } else console.log('NO PICK: no codex or codex-safe issue is free. Stop and report that.')
  const rest = judged.filter((j) => !batch.includes(j))
  if (rest.length) {
    console.log('\nOther candidates:')
    for (const j of rest)
      console.log(
        `- #${j.number} ${j.title}: ${j.skip.length ? j.skip.join('; ') : 'free, another milestone or label: a later batch'}`,
      )
  }
}
process.exit(pick ? 0 : 3)
