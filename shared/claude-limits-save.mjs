// Saves Claude plan limits to data\claude-limits.json for the Usage widget.
// Input (stdin or argv[2]): the desktop app's get_usage JSON (whole result or just its "plan" object).
// Used by the hourly "Claude usage for widget" scheduled task; the terminal statusLine writes the same file.
import fs from 'node:fs'
import { DATA } from './paths.mjs'

let raw = process.argv[2]
if (!raw) { raw = ''; for await (const c of process.stdin) raw += c }
const j = JSON.parse(raw)
const plan = j.plan || j
if (plan.status !== 'ok') { console.error('plan limits not available: ' + (plan.status || 'unknown')); process.exit(1) }
const win = re => {
  const w = (plan.windows || []).find(w => re.test(w.label))
  return w ? { used_percentage: Number(w.percentUsed), resets_at: Math.floor(Date.parse(w.resetsAt) / 1000) } : null
}
const out = { five_hour: win(/5-hour/i), seven_day: win(/weekly.*all models/i) || win(/weekly/i), updated_at: new Date().toISOString(), source: 'desktop-app' }
const file = DATA + '\\claude-limits.json'
fs.writeFileSync(file + '.tmp', JSON.stringify(out)); fs.renameSync(file + '.tmp', file)
console.log(JSON.stringify(out))
