// Checks that every widget is wired in everywhere it needs to be: node hub\check-widgets.mjs  (exit 1 on any error).
// It reads files and loads the registry (tools.mjs modules); it starts nothing and calls no API.
import fs from 'node:fs'; import path from 'node:path'
import * as P from '../shared/paths.mjs'
const reg = await import('./registry.mjs')
const errors = [], warnings = []
const err = (k, m) => errors.push(`${k}: ${m}`), warn = (k, m) => warnings.push(`${k}: ${m}`)
const read = f => { try { return fs.readFileSync(f, 'utf8') } catch { return null } }
const agents = read(path.join(P.ROOT, 'AGENTS.md')) || '', readme = read(path.join(P.ROOT, 'README.md')) || ''
// Tool names that predate the "<key>_" prefix rule.
const OLD_NAMES = ['ai_usage']
const HUB_CALLERS = ['tray', 'panel', 'cli', 'telegram']

for (const d of fs.readdirSync(P.WIDGETS, { withFileTypes: true }).filter(d => d.isDirectory()))
  if (!fs.existsSync(path.join(P.WIDGETS, d.name, 'widget.json'))) err(d.name, 'folder has no widget.json, so the hub ignores it')

const seen = { order: {}, keys: {}, tools: {}, callers: {} }
for (const m of reg.MANIFESTS) {
  const k = m.key, dir = path.join(P.WIDGETS, k)
  if (!/^[a-z][a-z0-9]*$/.test(k)) err(k, 'folder name (the widget key) must be lowercase letters and digits')
  for (const f of ['name', 'about', 'entry']) if (typeof m[f] !== 'string' || !m[f].trim()) err(k, `widget.json needs "${f}"`)
  if (typeof m.order !== 'number') err(k, 'widget.json needs a numeric "order"')
  else if (seen.order[m.order]) err(k, `order ${m.order} is also used by ${seen.order[m.order]}`); else seen.order[m.order] = k
  if (m.entry && m.entry !== `${k}-widget.ps1`) err(k, `entry should be ${k}-widget.ps1`)
  if (!Array.isArray(m.callers ?? [])) err(k, '"callers" must be a list')
  // Process keys share one namespace: the API, Telegram /restart and the supervisor all use them.
  for (const x of [k, ...(m.daemons || []).map(d => d.key)]) { if (seen.keys[x]) err(k, `process key "${x}" clashes with ${seen.keys[x]}`); seen.keys[x] = k }
  for (const d of m.daemons || []) { if (!d.key || !d.name || !d.entry) err(k, 'each daemon needs key, name and entry')
    else if (!fs.existsSync(path.join(dir, d.entry))) err(k, `daemon entry ${d.entry} is missing`) }
  for (const c of m.callers || []) { if (HUB_CALLERS.includes(c) || seen.callers[c]) err(k, `caller "${c}" is already taken`); seen.callers[c] = k }

  // The entry script: paths first, pipe registered under the key, layout and pin keyed the same.
  const src = m.entry && read(path.join(dir, m.entry))
  if (m.entry && src == null) err(k, `entry script ${m.entry} is missing`)
  else if (src) {
    if (!/shared\\paths\.ps1/.test(src)) err(k, `${m.entry} must dot-source shared\\paths.ps1 first`)
    if (!src.includes(`Start-WidgetIpc '${k}'`)) err(k, `${m.entry} must call Start-WidgetIpc '${k}' (show/hide/reload)`)
    if (!/param\(\[switch\]\$preview/.test(src)) warn(k, `${m.entry} has no -preview switch (renders data\\${k}-preview.png with sample data)`)
    for (const f of ['LoadPos', 'SavePos', 'AttachLock']) for (const [, used] of src.matchAll(new RegExp(`${f} '([a-z0-9]+)'`, 'g'))) if (used !== k) err(k, `${f} '${used}' should use the key '${k}'`)
    if (!src.includes(`LoadPos '${k}'`)) warn(k, `${m.entry} doesn't use layout-lib (LoadPos/SavePos '${k}'), so its position isn't saved`)
    if (!src.includes(`AttachLock '${k}'`)) warn(k, `${m.entry} doesn't use lock-lib (AttachLock '${k}'), so it has no pin button`)
  }
  // Every PowerShell file in the folder: AI calls name a declared caller, and no hard-coded user paths beyond the paths.ps1 line.
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.ps1'))) {
    const s = read(path.join(dir, f))
    for (const [, c] of s.matchAll(/Invoke-AiChat '([a-z0-9]+)'/g)) if (!(m.callers || []).includes(c)) err(k, `${f} calls Invoke-AiChat '${c}' but "${c}" is not in callers (it would get no token)`)
    const hard = s.split(/\r?\n/).filter(l => /C:\\Users\\/i.test(l) && !/^\s*\.\s*'C:\\Users\\[^']+\\shared\\paths\.ps1'\s*$/.test(l))
    if (hard.length) warn(k, `${f} hard-codes a C:\\Users path (use $WH_* from paths.ps1): ${hard[0].trim().slice(0, 80)}`)
  }

  // tools.mjs: optional, but every tool needs a unique key-prefixed name, a description naming the widget, and a Bot-tab label.
  const toolsFile = path.join(dir, 'tools.mjs')
  if (fs.existsSync(toolsFile)) {
    const mod = await import(new URL(`../widgets/${k}/tools.mjs`, import.meta.url))
    if (!Array.isArray(mod.tools)) err(k, 'tools.mjs must export a tools array (use tool() from hub\\lib.mjs)')
    for (const t of mod.tools || []) {
      const n = t?.def?.name
      if (!n || typeof t.run !== 'function') { err(k, 'a tool is missing def.name or run'); continue }
      if (seen.tools[n]) err(k, `tool ${n} is also defined by ${seen.tools[n]}`); seen.tools[n] = k
      if (!n.startsWith(k + '_') && !OLD_NAMES.includes(n)) err(k, `tool ${n} should be named ${k}_<verb>`)
      if (!String(t.def.description || '').startsWith(m.name + ' widget')) err(k, `tool ${n}: description should start with "${m.name} widget" so the bot routes to it`)
      if (!mod.labels?.[n]) err(k, `tool ${n} has no entry in labels (the Bot tab's switch name)`)
    }
  } else warn(k, 'no tools.mjs, so the Telegram bot cannot use this widget')

  // Docs and the per-widget skill.
  if (!new RegExp('`' + k + '`').test(agents)) err(k, 'AGENTS.md Layout list does not name it')
  if (!readme.includes(`widgets/${k}`)) err(k, 'README.md widget table has no row for it')
  const skill = read(path.join(P.ROOT, '.claude', 'skills', `${k}-widget`, 'SKILL.md'))
  if (skill == null) err(k, `no skill at .claude\\skills\\${k}-widget\\SKILL.md`)
  else if (!new RegExp(`^name: ${k}-widget\\s*$`, 'm').test(skill)) err(k, `.claude\\skills\\${k}-widget\\SKILL.md frontmatter needs name: ${k}-widget`)
}

for (const w of warnings) console.log('warn  ' + w)
for (const e of errors) console.log('ERROR ' + e)
console.log(`${reg.MANIFESTS.length} widgets, ${Object.keys(seen.tools).length} widget tools: ${errors.length} errors, ${warnings.length} warnings`)
process.exit(errors.length ? 1 : 0)
