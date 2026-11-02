// Claude Code statusLine command: saves the claude.ai plan limits (rate_limits) to data\claude-limits.json
// for the Usage widget, then prints a short status line. Wired up in ~/.claude/settings.json.
import fs from 'node:fs'
import { DATA } from './paths.mjs'

let raw = ''
for await (const c of process.stdin) raw += c
let j = {}
try { j = JSON.parse(raw) } catch {}
const rl = j.rate_limits || {}
const file = DATA + '\\claude-limits.json'
if (rl.five_hour || rl.seven_day) {
  let prev = {}
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  const out = { five_hour: rl.five_hour || prev.five_hour || null, seven_day: rl.seven_day || prev.seven_day || null, updated_at: new Date().toISOString() }
  try { fs.writeFileSync(file + '.tmp', JSON.stringify(out)); fs.renameSync(file + '.tmp', file) } catch {}
}
const pct = w => w && w.used_percentage != null ? Math.round(w.used_percentage) + '%' : '-'
const parts = [j.model?.display_name || 'Claude']
if (j.context_window?.used_percentage != null) parts.push(`ctx ${Math.round(j.context_window.used_percentage)}%`)
if (rl.five_hour || rl.seven_day) parts.push(`5h ${pct(rl.five_hour)}`, `wk ${pct(rl.seven_day)}`)
console.log(parts.join(' · '))
