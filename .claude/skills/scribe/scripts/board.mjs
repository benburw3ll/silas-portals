// board.mjs [--all] [--milestone O5,N6] [--area Silas] [--drafts]: the board in build order, one
// line per issue: milestones with their counts, then their open issues (closed too with --all) as
//   #n [Status] (Area) title {labels}
// and the draft items at the end (--drafts: only those). The cheap way to see the whole plan
// before picking or filing. The Roadmap is read from this checkout (a worktree's own docs).
import { docsRoot, fetchMilestones, fetchProject, log, milestoneCode, parseArgs, roadmap } from './lib.mjs'

const { flags } = parseArgs(process.argv.slice(2), ['milestone', 'area'])
const road = roadmap(docsRoot())
log('reading the Project and the milestones…')
const project = fetchProject()
const milestones = fetchMilestones().sort((a, b) => (road.order.get(a.code) ?? 99) - (road.order.get(b.code) ?? 99))
const issues = project.items.filter((i) => i.kind === 'issue')
const wants = flags.milestone ? flags.milestone.split(',').map((s) => milestoneCode(s.trim()) ?? s.trim()) : null
const want = wants !== null || Boolean(flags.drafts)

for (const ms of milestones) {
  if (flags.drafts) break
  if (wants && !wants.includes(ms.code)) continue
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
if (drafts.length && (!want || flags.drafts)) {
  console.log(`\n## Drafts (ideas, not work) — ${drafts.length}`)
  for (const d of drafts) console.log(`draft [${d.status ?? '-'}] (${d.area ?? '-'}, ${d.version ?? '-'}) ${d.title}`)
}
