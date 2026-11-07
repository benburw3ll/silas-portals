// place.mjs <issue>... [--area X] [--version X] [--agent X] [--status X] [--order N]: sets the
// Project fields of existing issues, adding each to the Project first when it isn't there. With
// no field flags, it only adds and sets the Build order from the milestone. Prints each item's
// fields afterwards. A --version that disagrees with the milestone title and the labels is put
// back by the next `audit.mjs --fix` (lib.mjs versionOf): move an issue by its milestone or label.
import {
  addItem, docsRoot, fetchFields, fetchProject, gh, log, milestoneCode, parseArgs, roadmap, setField, REPO,
} from './lib.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2), ['area', 'version', 'agent', 'status', 'order'])
const numbers = rest.map(Number).filter((n) => Number.isInteger(n) && n > 0)
if (!numbers.length) {
  log('usage: place.mjs <issue>... [--area X] [--version X] [--agent X] [--status X] [--order N]')
  process.exit(2)
}
const road = roadmap(docsRoot())
const fields = fetchFields()
const project = fetchProject()
const items = new Map(project.items.filter((i) => i.kind === 'issue').map((i) => [i.number, i]))

for (const n of numbers) {
  const issue = JSON.parse(gh(['api', `repos/${REPO}/issues/${n}`]))
  let item = items.get(n)
  if (!item) {
    const id = addItem(issue.html_url)
    item = { id, number: n }
    log(`#${n}: added to the Project`)
  }
  const set = (name, value) => value != null && setField(project.id, item.id, fields[name], value)
  const changes = []
  for (const name of ['Area', 'Version', 'Agent', 'Status']) {
    const v = flags[name.toLowerCase()]
    if (v) changes.push(`${name}=${set(name, v)}`)
  }
  const order = flags.order ? Number(flags.order) : road.order.get(milestoneCode(issue.milestone?.title)) ?? null
  if (order !== null && order !== item.order) changes.push(`Build order=${set('Build order', order)}`)
  console.log(`#${n} ${issue.title}: ${changes.length ? changes.join(' ') : 'nothing to change'}`)
}
