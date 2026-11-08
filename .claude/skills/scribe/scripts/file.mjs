// file.mjs <draft.md>... [--dry-run] [--show] [--draft]: files issues from markdown drafts and puts
// each in the Project with its fields set, or with --draft makes Project draft items (ideas not
// yet approved). Several drafts in one run share one read of GitHub and are checked together:
// one error anywhere and nothing is filed. A draft file is front matter, then the body:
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
// spec, personal values, a milestone or option that doesn't exist. It warns about a path named
// in "What exists today" that isn't in the checkout (a stale brief) and about a dependency Codex
// owns (the Claude worker can't take the issue until the owner moves it). --dry-run runs every
// check and posts nothing; --show prints the body it would post. Progress goes to stderr; the
// filed URLs go to stdout.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  REPO, addItem, codexOwned, createDraft, docsRoot, fetchFields, fetchLabels, fetchMilestones, findLore,
  findPersonal, gh, ghJson, log, loreTerms, milestoneCode, optionName, ownerNameWords, parseArgs, parseDraft,
  readBody, readFile, repoRoot, roadmap, sectionText, setField, sh, versionOf,
} from './lib.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2), [])
if (!rest.length) {
  log('usage: file.mjs <draft.md>... [--dry-run] [--show] [--draft]')
  process.exit(2)
}
const root = repoRoot()
const docs = docsRoot()
const asDraft = Boolean(flags.draft)

// ---------------------------------------------------------------- what GitHub has (one read for every draft)

log('reading the milestones, labels and fields…')
const milestones = fetchMilestones()
const labels = fetchLabels()
const fields = fetchFields()
const road = roadmap(docs)
const terms = loreTerms()
const names = ownerNameWords(root)
const depCache = new Map()
/** One REST read per dependency, shared by every draft of the run. */
function issueOf(n) {
  if (!depCache.has(n)) {
    try {
      const i = ghJson(['api', `repos/${REPO}/issues/${String(n)}`])
      depCache.set(n, { number: n, state: i.state.toUpperCase(), labels: i.labels.map((l) => l.name), milestone: i.milestone?.title ?? null })
    } catch {
      depCache.set(n, null)
    }
  }
  return depCache.get(n)
}

// ---------------------------------------------------------------- check every draft

const checked = []
let failed = 0
for (const path of rest) {
  const text = readFile(path)
  if (text === null) {
    log(`cannot read ${path}`)
    failed++
    continue
  }
  const c = check(parseDraft(text))
  c.path = path
  checked.push(c)
  const show = (name, list) => list.length && log(`${name}:\n${list.map((l) => `  - ${l}`).join('\n')}`)
  log(`\n${path}`)
  show('errors', c.errors)
  show('warnings', c.warnings)
  log(c.plan)
  if (flags.show) console.log(c.body)
  if (c.errors.length) failed++
}

if (flags['dry-run']) {
  log(failed ? `dry run: ${failed} draft(s) with errors, nothing would be filed` : `dry run: ${checked.length} would be filed`)
  process.exit(failed ? 1 : 0)
}
if (failed) {
  log('not filed: fix the errors above (every draft of a run is filed together, or none)')
  process.exit(1)
}

// ---------------------------------------------------------------- file them, in the order given

const projectId = gh(['project', 'view', '1', '--owner', 'benburw3ll', '--format', 'json', '--jq', '.id'])
for (const c of checked) {
  let itemId
  let url = null
  if (asDraft) {
    itemId = createDraft(c.title, c.body)
  } else {
    const args = ['issue', 'create', '--repo', REPO, '--title', c.title, '--body-file', '-']
    if (c.milestone) args.push('--milestone', c.milestone.title)
    for (const l of c.labels) args.push('--label', l)
    url = sh('gh', args, { input: c.body })
    itemId = addItem(url)
  }
  const set = (name, value) => value != null && setField(projectId, itemId, fields[name], value)
  set('Status', c.status)
  set('Version', c.version)
  set('Agent', c.agent)
  if (c.area) set('Area', c.area)
  if (c.order !== null && !asDraft) set('Build order', c.order)
  console.log(url ?? `draft item ${itemId}`)
  log(`filed and placed: ${c.plan}`)
}
const newMilestones = new Set(checked.map((c) => c.milestone?.title).filter((t) => t && !road.order.has(milestoneCode(t))))
for (const t of newMilestones) log(`next: ${t} has no Roadmap row yet: outcome.mjs, or references/outcome-shape.md`)

// ---------------------------------------------------------------- one draft's checks

function check({ meta, body }) {
  const errors = []
  const warnings = []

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
  if (milestone && order === null) warnings.push(`${milestone.title} has no row in the Roadmap table, so no Build order (outcome.mjs adds one)`)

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
    // A stale "What exists today" is a wrong brief: every path it names must be in the checkout.
    const exists = sectionText(body, 'What exists')
    const missingPaths = [...new Set([...exists.matchAll(/`((?:apps|packages|plugins|scripts|docs|\.claude|\.github)\/[^`\s]+)`/g)].map((m) => m[1]))]
      .filter((p) => !existsSync(join(docs, p)))
    if (missingPaths.length) warnings.push(`"What exists today" names paths not in this checkout: ${missingPaths.join(', ')} (checked against ${docs})`)
    // A dependency Codex owns blocks the Claude worker until the owner moves it; a missing one is a typo.
    for (const d of b.depends) {
      const dep = issueOf(d)
      if (!dep) warnings.push(`depends on #${String(d)}, which doesn't exist (or can't be read)`)
      else if (dep.state === 'OPEN' && codexOwned(dep) && agent !== 'Codex') warnings.push(`depends on #${String(d)}, which Codex owns (label \`codex\`): the Claude worker can't take this until the owner moves #${String(d)} or it merges`)
    }
  }
  if (b.lore) warnings.push('the body already has a **Lore:** line; the front matter `lore:` is ignored')
  const personal = findPersonal(`${title}\n${body}`, names)
  if (personal.length) errors.push(`says ${personal.join(' and ')}: issues are public and say "the owner"`)
  if (!names.length) warnings.push('no owner name in profile.local.json or git config, so the owner-name check was skipped')

  const parts = []
  if (!asDraft && milestone) parts.push(`Part of the **${milestone.title}** milestone.`)
  if (meta.lore && !b.lore) parts.push(`**Lore:** _${meta.lore.trim().replace(/^_|_$/g, '')}_`)
  const cleaned = body
    .split('\n')
    .filter((l) => !/^Part of the \*\*/.test(l) && !/^Add this issue to the Silas Portals Project/.test(l))
    .join('\n')
    .trim()
  const finalBody = [...parts, '', cleaned].join('\n').trim() + '\n'
  const plan = asDraft
    ? `draft item "${title}" · Area ${area ?? '-'} · Version ${version} · Status ${status}`
    : `issue "${title}" · ${milestone?.title ?? 'no milestone'} · labels [${wantLabels.join(', ')}] · Area ${area} · Version ${version} · Agent ${agent} · Status ${status} · Build order ${order ?? '-'}`
  return { title, milestone, labels: wantLabels, area, version, agent, status, order, body: finalBody, plan, errors, warnings }
}
