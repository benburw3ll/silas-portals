// outcome.mjs new "<code> · <Plain name>" --after <code> --outcome "<one line>" --description <file> [--dry-run]
//
// Shapes a new outcome in one step (references/outcome-shape.md): creates the GitHub milestone
// from the description file (one paragraph of why, then "**Done when:** …"), inserts its Roadmap
// row after the given outcome in docs/ARCHITECTURE.md with Status Planned, and rewrites the Build
// order line in AGENTS.md ("O1 = 1, N1–N6 = 2–7, O2–O4 = 8–10, O12 = 11, …") from the table's new order. The
// docs change is a diff in this checkout for the session's one PR; the Project's Build orders are renumbered
// by the next `audit.mjs --fix`. --dry-run prints the row and the line and creates nothing.
//
// It never closes or renames a milestone, and never moves an existing row: those are the owner's.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO, docsRoot, fetchMilestones, gh, log, milestoneCode, parseArgs, readFile, roadmap } from './lib.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2), ['after', 'outcome', 'description'])
const [verb, title] = rest
if (verb !== 'new' || !title || !flags.after || !flags.outcome || !flags.description) {
  log('usage: outcome.mjs new "<code> · <Plain name>" --after <code> --outcome "<one line>" --description <file> [--dry-run]')
  process.exit(2)
}
const code = milestoneCode(title)
if (!code) {
  log(`the title must start with an outcome code and " · ": "N6 · Widgets that fit the desktop", not "${title}"`)
  process.exit(2)
}
const name = title.slice(title.indexOf('·') + 1).trim()
const description = readFile(flags.description)
if (description === null || !/\*\*Done when:?\*\*/i.test(description)) {
  log(`the description file must exist and hold a "**Done when:**" sentence (${flags.description})`)
  process.exit(2)
}
const docs = docsRoot()
const road = roadmap(docs)
const after = milestoneCode(flags.after) ?? flags.after
if (!road.order.has(after)) {
  log(`no Roadmap row for ${after} (have: ${[...road.order.keys()].join(', ')})`)
  process.exit(2)
}
if (road.order.has(code)) {
  log(`${code} already has a Roadmap row`)
  process.exit(2)
}

// ---------------------------------------------------------------- the Roadmap row

const archPath = join(docs, 'docs/ARCHITECTURE.md')
let arch = readFile(archPath)
const afterRow = road.rows.find((r) => r.code === after)
const lineOf = arch.split('\n').find((l) => new RegExp(`^\\|\\s*${after}\\s`).test(l))
const widths = lineOf.split('|').slice(1, -1).map((c) => c.length)
const cell = (text, w) => ` ${text}`.padEnd(w, ' ')
const row = `|${cell(`${code} ${name}`, widths[0])}|${cell(flags.outcome, widths[1])}|${cell('Planned', widths[2])}|`
arch = arch.replace(lineOf + '\n', lineOf + '\n' + row + '\n')

// ---------------------------------------------------------------- the Build order line in AGENTS.md

const codes = [...road.order.keys()]
codes.splice(codes.indexOf(after) + 1, 0, code)
// The line walks the table in its order and names each run: a range only where the codes are
// consecutive too (O2, O3, O4 at 8, 9, 10 is "O2–O4 = 8–10"), else one entry per outcome
// ("O12 = 11"). The table's order isn't numeric, so a range per letter named the wrong outcomes (#775).
const runs = []
for (const c of codes) {
  const last = runs.at(-1)
  const prev = last?.at(-1)
  if (prev && prev[0] === c[0] && Number(c.slice(1)) === Number(prev.slice(1)) + 1) last.push(c)
  else runs.push([c])
}
const at = (c) => codes.indexOf(c) + 1
const span = (list) => (list.length > 1 ? `${list[0]}–${list.at(-1)} = ${at(list[0])}–${at(list.at(-1))}` : `${list[0]} = ${at(list[0])}`)
const line = runs.map(span).join(', ')
const agentsPath = join(docs, 'AGENTS.md')
let agents = readFile(agentsPath)
const old = /The outcome's place in the Roadmap: [^|]*?(?=\s*\|)/.exec(agents)
if (!old) {
  log('AGENTS.md has no "The outcome\'s place in the Roadmap:" cell to rewrite')
  process.exit(2)
}
agents = agents.replace(old[0], `The outcome's place in the Roadmap: ${line}`)

// ---------------------------------------------------------------- do it

log(`row after ${afterRow.code} ${afterRow.name}:\n${row}`)
log(`AGENTS.md Build order: ${line}`)
if (flags['dry-run']) {
  log('dry run: nothing written, no milestone made')
  process.exit(0)
}
const existing = fetchMilestones().find((m) => m.code === code)
if (existing) log(`milestone ${existing.title} exists already (#${String(existing.number)}); not making another`)
else {
  const made = JSON.parse(gh(['api', '-X', 'POST', `repos/${REPO}/milestones`, '-f', `title=${title}`, '-f', `description=${description.trim()}`]))
  log(`milestone ${made.number} ${made.title} made`)
}
writeFileSync(archPath, arch)
writeFileSync(agentsPath, agents)
log(`written: docs/ARCHITECTURE.md (the row) and AGENTS.md (the Build order line) in ${docs}`)
log('next: say where it runs in the paragraph under the table, run prettier on the two files, commit them to the one PR of this session (never a PR of their own), file its issues with file.mjs, then audit.mjs --fix renumbers the Project')
