// file.mjs <draft.md> [--dry-run] [--draft]: files an issue from a markdown draft and puts it in the
// Project with its fields set, or with --draft makes a Project draft item (an idea not yet
// approved). The draft file is front matter, then the body:
//
//   ---
//   title: Nudges with a ladder, quiet hours and a budget
//   milestone: O5 · Silas the coach
//   labels: area: core, area: plugins
//   area: Silas
//   version: v1.1          (drafts only; an issue's Version follows its milestone and labels)
//   agent: Claude          (default Claude)
//   status: Todo           (default Todo for an issue, Needs Benny for a draft)
//   lore: The mirror split. A copy runs into a ring and comes home with its result. (chronicle 2026-11-06)
//   ---
//   **Why** …
//
// It refuses a draft that an agent could not build from: missing sections, lore words in the
// spec, personal values, a milestone or option that doesn't exist. --dry-run shows the body it
// would post and every check, and posts nothing.
import {
  REPO, addItem, createDraft, fetchFields, fetchLabels, fetchMilestones, findLore, findPersonal,
  docsRoot, gh, log, loreTerms, milestoneCode, optionName, ownerNameWords, parseArgs, readBody, readFile,
  repoRoot, roadmap, setField, sh, versionOf,
} from './lib.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2), [])
const path = rest[0]
if (!path) {
  log('usage: file.mjs <draft.md> [--dry-run] [--draft]')
  process.exit(2)
}
const root = repoRoot()
const text = readFile(path)
if (text === null) {
  log(`cannot read ${path}`)
  process.exit(2)
}

const { meta, body } = parseDraft(text)
const asDraft = Boolean(flags.draft)
const errors = []
const warnings = []

// ---------------------------------------------------------------- what GitHub has

log('reading the milestones, labels and fields…')
const milestones = fetchMilestones()
const labels = fetchLabels()
const fields = fetchFields()
const road = roadmap(docsRoot())
const terms = loreTerms()
const names = ownerNameWords(root)

// ---------------------------------------------------------------- checks

const title = (meta.title ?? '').trim()
if (!title) errors.push('no title')
if (title.length > 100) errors.push('the title is over 100 characters')
if (/^(feat|fix|docs|refactor|test|build|ci|chore|perf)(\([^)]*\))?!?: /.test(title)) warnings.push('the title looks like a commit header; issue titles are plain ("Nudges with a ladder…"), PR titles use Conventional Commits')
const titleLore = findLore(title, terms)
if (titleLore.length && !asDraft) errors.push(`lore words in the title (${titleLore.join(', ')}); titles stay plain`)

const wantLabels = (meta.labels ?? '').split(',').map((s) => s.trim()).filter(Boolean)
for (const l of wantLabels) if (!labels.includes(l)) errors.push(`no label "${l}" (have: ${labels.join(', ')})`)
const isBug = wantLabels.includes('bug')
const isLore = wantLabels.includes('lore') || (meta.area ?? '').toLowerCase() === 'design'

let milestone = null
if (!asDraft) {
  if (!meta.milestone && !isBug) errors.push('no milestone (an issue goes in its outcome; only a bug may have none)')
  if (meta.milestone) {
    milestone = milestones.find((m) => m.title === meta.milestone.trim() || m.code === milestoneCode(meta.milestone.trim()))
    if (!milestone) errors.push(`no milestone "${meta.milestone}" (have: ${milestones.filter((m) => m.state === 'OPEN').map((m) => m.title).join(' | ')})`)
    else if (milestone.state !== 'OPEN') errors.push(`milestone ${milestone.title} is closed`)
  }
}

const area = meta.area ? optionName(fields.Area, meta.area) : null
if (!asDraft && !meta.area) errors.push('no area (every issue has one)')
if (meta.area && !area) errors.push(`no Area "${meta.area}" (have: ${Object.keys(fields.Area.options).join(', ')})`)
// An issue's Version follows its milestone title and labels (lib.mjs versionOf; the audit puts a
// hand-set one back). A draft keeps what the front matter says, v1.1 by default.
const derived = asDraft ? null : versionOf({ milestone: milestone?.title ?? null, labels: wantLabels })
const version = optionName(fields.Version, derived ?? meta.version ?? 'v1.1')
if (!version) errors.push(`no Version "${meta.version}"`)
if (derived && meta.version && optionName(fields.Version, meta.version) !== derived) warnings.push(`version: ${meta.version} ignored; ${milestone?.title ?? 'the milestone'} and the labels make it ${derived}`)
const agent = optionName(fields.Agent, meta.agent ?? 'Claude')
if (!agent) errors.push(`no Agent "${meta.agent}"`)
const status = optionName(fields.Status, meta.status ?? (asDraft ? 'Needs Benny' : 'Todo'))
if (!status) errors.push(`no Status "${meta.status}"`)
if (agent === 'Codex' && !wantLabels.includes('codex')) warnings.push('Agent Codex without the `codex` label (and its "For Codex" section)')
const order = meta.order ? Number(meta.order) : milestone ? road.order.get(milestone.code) ?? null : null
if (milestone && order === null) warnings.push(`${milestone.title} has no row in the Roadmap table, so no Build order`)

const b = readBody(body)
if (!asDraft) {
  const need = isBug ? ['happened', 'expected', 'steps'] : ['why', 'exists', 'scope', 'done']
  const missing = need.filter((k) => !b.sections[k])
  if (missing.length) errors.push(`missing ${missing.join(', ')} (the ${isBug ? 'bug' : 'feature'} template's sections)`)
  if (!isBug && b.boxesOpen === 0) errors.push('"Done when" has no `- [ ]` boxes')
  if (!isBug && !/pnpm check/.test(body)) warnings.push('no "`pnpm check` passes" box')
  if (!isBug && !b.sections.depends) warnings.push('no **Depends on** line (write "**Depends on:** nothing" when that is true)')
  if (!isLore) {
    const words = findLore(b.spec, terms)
    if (words.length) errors.push(`lore words in the spec (${words.join(', ')}): keep the story to the lore line, or label it \`lore\` / Area Design when the lore is the subject`)
  }
}
if (b.lore) warnings.push('the body already has a **Lore:** line; the front matter `lore:` is ignored')
const personal = findPersonal(`${title}\n${body}`, names)
if (personal.length) errors.push(`says ${personal.join(' and ')}: issues are public and say "the owner"`)
if (!names.length) warnings.push('no owner name in profile.local.json or git config, so the owner-name check was skipped')

// ---------------------------------------------------------------- compose

const parts = []
if (!asDraft && milestone) parts.push(`Part of the **${milestone.title}** milestone.`)
if (meta.lore && !b.lore) parts.push(`**Lore:** _${meta.lore.trim().replace(/^_|_$/g, '')}_`)
const cleaned = body
  .split('\n')
  .filter((l) => !/^Part of the \*\*/.test(l) && !/^Add this issue to the Silas Portals Project/.test(l))
  .join('\n')
  .trim()
const finalBody = [...parts, '', cleaned].join('\n').trim() + '\n'

// ---------------------------------------------------------------- report and act

const show = (name, list) => list.length && log(`${name}:\n${list.map((l) => `  - ${l}`).join('\n')}`)
show('errors', errors)
show('warnings', warnings)
const plan = asDraft
  ? `draft item "${title}" · Area ${area ?? '-'} · Version ${version} · Status ${status}`
  : `issue "${title}" · ${milestone?.title ?? 'no milestone'} · labels [${wantLabels.join(', ')}] · Area ${area} · Version ${version} · Agent ${agent} · Status ${status} · Build order ${order ?? '-'}`
log(plan)

if (flags['dry-run']) {
  console.log(finalBody)
  log(errors.length ? `dry run: ${errors.length} error(s), nothing would be filed` : 'dry run: it would be filed')
  process.exit(errors.length ? 1 : 0)
}
if (errors.length) {
  log('not filed: fix the errors above')
  process.exit(1)
}

const projectId = gh(['project', 'view', '1', '--owner', 'benburw3ll', '--format', 'json', '--jq', '.id'])
let itemId
let url = null
if (asDraft) {
  itemId = createDraft(title, finalBody)
} else {
  const args = ['issue', 'create', '--repo', REPO, '--title', title, '--body-file', '-']
  if (milestone) args.push('--milestone', milestone.title)
  for (const l of wantLabels) args.push('--label', l)
  url = sh('gh', args, { input: finalBody })
  itemId = addItem(url)
}
const set = (name, value) => value != null && setField(projectId, itemId, fields[name], value)
set('Status', status)
set('Version', version)
set('Agent', agent)
if (area) set('Area', area)
if (order !== null && !asDraft) set('Build order', order)
console.log(url ?? `draft item ${itemId}`)
log(`filed and placed: ${plan}`)
if (milestone) log(`next: if ${milestone.title} is new, give it a Roadmap row (references/outcome-shape.md)`)

function parseDraft(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src)
  if (!m) return { meta: {}, body: src }
  const meta = {}
  for (const line of m[1].split('\n')) {
    const kv = /^([\w ]+):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1].trim().toLowerCase()] = kv[2].trim()
  }
  return { meta, body: m[2] }
}
