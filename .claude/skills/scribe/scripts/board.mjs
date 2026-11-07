// board.mjs [--all] [--milestone O5] [--area Silas]: the board in build order, one line per issue:
// milestones with their counts, then their open issues (closed too with --all) as
//   #n [Status] (Area) title {labels}
// and the draft items at the end. The cheap way to see the whole plan before picking or filing.
import { fetchMilestones, fetchProject, log, milestoneCode, parseArgs, repoRoot, roadmap } from './lib.mjs'

const { flags } = parseArgs(process.argv.slice(2), ['milestone', 'area'])
const road = roadmap(repoRoot())
log('reading the Project and the milestones…')
const project = fetchProject()
const milestones = fetchMilestones().sort((a, b) => (road.order.get(a.code) ?? 99) - (road.order.get(b.code) ?? 99))
const issues = project.items.filter((i) => i.kind === 'issue')
const want = flags.milestone ? milestoneCode(flags.milestone) ?? flags.milestone : null

for (const ms of milestones) {
  if (want && ms.code !== want) continue
  const row = road.rows.find((r) => r.code === ms.code)
  const mine = issues
    .filter((i) => i.milestone === ms.title && (flags.all || i.state === 'OPEN') && (!flags.area || i.area?.toLowerCase() === flags.area.toLowerCase()))
    .sort((a, b) => a.number - b.number)
  if (want || mine.length || !flags.area) {
    console.log(`\n## ${road.order.get(ms.code) ?? '-'}. ${ms.title} — ${ms.open} open, ${ms.closed} closed${ms.state === 'CLOSED' ? ', milestone closed' : ''}${row ? ` · roadmap: ${row.status}` : ' · no roadmap row'}`)
  }
  for (const i of mine) {
    console.log(`#${i.number} [${i.status ?? '-'}] (${i.area ?? '-'}) ${i.title}${i.labels.length ? ` {${i.labels.join(', ')}}` : ''}${i.state === 'CLOSED' ? ' ✓' : ''}`)
  }
}
const loose = issues.filter((i) => !i.milestone && (flags.all || i.state === 'OPEN'))
if (loose.length && !want) {
  console.log('\n## No milestone')
  for (const i of loose) console.log(`#${i.number} [${i.status ?? '-'}] (${i.area ?? '-'}) ${i.title}${i.labels.length ? ` {${i.labels.join(', ')}}` : ''}${i.state === 'CLOSED' ? ' ✓' : ''}`)
}
const drafts = project.items.filter((i) => i.kind === 'draft')
if (drafts.length && !want) {
  console.log(`\n## Drafts (ideas, not work) — ${drafts.length}`)
  for (const d of drafts) console.log(`draft [${d.status ?? '-'}] (${d.area ?? '-'}, ${d.version ?? '-'}) ${d.title}`)
}
