// audit.mjs [--fix] [--json] [--brief] [--fresh]: checks that the planning is up to date, in one
// read of GitHub and the docs (cached for a few minutes; --fresh reads anew), and prints what to
// do, grouped by who does it (--brief: counts and the first three lines of each group):
//   Fix now   mechanical Project edits; `--fix` applies them (the Version follows the milestone
//             title and the labels: lib.mjs versionOf)
//   Decide    the owner's calls (never made for them)
//   Write     an issue or a doc an agent should rewrite
//   Lore      the story layer: lore words in specs, board lore missing from the chronicle
//   Tidy      worktrees and branches whose PRs merged
// Read-only without --fix. Progress goes to stderr, the report to stdout.
import { join } from 'node:path'
import {
  addItem, codexOwned, docsRoot, fetchFields, fetchIssues, fetchMilestones, fetchProject, fetchPulls, findLore,
  findPersonal, isDeferred, localGit, log, loreTerms, milestoneCode, milestoneVersion, ownerNameWords,
  parseArgs, readBody, readFile, repoRoot, roadmap, setField, versionOf,
} from './lib.mjs'

const { flags } = parseArgs(process.argv.slice(2), [])
const root = repoRoot()
const docs = docsRoot()

log('reading the Project, the issues, the milestones, the PRs and the docs…')
const project = fetchProject()
const issues = fetchIssues()
const milestones = fetchMilestones()
const openPulls = fetchPulls('open')
const mergedPulls = fetchPulls('merged', 300)
const road = roadmap(docs)
const git = localGit(root)
const terms = loreTerms()
const names = ownerNameWords(root)
const loreText = ['README.md', 'chronicle.md'].map((f) => readFile(join(docs, 'docs/lore', f)) ?? '').join('\n')
const fields = flags.fix ? fetchFields() : null

const byNumber = new Map(issues.map((i) => [i.number, i]))
const itemByNumber = new Map(project.items.filter((i) => i.kind === 'issue').map((i) => [i.number, i]))
const msByCode = new Map(milestones.map((m) => [m.code, m]))
const orderOf = (issue) => road.order.get(milestoneCode(issue?.milestone)) ?? null
const pullClosing = new Map()
for (const p of openPulls) for (const n of p.closes) pullClosing.set(n, p)
const branchFor = (n) => git.branches.find((b) => new RegExp(`(^|[/-])${n}(-|$)`).test(b)) ?? null

const fix = []
const decide = []
const write = []
const lore = []
const tidy = []
const ok = []
const ref = (i) => `#${i.number} ${i.title}`

// ---------------------------------------------------------------- the Project against the issues

for (const issue of issues) {
  const item = itemByNumber.get(issue.number)
  if (!item) {
    if (issue.state === 'OPEN') fix.push({ text: `${ref(issue)}: open and not in the Project → add it`, apply: () => addToProject(issue) })
    continue
  }
  if (issue.state === 'CLOSED' && item.status !== 'Done') {
    fix.push({ text: `${ref(issue)}: closed, Status ${item.status ?? 'unset'} → Done`, apply: () => set(item, 'Status', 'Done') })
  }
  if (issue.state === 'OPEN' && item.status === 'Done') {
    decide.push(`${ref(issue)}: open but Status Done. Reopened on purpose (set Todo), or close it?`)
  }
  const expectedOrder = orderOf(issue)
  if (expectedOrder !== null && item.order !== expectedOrder) {
    fix.push({ text: `${ref(issue)}: Build order ${item.order ?? 'unset'} → ${expectedOrder} (${milestoneCode(issue.milestone)})`, apply: () => set(item, 'Build order', expectedOrder) })
  }
  if (issue.state === 'OPEN' && !issue.milestone && !issue.labels.includes('bug')) {
    decide.push(`${ref(issue)}: open with no milestone. Which outcome, or is it a bug (label it)?`)
  }
  // The Version follows the milestone title and the labels (lib.mjs versionOf), so a hand-set value
  // that disagrees is put back: change the title or the label to move an issue.
  const version = versionOf(issue)
  if (version && item.version !== version) {
    const why = isDeferred(issue) ? `${milestoneCode(issue.milestone)}, ${issue.labels.filter((l) => l === 'later' || l === 'parked').join('/')}` : milestoneCode(issue.milestone)
    fix.push({ text: `${ref(issue)}: Version ${item.version ?? 'unset'} → ${version} (${why})`, apply: () => set(item, 'Version', version) })
  }
  // `codex-safe` is advisory (AGENTS.md, "Codex one-offs"); only `codex` and `codex: claimed` mean Codex owns the issue.
  const codex = issue.labels.includes('codex') || issue.labels.includes('codex: claimed')
  if (!item.agent) {
    const agent = codex ? 'Codex' : 'Claude'
    fix.push({ text: `${ref(issue)}: Agent unset → ${agent}`, apply: () => set(item, 'Agent', agent) })
  } else if (codex !== (item.agent === 'Codex')) {
    decide.push(`${ref(issue)}: the \`codex\` label and Agent ${item.agent} disagree. Only you move work between them.`)
  }
  if (!item.area) write.push(`${ref(issue)}: set Area${suggestArea(issue)}`)
  if (issue.state === 'OPEN') {
    const pr = pullClosing.get(issue.number)
    if (pr && item.status !== 'In Progress') {
      fix.push({ text: `${ref(issue)}: PR #${pr.number} is open for it, Status ${item.status ?? 'unset'} → In Progress`, apply: () => set(item, 'Status', 'In Progress') })
    }
    if (item.status === 'In Progress' && !pr && !branchFor(issue.number)) {
      decide.push(`${ref(issue)}: In Progress with no open PR and no local branch. Still being built, or back to Todo?`)
    }
    if (item.status === 'Needs Benny' && pr) decide.push(`${ref(issue)}: Needs Benny, but PR #${pr.number} is open for it.`)
  }
}
for (const item of project.items.filter((i) => i.kind === 'pr')) {
  decide.push(`PR #${item.number} is a Project item of its own (issues are the work list): remove it from the Project?`)
}

// ---------------------------------------------------------------- the issue bodies

let loreLines = 0
const missingSections = []
const closedOpenBoxes = []
for (const issue of issues) {
  const b = readBody(issue.body)
  if (b.lore) loreLines++
  const item = itemByNumber.get(issue.number)
  const isBug = issue.labels.includes('bug')
  const isLore = issue.labels.includes('lore') || item?.area === 'Design'
  const personal = findPersonal(`${issue.title}\n${issue.body}`, names)
  if (personal.length) decide.push(`${ref(issue)}: says ${personal.join(' and ')}. Issues are public and say "the owner".`)
  if (issue.state !== 'OPEN') {
    if (b.boxesOpen > 0) closedOpenBoxes.push(`#${issue.number} (${b.boxesOpen})`)
    continue
  }
  if (!isBug && issue.milestone) {
    const missing = ['why', 'exists', 'scope', 'done'].filter((k) => !b.sections[k])
    if (missing.length) missingSections.push({ text: `#${issue.number} (${missing.map(sectionName).join(', ')})`, version: versionOf(issue) ?? 'v1' })
    else if (b.boxesOpen + b.boxesTicked === 0) write.push(`${ref(issue)}: "Done when" has no boxes.`)
  }
  if (isBug) {
    const missing = ['happened', 'expected', 'steps'].filter((k) => !b.sections[k])
    if (missing.length) write.push(`${ref(issue)}: a bug missing ${missing.map(sectionName).join(', ')}.`)
  }
  if (b.boxesOpen === 0 && b.boxesTicked > 0) write.push(`${ref(issue)}: every box is ticked. Close it, or add what is left.`)
  const myOrder = orderOf(issue)
  const later = []
  const codexDeps = []
  for (const d of b.depends) {
    const dep = byNumber.get(d)
    if (!dep) write.push(`${ref(issue)}: depends on #${d}, which doesn't exist.`)
    else if (dep.state === 'OPEN' && myOrder !== null && orderOf(dep) !== null && orderOf(dep) > myOrder) later.push(`#${d} (${orderOf(dep)})`)
    // A Claude issue behind a Codex one waits on the owner: Claude sessions never take a codex issue.
    if (dep && dep.state === 'OPEN' && codexOwned(dep) && !codexOwned(issue)) codexDeps.push(`#${d}`)
  }
  if (codexDeps.length) decide.push(`${ref(issue)}: waits on ${codexDeps.join(', ')}, which Codex owns (the codex label). The Claude worker can't start it until Codex finishes or you move the label.`)
  if (later.length) decide.push(`${ref(issue)} (build order ${myOrder}) depends on ${later.join(', ')}, which come later. Move one side.`)
  for (const d of b.blocked) {
    const dep = byNumber.get(d)
    if (dep?.state === 'CLOSED') write.push(`${ref(issue)}: says it is blocked by #${d}, which is closed. Update the body.`)
  }
  if (!isLore) {
    const words = findLore(`${issue.title}\n${b.spec}`, terms)
    if (words.length) lore.push(`${ref(issue)}: lore words in the spec (${words.join(', ')}). Keep them to the Lore line, or label the issue \`lore\` if the lore is its subject.`)
  }
  if (issue.labels.includes('lore') && !b.lore) write.push(`${ref(issue)}: labelled \`lore\` with no **Lore:** line saying which entry it comes from.`)
}
// A brief is rewritten when its outcome is next, not before: the code it describes moves until then.
const missingNow = missingSections.filter((m) => m.version === 'v1')
const missingLater = missingSections.length - missingNow.length
if (missingNow.length) write.push(`${missingNow.length} open v1 issues lack sections of the feature template, so a builder would have to guess (rewrite each before it is built; references/issue-shape.md): ${missingNow.map((m) => m.text).join(', ')}.`)
if (missingLater) ok.push(`${missingLater} v1.1 and Later issues lack sections; rewrite each when its outcome is next (audit.mjs --json lists them)`)
if (closedOpenBoxes.length) write.push(`${closedOpenBoxes.length} closed issues still have open "Done when" boxes (tick what is met, or comment what was left out and where it went): ${closedOpenBoxes.join(', ')}.`)
if (loreLines) ok.push(`${loreLines} issue${loreLines > 1 ? 's carry' : ' carries'} a Lore line`)
const closedOffBoard = issues.filter((i) => i.state === 'CLOSED' && !itemByNumber.has(i.number)).length
if (closedOffBoard) ok.push(`${closedOffBoard} closed issues are not in the Project (closed before it existed; nothing to do)`)

// ---------------------------------------------------------------- drafts

const drafts = project.items.filter((i) => i.kind === 'draft')
// A draft titled "Decide: …", "Do: …", "Check: …" or "Confirm: …" is one of the owner's items (a Needs Benny
// call with its recommendation), not lore, so the chronicle check leaves it out.
const ownerItem = (d) => /^"?(Decide|Do|Check|Confirm):/i.test(d.title)
for (const d of drafts) {
  const personal = findPersonal(`${d.title}\n${d.body ?? ''}`, names)
  if (personal.length) decide.push(`draft "${d.title}": says ${personal.join(' and ')}. Reword before the Project goes public.`)
  if (ownerItem(d)) continue
  const words = d.title.toLowerCase().replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/).filter((w) => w.length >= 5)
  const inLore = words.some((w) => loreText.toLowerCase().includes(w.replace(/(ing|s)$/, '')))
  if (words.length && !inLore) lore.push(`draft "${d.title}": not in docs/lore. Add it to the chronicle if it is canon, or drop the draft if the story moved on.`)
}
if (drafts.length) ok.push(`${drafts.length} drafts wait for the owner (${drafts.filter((d) => d.status === 'Needs Benny').length} Needs Benny)`)

const chronicle = readFile(join(docs, 'docs/lore/chronicle.md')) ?? ''
for (const m of chronicle.matchAll(/^## (.+)$/gm)) {
  const section = chronicle.slice(m.index).split(/^## /m)[1] ?? ''
  if (/Summons produced:\s*none/i.test(section)) lore.push(`chronicle "${m[1]}": no summons yet. Map it when the owner asks (references/lore-to-engineering.md).`)
}

// ---------------------------------------------------------------- the roadmap against the milestones

for (const row of road.rows) {
  if (row.code.startsWith('M')) continue
  const ms = msByCode.get(row.code)
  if (!ms) {
    write.push(`roadmap row ${row.code} has no milestone on GitHub.`)
    continue
  }
  const st = row.status.toLowerCase()
  // A `later` or `parked` issue sits in its outcome but isn't part of its "done when".
  const openNow = issues.filter((i) => i.state === 'OPEN' && i.milestone === ms.title && !isDeferred(i)).length
  const deferred = ms.open - openNow
  const tail = deferred ? ` (${deferred} later/parked left open on purpose)` : ''
  if (st.startsWith('done')) {
    if (ms.state === 'OPEN' && ms.open === 0) decide.push(`${ms.title}: the roadmap says Done and every issue is closed, but the milestone is open. Close it?`)
    if (openNow > 0) write.push(`${ms.title}: the roadmap says Done but ${openNow} issue${openNow > 1 ? 's are' : ' is'} open${tail}. Fix the table or move the issues.`)
  } else if (st.startsWith('in progress')) {
    if (openNow === 0) write.push(`${ms.title}: the roadmap says In progress but no issue is open${tail}. Say Done (with the date) in the table.`)
  } else if (/^(planned|later|parked)/.test(st)) {
    if (ms.closed > 0 && openNow > 0 && !/started/.test(st)) write.push(`${ms.title}: the roadmap says ${row.status} but ${ms.closed} of ${ms.closed + ms.open} issues are closed. Say Started in the table.`)
    if (openNow === 0 && ms.closed > 0) write.push(`${ms.title}: the roadmap says ${row.status} but every issue is closed${tail}.`)
  }
  if (ms.state === 'CLOSED' && !/^(done|dropped)/.test(st)) write.push(`${ms.title}: the milestone is closed but the roadmap says ${row.status}.`)
  if (milestoneVersion(row.name) !== milestoneVersion(ms.title)) write.push(`${ms.title}: the milestone title says ${milestoneVersion(ms.title)} but the Roadmap row says ${milestoneVersion(row.name)}. The title is the source; fix the table.`)
}
for (const ms of milestones) {
  if (ms.code && !road.order.has(ms.code)) write.push(`${ms.title}: a milestone with no row in the Roadmap table (docs/ARCHITECTURE.md), so it has no build order.`)
  const personal = findPersonal(ms.description, names)
  if (personal.length) decide.push(`${ms.title}: its description says ${personal.join(' and ')}.`)
}

// ---------------------------------------------------------------- tidy

const mergedBranches = new Set(mergedPulls.map((p) => p.headRefName))
for (const w of git.worktrees) {
  if (w.branch && mergedBranches.has(w.branch) && !w.path.replace(/\\/g, '/').endsWith(root.replace(/\\/g, '/'))) {
    tidy.push(`worktree ${w.path} is on ${w.branch}, whose PR merged: remove it (another session's worktree stays until it is done).`)
  }
}
const staleBranches = git.branches.filter((b) => mergedBranches.has(b) && b !== 'main')
if (staleBranches.length) tidy.push(`${staleBranches.length} local branches whose PR merged: ${staleBranches.slice(0, 8).join(', ')}${staleBranches.length > 8 ? ', …' : ''} (git branch -d).`)

// ---------------------------------------------------------------- apply and print

if (flags.fix) {
  log(`applying ${fix.length} fixes…`)
  for (const f of fix) {
    try {
      f.apply()
      f.text += ' ✓'
    } catch (err) {
      f.text += ` ✗ ${String(err.message ?? err).split('\n')[0]}`
    }
  }
}

const openIssues = issues.filter((i) => i.state === 'OPEN').length
const head = `# Planning audit, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`
const summary = `Project ${project.items.length} items (${itemByNumber.size} issues, ${drafts.length} drafts). Issues ${issues.length} (${openIssues} open). Milestones ${milestones.length} (${milestones.filter((m) => m.state === 'OPEN').length} open). Open PRs ${openPulls.length}.${names.length ? '' : ' (No owner name in profile.local.json or git config, so the owner-name check was skipped.)'}`

if (flags.json) {
  console.log(JSON.stringify({ summary, fix: fix.map((f) => f.text), decide, write, lore, tidy, ok, laterRewrites: missingSections.filter((m) => m.version !== 'v1').map((m) => m.text) }, null, 2))
} else {
  const shown = (list) => (flags.brief && list.length > 3 ? [...list.slice(0, 3), `… and ${list.length - 3} more (without --brief)`] : list)
  const section = (title, list, note = '') => (list.length ? `\n## ${title} (${list.length})${note}\n\n${shown(list).map((l) => `- ${l}`).join('\n')}\n` : '')
  console.log(head + '\n\n' + summary + '\n' +
    section('Fix now', fix.map((f) => f.text), flags.fix ? '' : ' — `audit.mjs --fix` applies these') +
    section('Decide (the owner)', decide) +
    section('Write (an agent)', write) +
    section('Lore', lore) +
    section('Tidy', tidy) +
    (ok.length ? `\n## Also\n\n${ok.map((l) => `- ${l}`).join('\n')}\n` : '') +
    (fix.length + decide.length + write.length + lore.length + tidy.length === 0 ? '\nEverything is in step.\n' : ''))
}

// ---------------------------------------------------------------- helpers

function set(item, fieldName, value) {
  setField(project.id, item.id, fields[fieldName], value)
}

function addToProject(issue) {
  const id = addItem(issue.url)
  const item = { id, number: issue.number }
  const order = orderOf(issue)
  if (order !== null) set(item, 'Build order', order)
  const version = versionOf(issue)
  if (version) set(item, 'Version', version)
  set(item, 'Agent', issue.labels.includes('codex') ? 'Codex' : 'Claude')
  set(item, 'Status', issue.state === 'CLOSED' ? 'Done' : 'Todo')
}

function suggestArea(issue) {
  const l = issue.labels
  const guess = l.includes('security') ? 'Security'
    : l.includes('area: ci') ? 'CI and tooling'
    : l.includes('area: relay') ? 'Doors'
    : l.includes('area: desktop') ? 'Screens'
    : l.includes('area: docs') && l.length === 1 ? 'Docs and decisions'
    : null
  return guess ? ` (the labels suggest ${guess})` : ' (read it: Silas, Portals, Doors, Screens, Design, Operations, AI cost, Security, CI and tooling, or Docs and decisions)'
}

function sectionName(k) {
  return { why: '**Why**', exists: '**What exists today**', scope: '**Scope**', done: '**Done when**', happened: '**What happened**', expected: '**What should have happened**', steps: '**Steps**' }[k]
}
