// show.mjs <n>... [--section why,exists,scope,done,depends,refs] [--fresh]: an issue's title,
// state, labels, milestone and body, from the issues list every script of a session shares
// (lib.mjs cached), so reading ten briefs costs no REST call. --section prints only those parts:
// "exists" is "What exists today", "done" is "Done when", "depends" and "refs" are their one line.
// The cheap way to read what an issue says before writing one that builds on it.
import { fetchIssues, log, parseArgs, sectionText } from './lib.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2), ['section'])
const numbers = rest.map(Number).filter((n) => Number.isInteger(n) && n > 0)
if (!numbers.length) {
  log('usage: show.mjs <n>... [--section why,exists,scope,done,depends,refs] [--fresh]')
  process.exit(2)
}
const HEADINGS = { why: 'Why', exists: 'What exists', scope: 'Scope', done: 'Done when', depends: 'Depends on', refs: 'Refs' }
const wanted = (flags.section ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
for (const w of wanted) {
  if (!HEADINGS[w]) {
    log(`no section "${w}" (have: ${Object.keys(HEADINGS).join(', ')})`)
    process.exit(2)
  }
}

const issues = new Map(fetchIssues().map((i) => [i.number, i]))
for (const n of numbers) {
  const i = issues.get(n)
  if (!i) {
    console.log(`\n## #${String(n)}: not an issue (a PR, or newer than the cache: --fresh)`)
    continue
  }
  console.log(`\n## #${String(n)} ${i.title}`)
  console.log(`${i.state.toLowerCase()} · ${i.milestone ?? 'no milestone'} · [${i.labels.join(', ')}]`)
  if (!wanted.length) {
    console.log('', i.body.trim())
    continue
  }
  const lines = i.body.split('\n')
  for (const w of wanted) {
    const heading = HEADINGS[w]
    if (w === 'depends' || w === 'refs') {
      const line = lines.find((l) => new RegExp(`^\\*\\*${heading}`).test(l))
      console.log(line ?? `(no ${heading} line)`)
      continue
    }
    const text = sectionText(i.body, heading).trim()
    console.log(`\n**${heading}**\n${text || '(empty)'}`)
  }
}
