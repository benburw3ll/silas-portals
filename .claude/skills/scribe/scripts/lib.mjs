// Shared helpers for the scribe skill's scripts. Node only, no dependencies: every GitHub call
// goes through `gh`, so the same login and scopes apply as in a terminal. Works from the main
// checkout or any of its worktrees.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const OWNER = 'benburw3ll'
export const REPO = 'benburw3ll/silas-portals'
export const PROJECT_NUMBER = 1

export const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

export const log = (...parts) => console.error(...parts)

export function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  }).trim()
}
export const gh = (args, opts) => sh('gh', args, opts)
export const ghJson = (args, opts) => JSON.parse(gh(args, opts) || 'null')

// ---------------------------------------------------------------- the read cache
//
// audit, board, pulse and file each read the same Project, issues, milestones and PRs, and a
// planning session runs several of them in a row. Every read below is cached on disk for a few
// minutes (SCRIBE_CACHE_SECONDS, default 240; 0 turns it off; --fresh on any script reads anew),
// and every write through this file clears it, so a script never reads what it has just changed
// as stale. A full fetch is about six gh calls and a few seconds; a cached one is none.

const CACHE_DIR = join(tmpdir(), 'silas-scribe-cache')
const CACHE_SECONDS = Number(process.env.SCRIBE_CACHE_SECONDS ?? 240)
let fresh = process.argv.includes('--fresh') || process.env.SCRIBE_FRESH === '1'

/** Reads the key from the cache when it is younger than the TTL, else calls load and stores it. */
export function cached(key, load) {
  const file = join(CACHE_DIR, key + '.json')
  if (!fresh && CACHE_SECONDS > 0) {
    try {
      if ((Date.now() - statSync(file).mtimeMs) / 1000 < CACHE_SECONDS) return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // no cache, or an unreadable one: load
    }
  }
  const value = load()
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(file, JSON.stringify(value))
  } catch {
    // a cache that can't be written costs nothing
  }
  return value
}

/** Forgets every cached read; every write below calls it. */
export function clearCache() {
  try {
    rmSync(CACHE_DIR, { recursive: true, force: true })
  } catch {
    // nothing cached
  }
  fresh = true
}

/** The main checkout's root, even when run inside a worktree: where worktrees, branches and profile.local.json are. */
export function repoRoot() {
  const common = sh('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return common.replace(/[\\/]\.git$/, '')
}

/** The checkout the script runs in (a worktree, or the main checkout): where the docs it audits against are. */
export function docsRoot() {
  return sh('git', ['rev-parse', '--show-toplevel'])
}

export function readFile(path) {
  try {
    const text = readFileSync(path, 'utf8')
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- the Project

const ITEMS_QUERY = `query($login: String!, $number: Int!, $after: String) {
  user(login: $login) { projectV2(number: $number) { id
    items(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id type updatedAt
        fieldValues(first: 20) { nodes {
          ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { name } } }
          ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2Field { name } } }
        } }
        content { __typename
          ... on Issue { number title state closedAt url milestone { title number } labels(first: 20) { nodes { name } } }
          ... on DraftIssue { title body }
          ... on PullRequest { number title state url }
        } } } } } }`

/** Every item of the Project, with its fields and what it points at. */
export const fetchProject = () => cached('project', fetchProjectLive)
function fetchProjectLive() {
  const items = []
  let after = null
  let projectId = null
  for (;;) {
    const args = ['api', 'graphql', '-f', `query=${ITEMS_QUERY}`, '-f', `login=${OWNER}`, '-F', `number=${PROJECT_NUMBER}`]
    if (after) args.push('-f', `after=${after}`)
    const data = ghJson(args)
    const project = data.data.user.projectV2
    projectId = project.id
    for (const node of project.items.nodes) {
      const fields = {}
      for (const v of node.fieldValues.nodes) {
        if (!v.field) continue
        fields[v.field.name] = v.name ?? v.number ?? null
      }
      const c = node.content ?? {}
      const kind = c.__typename === 'Issue' ? 'issue' : c.__typename === 'DraftIssue' ? 'draft' : c.__typename === 'PullRequest' ? 'pr' : 'other'
      items.push({
        id: node.id,
        kind,
        number: c.number ?? null,
        title: c.title ?? '',
        state: c.state ?? null,
        closedAt: c.closedAt ?? null,
        url: c.url ?? null,
        milestone: c.milestone?.title ?? null,
        labels: (c.labels?.nodes ?? []).map((l) => l.name),
        body: c.body ?? null,
        status: fields.Status ?? null,
        area: fields.Area ?? null,
        version: fields.Version ?? null,
        agent: fields.Agent ?? null,
        order: fields['Build order'] ?? null,
        updatedAt: node.updatedAt,
      })
    }
    if (!project.items.pageInfo.hasNextPage) break
    after = project.items.pageInfo.endCursor
  }
  return { id: projectId, items }
}

/** The Project's fields: name → { id, options: { name → option id } | null }. */
export const fetchFields = () => cached('fields', fetchFieldsLive)
function fetchFieldsLive() {
  const data = ghJson(['project', 'field-list', String(PROJECT_NUMBER), '--owner', OWNER, '--format', 'json'])
  const fields = {}
  for (const f of data.fields) {
    const options = f.options ? Object.fromEntries(f.options.map((o) => [o.name, o.id])) : null
    fields[f.name] = { id: f.id, options }
  }
  return fields
}

/** The option's name as the Project spells it, matched without case. */
export function optionName(field, value) {
  if (!field?.options || value == null) return null
  const want = String(value).trim().toLowerCase()
  return Object.keys(field.options).find((n) => n.toLowerCase() === want) ?? null
}

export function setField(projectId, itemId, field, value) {
  clearCache()
  const base = ['project', 'item-edit', '--project-id', projectId, '--id', itemId, '--field-id', field.id]
  if (field.options) {
    const name = optionName(field, value)
    if (!name) throw new Error(`no option "${value}" for that field (have: ${Object.keys(field.options).join(', ')})`)
    gh([...base, '--single-select-option-id', field.options[name]])
    return name
  }
  gh([...base, '--number', String(value)])
  return Number(value)
}

export function addItem(url) {
  clearCache()
  return gh(['project', 'item-add', String(PROJECT_NUMBER), '--owner', OWNER, '--url', url, '--format', 'json', '--jq', '.id'])
}

export function createDraft(title, body) {
  clearCache()
  return gh(['project', 'item-create', String(PROJECT_NUMBER), '--owner', OWNER, '--title', title, '--body', body, '--format', 'json', '--jq', '.id'])
}

// ---------------------------------------------------------------- the repo on GitHub

/** Every issue (not PRs), open and closed. */
export const fetchIssues = () => cached('issues', fetchIssuesLive)
function fetchIssuesLive() {
  const pages = ghJson(['api', `repos/${REPO}/issues?state=all&per_page=100`, '--paginate', '--slurp'])
  return pages
    .flat()
    .filter((i) => !i.pull_request)
    .map((i) => ({
      number: i.number,
      title: i.title,
      state: i.state.toUpperCase(),
      closedAt: i.closed_at,
      url: i.html_url,
      milestone: i.milestone?.title ?? null,
      labels: i.labels.map((l) => l.name),
      body: i.body ?? '',
    }))
}

export const fetchMilestones = () => cached('milestones', fetchMilestonesLive)
function fetchMilestonesLive() {
  return ghJson(['api', `repos/${REPO}/milestones?state=all&per_page=100`]).map((m) => ({
    number: m.number,
    title: m.title,
    code: milestoneCode(m.title),
    state: m.state.toUpperCase(),
    description: m.description ?? '',
    open: m.open_issues,
    closed: m.closed_issues,
    url: m.html_url,
  }))
}

export const fetchPulls = (state, limit = 200) => cached('pulls-' + state + '-' + String(limit), () => fetchPullsLive(state, limit))
function fetchPullsLive(state, limit) {
  return ghJson(['pr', 'list', '--repo', REPO, '--state', state, '--limit', String(limit), '--json', 'number,title,headRefName,isDraft,closingIssuesReferences,url,state,createdAt,mergedAt']).map((p) => ({
    ...p,
    closes: (p.closingIssuesReferences ?? []).map((r) => r.number),
  }))
}

export const fetchLabels = () => cached('labels', fetchLabelsLive)
function fetchLabelsLive() {
  return ghJson(['label', 'list', '--repo', REPO, '--limit', '200', '--json', 'name']).map((l) => l.name)
}

/** "O5 · Silas the coach" → "O5". */
export const milestoneCode = (title) => /^([ON]\d+)\b/.exec(title ?? '')?.[1] ?? null

/**
 * The Version an issue belongs to, from public data only, so the profile README and the Project
 * agree: a milestone title ending in "(v1.1)" is v1.1, "(later)" or "(parked)" is Later, anything
 * else is v1; the labels `later` (v1.1: in its outcome, but after v1) and `parked` (Later) can
 * only push an issue later, never earlier. An issue with no milestone (a bug) has no derived
 * Version. Drafts keep the Version set by hand.
 */
export const VERSIONS = ['v1', 'v1.1', 'Later']
export function milestoneVersion(title) {
  const m = /\((v1\.1|later|parked)\)\s*$/i.exec(title ?? '')
  if (!m) return 'v1'
  return m[1].toLowerCase() === 'v1.1' ? 'v1.1' : 'Later'
}
export function labelVersion(labels) {
  if (labels.includes('parked')) return 'Later'
  if (labels.includes('later')) return 'v1.1'
  return 'v1'
}
export function versionOf(issue) {
  if (!issue.milestone) return null
  const a = milestoneVersion(issue.milestone)
  const b = labelVersion(issue.labels ?? [])
  return VERSIONS[Math.max(VERSIONS.indexOf(a), VERSIONS.indexOf(b))]
}
/** A `later` or `parked` issue: in its outcome, but not part of its "done when". */
export const isDeferred = (issue) => (issue.labels ?? []).some((l) => l === 'later' || l === 'parked')
/** Codex owns the issue (AGENTS.md, "Codex one-offs"): only these two labels say so; codex-safe is advisory. */
export const codexOwned = (issue) => (issue.labels ?? []).some((l) => l === 'codex' || l === 'codex: claimed')

// ---------------------------------------------------------------- the repo on disk

/** Local branches and worktrees, from the main checkout. */
export function localGit(root) {
  const branches = sh('git', ['-C', root, 'branch', '--format=%(refname:short)']).split('\n').filter(Boolean)
  const worktrees = []
  let current = null
  for (const line of sh('git', ['-C', root, 'worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) current = { path: line.slice(9), branch: null }
    else if (line.startsWith('branch ') && current) current.branch = line.slice(7).replace(/^refs\/heads\//, '')
    else if (line === '' && current) {
      worktrees.push(current)
      current = null
    }
  }
  if (current) worktrees.push(current)
  return { branches, worktrees }
}

/** The Roadmap table of docs/ARCHITECTURE.md: its rows, and each outcome's build order. */
export function roadmap(root) {
  const text = readFile(join(root, 'docs/ARCHITECTURE.md')) ?? ''
  const section = text.split(/^## Roadmap\s*$/m)[1]?.split(/^## /m)[0] ?? ''
  const rows = []
  for (const line of section.split('\n')) {
    const m = /^\|\s*([MON]\d+)\s+([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(line)
    if (m) rows.push({ code: m[1], name: m[2], outcome: m[3], status: m[4] })
  }
  const order = new Map()
  let n = 0
  for (const r of rows) if (!r.code.startsWith('M')) order.set(r.code, ++n)
  return { rows, order }
}

/** The lore words to keep out of specs: the lorekeeper's lore-map.md, rows whose Scan cell is "yes". */
export const LORE_MAP = join(SKILL_DIR, '..', 'lorekeeper', 'references', 'lore-map.md')
export function loreTerms() {
  const text = readFile(LORE_MAP) ?? ''
  const terms = []
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 5 || cells.at(-2)?.toLowerCase() !== 'yes') continue
    for (const raw of cells[1].split(',')) {
      const t = raw.replace(/[*`_]/g, '').trim().replace(/^(the|a|an)\s+/i, '').trim()
      if (t && !/^-+$/.test(t)) terms.push(t)
    }
  }
  return terms
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The lore words found in a text, as the text spells them (plurals included). A word in code (a
 * fenced block or between backticks) or in a path (next to a / or \) names a file or a symbol, not
 * the story, so an issue about the board skill's own scripts can name their folder (#776).
 */
export function findLore(text, terms) {
  const prose = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, ' ').replace(/(`+)[^\n]*?\1/g, ' ')
  const found = new Set()
  for (const t of terms) {
    const re = new RegExp(`(?<![\\p{L}/\\\\-])${escapeRe(t).replace(/\s+/g, '\\s+')}(?:e?s)?(?![\\p{L}/\\\\-])`, 'iu')
    const m = re.exec(prose)
    if (m) found.add(m[0])
  }
  return [...found]
}

/**
 * The owner's name words: from profile.local.json (gitignored), as scripts/lib/personal.ts reads
 * them, and from git's user.name. Never written anywhere; only searched for.
 */
export function ownerNameWords(root) {
  const words = new Set()
  const add = (name) => {
    if (typeof name !== 'string') return
    for (const w of name.split(/\s+/)) if (/^[\p{L}'-]{3,}$/u.test(w)) words.add(w)
  }
  const text = readFile(join(root, 'profile.local.json'))
  if (text !== null) {
    try {
      add(JSON.parse(text).name)
    } catch {
      // not JSON: nothing to add
    }
  }
  try {
    add(sh('git', ['-C', root, 'config', 'user.name']))
  } catch {
    // no git identity here
  }
  return [...words]
}

const USER_PATH = /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public\b)[\w.-]+/i
const TIME_ZONE = /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+/

/** What must not be in a public issue: a user folder, a time zone, the owner's name (issues say "the owner"). */
export function findPersonal(text, names) {
  const out = []
  if (USER_PATH.test(text)) out.push('a user folder path')
  if (TIME_ZONE.test(text)) out.push('a time zone')
  for (const n of names) {
    const re = new RegExp(`(?<![\\p{L}])${escapeRe(n)}(?![\\p{L}])`, 'iu')
    const cleaned = text.replace(new RegExp(`Needs ${escapeRe(n)}`, 'g'), '')
    if (re.test(cleaned)) out.push(`the owner's name`)
  }
  return [...new Set(out)]
}

// ---------------------------------------------------------------- issue bodies

/** What an issue body holds: its lore line, sections, boxes and references. */
export function readBody(body) {
  const lines = (body ?? '').split('\n')
  const lore = lines.find((l) => /^\*\*Lore:?\*\*/i.test(l)) ?? null
  const spec = lines.filter((l) => !/^\*\*Lore:?\*\*/i.test(l) && !/^Part of the \*\*/.test(l)).join('\n')
  const has = (re) => re.test(body ?? '')
  const depLine = lines.find((l) => /^\*\*Depends on:?\*\*/i.test(l)) ?? ''
  const nums = (s) => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))
  const blocked = [...(body ?? '').matchAll(/blocked (?:by|on|until)[^\n]*?#(\d+)/gi)].map((m) => Number(m[1]))
  return {
    lore,
    spec,
    sections: {
      why: has(/^\*\*Why\*\*/m),
      exists: has(/^\*\*What exists/m),
      scope: has(/^\*\*Scope\*\*/m),
      done: has(/^\*\*Done when\*\*/m),
      depends: depLine !== '',
      happened: has(/^(\*\*|## ?)What happen/m),
      expected: has(/^(\*\*|## ?)(What should have happened|Expected)/m),
      steps: has(/^(\*\*|## ?)Steps/m),
    },
    boxesOpen: lines.filter((l) => /^\s*- \[ \]/.test(l)).length,
    boxesTicked: lines.filter((l) => /^\s*- \[x\]/i.test(l)).length,
    depends: nums(depLine),
    blocked,
  }
}

/** A draft file: front matter (key: value lines between ---), then the body. Quotes around a value are dropped. */
export function parseDraft(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src)
  if (!m) return { meta: {}, body: src }
  const meta = {}
  for (const line of m[1].split('\n')) {
    const kv = /^([\w ]+):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1].trim().toLowerCase()] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { meta, body: m[2] }
}

/** The text of one bold section of an issue body ("What exists today"), up to the next bold heading. */
export function sectionText(body, name) {
  const lines = (body ?? '').split('\n')
  const start = lines.findIndex((l) => new RegExp('^\\*\\*' + name).test(l))
  if (start < 0) return ''
  const out = []
  for (const l of lines.slice(start + 1)) {
    if (/^\*\*[A-Z][^\n]*\*\*\s*$/.test(l)) break
    out.push(l)
  }
  return out.join('\n')
}

/** Command-line flags: --name value and --flag; the rest are positional. --fresh belongs to the cache. */
export function parseArgs(argv, flagsWithValues) {
  const flags = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      rest.push(a)
      continue
    }
    const name = a.slice(2)
    if (name === 'fresh') continue
    if (flagsWithValues.includes(name)) flags[name] = argv[++i]
    else flags[name] = true
  }
  return { flags, rest }
}
