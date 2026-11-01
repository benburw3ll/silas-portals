// WidgetHub Telegram bot - outbound long-polling only; local alert endpoint on 127.0.0.1:8766
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import { execFile, spawn } from 'node:child_process'
import * as P from '../shared/paths.mjs'
import * as gw from './ai/gateway.mjs'
export const hooks = {}
const H = P.DATA + '\\hub', UW = P.DATA, RW = P.WIDGETS + '\\ring', WROOT = P.WIDGETS
const TOKEN = JSON.parse(fs.readFileSync(path.join(P.SECRETS, 'telegram.json'), 'utf8').replace(/^\uFEFF/, '')).token
const CFG = path.join(H, 'config.json'); export let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')) } catch {}
const saveCfg = () => fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2))
const LOG = path.join(H, 'bot.log')
export const log = (...a) => { const s = `${new Date().toISOString()} ${a.join(' ')}`.split(TOKEN).join('***'); try { fs.appendFileSync(LOG, s + '\n') } catch {} }
const RING = 'http://127.0.0.1:8765', PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', NODE = 'C:\\Program Files\\nodejs\\node.exe'
const STARTUP = 'C:\\Users\\Ben\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup'
const psArgs = f => ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', f]
export const WIDGETS = {
  usage: { lnk: 'UsageWidget.lnk', name: 'Usage', script: `${WROOT}\\usage\\widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\usage\\widget.ps1`), match: 'widgets\\usage\\widget.ps1' },
  gratitude: { lnk: 'GratitudeWidget.lnk', name: 'Gratitude', script: `${WROOT}\\gratitude\\gratitude-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\gratitude\\gratitude-widget.ps1`), match: 'gratitude-widget.ps1' },
  physique: { lnk: 'PhysiqueWidget.lnk', name: 'Physique', script: `${WROOT}\\physique\\physique-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\physique\\physique-widget.ps1`), match: 'physique-widget.ps1' },
  hue: { lnk: 'HueWidget.lnk', name: 'Hue', script: `${WROOT}\\hue\\hue-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\hue\\hue-widget.ps1`), match: 'hue-widget.ps1' },
  meal: { lnk: 'MealWidget.lnk', name: 'Meal', script: `${WROOT}\\meal\\meal-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\meal\\meal-widget.ps1`), match: 'meal-widget.ps1' },
  weight: { lnk: 'WeightWidget.lnk', name: 'Weight', script: `${WROOT}\\weight\\weight-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\weight\\weight-widget.ps1`), match: 'weight-widget.ps1' },
  ring: { lnk: 'RingWidget.lnk', name: 'Ring', script: `${RW}\\ring-widget.ps1`, exe: PS, args: psArgs(`${RW}\\ring-widget.ps1`), match: 'ring-widget.ps1' },
  whoop: { lnk: 'WhoopWidget.lnk', name: 'WHOOP', script: `${WROOT}\\whoop\\whoop-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\whoop\\whoop-widget.ps1`), match: 'whoop-widget.ps1' },
  ringserver: { lnk: 'RingServer.lnk', name: 'Ring server', script: `${RW}\\server.mjs`, exe: NODE, args: [`${RW}\\server.mjs`], match: 'widgets\\ring\\server.mjs', node: true },
}
const sh = (exe, args) => new Promise((res, rej) => execFile(exe, args, { windowsHide: true, maxBuffer: 1 << 24 }, (e, o) => e ? rej(e) : res(o)))
async function procs() {
  const o = await sh(PS, ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe' or Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"])
  let a = JSON.parse(o || '[]'); if (!Array.isArray(a)) a = [a]; return a.filter(p => p.CommandLine)
}
export async function widgetStates() {
  const ps = await procs(); const r = {}
  for (const [k, w] of Object.entries(WIDGETS)) r[k] = ps.filter(p => p.CommandLine.toLowerCase().includes(w.match.toLowerCase()) && !/hub\\(bot|hub)\.mjs/i.test(p.CommandLine)).map(p => p.ProcessId)
  return r
}
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
// ---------- handlers (return {text, buttons?, photo?}) ----------
export async function hStatus() {
  const st = await widgetStates()
  let ring = 'unreachable'; try { const r = await fetch(RING + '/api/health', { signal: AbortSignal.timeout(5000) }); ring = r.ok ? 'OK' : 'HTTP ' + r.status } catch {}
  const lines = Object.entries(WIDGETS).map(([k, w]) => `${st[k].length ? '🟢' : '🔴'} <b>${w.name}</b> (${k})${st[k].length ? ' pid ' + st[k].join(',') : ' not running'}`)
  return { text: `<b>Widget status</b>\n${lines.join('\n')}\nRing API: ${ring}`, buttons: Object.keys(WIDGETS).filter(k => !st[k].length).map(k => [{ text: `Restart ${WIDGETS[k].name}`, callback_data: 'restart:' + k }]) }
}
export const restarting = new Set()
export async function hRestart(arg) {
  const k = (arg || '').toLowerCase().replace(/[\s-]/g, ''); const w = WIDGETS[k]
  if (!w) return { text: 'Usage: /restart &lt;widget&gt;\nWidgets: ' + Object.keys(WIDGETS).join(', '), buttons: Object.keys(WIDGETS).map(x => [{ text: WIDGETS[x].name, callback_data: 'restart:' + x }]) }
  restarting.add(k)
  try {
    const pids = (await widgetStates())[k]
    for (const p of pids) { try { process.kill(p) } catch {} }
    await new Promise(r => setTimeout(r, 1500))
    const lnk = path.join(P.ROOT, 'archive', 'startup', w.lnk); const c = fs.existsSync(lnk) ? spawn('C:\\Windows\\explorer.exe', [lnk], { detached: true, stdio: 'ignore' }) : spawn(w.exe, w.args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(w.script) }); c.unref()
    await new Promise(r => setTimeout(r, 4000))
    const now = (await widgetStates())[k]
    hooks.afterRestart?.(k)
    return { text: `${now.length ? '✅' : '⚠️'} ${w.name}: killed ${pids.length ? pids.join(',') : 'none'}, now ${now.length ? 'running pid ' + now.join(',') : 'NOT running'}` }
  } finally { setTimeout(() => restarting.delete(k), 5000) }
}
function hueCfg() { return JSON.parse(fs.readFileSync(`${P.SECRETS}\\hue.json`, 'utf8').replace(/^\uFEFF/, '')) }
async function hue(p, method = 'GET', body) { const c = hueCfg(); const r = await fetch(`http://${c.bridge}/api/${c.username}${p}`, { method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(6000) }); return r.json() }
export async function hHue(arg) {
  arg = (arg || '').trim()
  if (!arg) { const sc = await hue('/scenes'); const names = [...new Set(Object.values(sc).map(s => s.name))].slice(0, 12)
    return { text: 'Usage: /hue on | off | &lt;scene name&gt;', buttons: [[{ text: 'On', callback_data: 'hue:on' }, { text: 'Off', callback_data: 'hue:off' }], ...names.map(n => [{ text: n, callback_data: ('hue:' + n).slice(0, 64) }])] } }
  if (/^(on|off)$/i.test(arg)) { const r = await hue('/groups/0/action', 'PUT', { on: /on/i.test(arg) }); const err = r.find?.(x => x.error); return { text: err ? 'Hue error: ' + esc(err.error.description) : `💡 Lights ${arg.toLowerCase()}` } }
  const sc = await hue('/scenes'); const e = Object.entries(sc).find(([, s]) => s.name.toLowerCase() === arg.toLowerCase()) || Object.entries(sc).find(([, s]) => s.name.toLowerCase().includes(arg.toLowerCase()))
  if (!e) return { text: `No scene matching "${esc(arg)}"` }
  const [id, s] = e; const r = await hue(`/groups/${s.group || 0}/action`, 'PUT', { scene: id }); const err = r.find?.(x => x.error)
  return { text: err ? 'Hue error: ' + esc(err.error.description) : `💡 Scene "${esc(s.name)}" activated` }
}
async function ringJson(p) { const r = await fetch(RING + p, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('Ring server HTTP ' + r.status); return r.json() }
export async function hRingSnap(force) {
  const cams = await ringJson('/api/cameras'); if (!cams.length) return { text: 'No Ring cameras' }
  const c = cams[0]; const r = await fetch(`${RING}/api/snapshot/${c.id}${force ? '?force=1' : ''}`, { signal: AbortSignal.timeout(30000) })
  if (!r.ok) return { text: 'Snapshot unavailable (HTTP ' + r.status + ')' }
  const t = r.headers.get('x-snapshot-time'); return { photo: Buffer.from(await r.arrayBuffer()), text: `📷 ${esc(c.name)} — ${t ? new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' }) : ''} · battery ${c.battery ?? '?'}%`, buttons: [[{ text: '🔄 Fresh snapshot', callback_data: 'ring:snapf' }, { text: '📋 Events', callback_data: 'ring:events' }]] }
}
export async function hRingEvents() {
  const cams = await ringJson('/api/cameras'); const out = []
  for (const c of cams) { const ev = await ringJson(`/api/history/${c.id}?limit=8`); out.push(`<b>${esc(c.name)}</b>`, ...ev.map(e => `• ${e.local || e.time} — ${e.kind}${e.cv ? ' (' + e.cv + ')' : ''}`)) }
  return { text: out.join('\n') || 'No events', buttons: [[{ text: '📷 Snapshot', callback_data: 'ring:snap' }]] }
}
export async function hUsage() {
  const out = ['<b>Usage</b>']
  try { const gf = [`${UW}\\grok.json`, `${process.env.USERPROFILE}\\.usage-widgets\\grok.json`].filter(f => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]; const g = JSON.parse(fs.readFileSync(gf, 'utf8').replace(/^\uFEFF/, '')); out.push(`Grok: ${(100 - Number(g.used_percent)).toFixed(1)}% left · resets ${new Date(g.resets_at).toLocaleString('en-US', { timeZone: 'America/Chicago' })}`) } catch { out.push('Grok: no data') }
  try {
    const cfgx = JSON.parse(fs.readFileSync(`${UW}\\xai-config.json`, 'utf8').replace(/^\uFEFF/, '')); let spent = 0, n = 0, today = 0; const d0 = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); const bySrc = {}
    for (const l of fs.readFileSync(`${UW}\\xai-usage.jsonl`, 'utf8').split(/\r?\n/)) { if (!l.trim()) continue; try { const o = JSON.parse(l.replace(/^\uFEFF/, '')); const p = cfgx.prices_per_million_usd[o.model] || cfgx.prices_per_million_usd[cfgx.model]
      const cached = o.cached_tokens || 0; const c = ((o.prompt_tokens - cached) * p.input + cached * p.cached_input + (o.completion_tokens + (o.reasoning_tokens || 0)) * p.output) / 1e6
      spent += c; n++; bySrc[o.source] = (bySrc[o.source] || 0) + c; if (new Date(o.time).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }) === d0) today += c } catch {} }
    out.push(`xAI API: $${spent.toFixed(4)} over ${n} calls (today $${today.toFixed(4)}) · est. left $${(cfgx.starting_credit_usd - spent).toFixed(2)} of $${cfgx.starting_credit_usd}`, 'By widget: ' + Object.entries(bySrc).map(([k, v]) => `${k} $${v.toFixed(4)}`).join(', '))
  } catch (e) { out.push('xAI: no data') }
  return { text: out.join('\n') }
}
export async function hMeal() {
  const t = JSON.parse(fs.readFileSync(`${UW}\\meal-tracker.json`, 'utf8').replace(/^\uFEFF/, ''))
  let plan = null; try { plan = JSON.parse(fs.readFileSync(`${UW}\\meal-plan.json`, 'utf8').replace(/^\uFEFF/, '')) } catch {}
  const day = new Date().toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Chicago' })
  const done = Object.keys(t.checks || {}).filter(k => k.startsWith(day + '|') && t.checks[k]).map(k => k.split('|'))
  const by = {}; for (const [, m, i] of done) (by[m] ||= []).push(i)
  const out = [`<b>Meals — ${day}</b> (tracker week ${t.week})`]
  if (!done.length) out.push('Nothing checked off yet today.')
  for (const m of Object.keys(by).sort()) out.push(`<b>${esc(m)}</b>`, ...by[m].map(i => '✅ ' + esc(i)))
  return { text: out.join('\n') }
}
export async function mealCmd(cmd, text = '') {
  const dir = `${UW}\\meal-cmds`; fs.mkdirSync(dir, { recursive: true })
  const id = 'tg' + Date.now(); fs.writeFileSync(`${dir}\\${id}.cmd.json`, JSON.stringify({ cmd, text }))
  const rf = `${dir}\\${id}.result.json`, end = Date.now() + 90000
  while (Date.now() < end) { await new Promise(r => setTimeout(r, 700)); if (fs.existsSync(rf)) { try { const o = JSON.parse(fs.readFileSync(rf, 'utf8').replace(/^\uFEFF/, '')); fs.unlinkSync(rf); return { text: o.ok ? '\u2705 ' + esc(o.summary || 'Done') : '\u26a0\ufe0f ' + esc(o.err || 'Failed') } } catch {} } }
  try { fs.unlinkSync(`${dir}\\${id}.cmd.json`) } catch {}
  return { text: 'Meal widget did not answer. Is it running? Try /restart meal' }
}
const HELP = `<b>WidgetHub bot</b>
/status — which widgets are running
/restart &lt;widget&gt; — ${Object.keys(WIDGETS).join(', ')}
/hue on|off|&lt;scene&gt; — Hue lights
/ring snap — latest doorbell snapshot
/ring events — recent Ring events
/usage — AI usage summary
/meal — today's checked meals
/plan &lt;change&gt; — edit meal plan with AI (e.g. /plan put all the rice together)
/endday — end the current meal day and log it
/check &lt;item&gt; — check off an item for the current day
/ask &lt;question&gt; — AI answer from your widget data (or just type)
/reset — clear AI conversation memory
/show [widget|all], /hide [widget|all] — show or hide widgets
/help — this list
Alerts: Ring motion/ding, widget crashes, Ring server down, and POST http://127.0.0.1:8766/alert`
export async function dispatch(text, chat = cfg.chatId) {
  if (!text.trim().startsWith('/')) return hAsk(text, chat)
  const [cmd0, ...rest] = text.trim().split(/\s+/); const cmd = cmd0.toLowerCase().replace(/@.*$/, ''); const arg = rest.join(' ')
  switch (cmd) {
    case '/start': case '/help': return { text: HELP, buttons: [[{ text: 'Status', callback_data: 'cmd:/status' }, { text: 'Ring snap', callback_data: 'ring:snap' }], [{ text: 'Usage', callback_data: 'cmd:/usage' }, { text: 'Meals', callback_data: 'cmd:/meal' }, { text: 'Hue', callback_data: 'cmd:/hue' }]] }
    case '/status': return hStatus()
    case '/restart': return hRestart(arg)
    case '/hue': return hHue(arg)
    case '/ring': return /^ev/i.test(arg) ? hRingEvents() : /^snap/i.test(arg) ? hRingSnap(/force|new/i.test(arg)) : { text: 'Usage: /ring snap | /ring events', buttons: [[{ text: '📷 Snap', callback_data: 'ring:snap' }, { text: '📋 Events', callback_data: 'ring:events' }]] }
    case '/ask': return hAsk(arg, chat)
    case '/reset': return hReset(chat)
    case '/show': case '/hide': return hooks.vis ? hooks.vis(cmd.slice(1), arg) : { text: 'Show/hide needs the WidgetHub main program.' }
    case '/usage': return hUsage()
    case '/meal': case '/meals': return hMeal()
    case '/plan': case '/mealedit': return arg ? mealCmd('edit', arg) : { text: 'Usage: /plan &lt;change&gt;' }
    case '/endday': return mealCmd('endday')
    case '/check': return arg ? mealCmd('check', arg) : { text: 'Usage: /check &lt;item&gt;' }
    default: return { text: 'Unknown command. /help' }
  }
}
// ---------- AI tools ----------
const norm = s => String(s || '').toLowerCase().replace(/\b(the|lights?|lamps?)\b/g, '').replace(/\s+/g, ' ').trim()
async function hueSet({ target, power, brightness, scene }) {
  const [groups, lights] = await Promise.all([hue('/groups'), hue('/lights')]); const n = norm(target)
  const pick = (obj, pred) => Object.entries(obj).find(([, x]) => pred(norm(x.name)))
  let kind = 'group', hit = /^(all|everything|house|home)?$/.test(n) ? ['0', { name: 'All lights' }] : null
  hit ||= pick(groups, x => x === n) || pick(groups, x => x.includes(n) || (n && n.includes(x)))
  if (!hit) { hit = pick(lights, x => x === n) || pick(lights, x => x.includes(n)); kind = 'light' }
  if (!hit) return { ok: false, error: `No room or light named "${target}". Rooms: ${Object.values(groups).filter(g => g.type === 'Room').map(g => g.name).join(', ')}` }
  const [id, obj] = hit; const body = {}
  if (power) body.on = String(power).toLowerCase() === 'on'
  if (brightness != null) { body.bri = Math.max(1, Math.min(254, Math.round(Number(brightness) * 2.54))); if (body.on !== false) body.on = true }
  if (scene) { if (kind !== 'group') return { ok: false, error: 'Scenes apply to rooms, not single lights' }
    const sc = await hue('/scenes'); const s = Object.entries(sc).find(([, x]) => norm(x.name) === norm(scene) && (id === '0' || x.group === id)) || Object.entries(sc).find(([, x]) => norm(x.name).includes(norm(scene)))
    if (!s) return { ok: false, error: `No scene "${scene}"` }; body.scene = s[0] }
  if (!Object.keys(body).length) return { ok: false, error: 'Nothing to change' }
  const r = await hue(kind === 'group' ? `/groups/${id}/action` : `/lights/${id}/state`, 'PUT', body); const err = Array.isArray(r) && r.find(x => x.error)
  if (err) return { ok: false, error: err.error.description }
  await new Promise(r => setTimeout(r, 1500))
  const v = await hue(kind === 'group' ? `/groups/${id}` : `/lights/${id}`)
  const isOn = kind === 'group' ? (id === '0' ? !!v.state?.any_on : !!v.state?.any_on) : !!v.state?.on
  const verified = body.on === undefined ? true : isOn === body.on
  return { ok: verified, target: obj.name, type: kind, requested: { ...body, scene: scene || undefined }, verified_state: kind === 'group' ? { any_on: v.state?.any_on, all_on: v.state?.all_on, bri: v.action?.bri } : { on: v.state?.on, bri: v.state?.bri }, ...(verified ? {} : { error: 'Bridge accepted the command but state did not change' }) }
}
export const AI_TOOLS = [
  { def: { name: 'hue_set', description: 'Control Philips Hue: turn a room/zone or single light on/off, set brightness percent, or apply a scene. Result includes the verified state re-read from the bridge.', parameters: { type: 'object', properties: { target: { type: 'string', description: 'Room, zone or light name (e.g. "Living room", "Office", "all")' }, power: { type: 'string', enum: ['on', 'off'] }, brightness: { type: 'number', description: 'Brightness 1-100 percent' }, scene: { type: 'string', description: 'Scene name' } }, required: ['target'] } }, run: a => hueSet(a) },
  { def: { name: 'restart_widget', description: 'Restart a desktop widget process. Names: ' + Object.keys(WIDGETS).join(', '), parameters: { type: 'object', properties: { name: { type: 'string', enum: Object.keys(WIDGETS) } }, required: ['name'] } }, run: async a => { const t = (await hRestart(a.name)).text; return { ok: t.startsWith('✅'), result: t } } },
  { def: { name: 'ring_snapshot', description: 'Take a fresh Ring doorbell snapshot and send the photo to the user in Telegram.', parameters: { type: 'object', properties: {} } }, run: async (a, chat) => { const s = await hRingSnap(true); if (!s.photo) return { ok: false, error: s.text }; await send(s, chat); return { ok: true, result: 'Photo sent to chat: ' + s.text } } },
  { def: { name: 'get_status', description: 'Get live running/not-running status of every widget process and the Ring server.', parameters: { type: 'object', properties: {} } }, run: async () => ({ ok: true, result: (await hStatus()).text.replace(/<[^>]+>/g, '') }) },
]// ---------- AI Q&A ----------
const DOCS = P.DOCS, ASK_CAP = 50, MEM_TURNS = 6
const rd = f => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '') } catch { return null } }
const scrub = s => s == null ? null : String(s).replace(/("?(username|key|token|secret|password|api_key)"?\s*[:=]\s*)"[^"]*"/gi, '$1"***"').replace(/https?:\/\/\S+/g, '[url]')
const cut = (s, n) => s == null ? null : (s.length > n ? s.slice(0, n) + '…[trimmed]' : s)
const jsonTrim = (s, n) => { if (!s) return null; try { const o = JSON.parse(s); const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !/photo|image|thumb|left|top|base64/i.test(k)).map(([k, x]) => [k, strip(x)])) : v; return cut(scrub(JSON.stringify(strip(o))), n) } catch { return cut(scrub(s), n) } }
const tail = (s, lines, n) => s == null ? null : cut(scrub(s.trim().split(/\r?\n/).slice(-lines).join('\n')), n)
export async function buildContext() {
  const ctx = { now: new Date().toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'full', timeStyle: 'short' }) }
  try { const st = await widgetStates(); ctx.widgets = Object.fromEntries(Object.entries(WIDGETS).map(([k, w]) => [w.name, st[k].length ? 'running' : 'NOT running'])) } catch {}
  try { ctx.usage = (await hUsage()).text.replace(/<[^>]+>/g, '') } catch {}
  ctx.mealPlan = jsonTrim(rd(`${UW}\\meal-plan.json`), 3000); ctx.mealTracker = jsonTrim(rd(`${UW}\\meal-tracker.json`), 1200)
  ctx.weightLog = tail(rd(`${DOCS}\\Weight\\weight-log.csv`), 40, 1500) || 'no weight log yet'
  ctx.physiqueCheckins = jsonTrim(rd(`${DOCS}\\Physique\\checkins.json`), 1500); ctx.physiqueSettings = jsonTrim(rd(`${DOCS}\\Physique\\settings.json`), 600)
  ctx.gratitude = tail(rd(`${DOCS}\\Gratitude\\gratitude-all.csv`), 30, 1500); ctx.reflection = jsonTrim(rd(`${UW}\\reflection-cache.json`), 1500)
  ctx.hueLastAI = jsonTrim(rd(`${UW}\\hue-ai-last.json`), 800)
  ctx.whoop = jsonTrim(rd(`${P.DATA}\\whoop\\latest.json`), 1500)
  try { const [lights, groups] = await Promise.all([hue('/lights'), hue('/groups')]); ctx.hue = { lights: Object.values(lights).map(l => `${l.name}: ${l.state.on ? 'on ' + Math.round(l.state.bri / 2.54) + '%' : 'off'}`), rooms: Object.values(groups).map(g => `${g.name}: ${g.state?.any_on ? 'some on' : 'off'}`) } } catch { ctx.hue = 'bridge unreachable' }
  try { const cams = await ringJson('/api/cameras'); ctx.ring = []; for (const cm of cams) ctx.ring.push({ camera: cm.name, battery: cm.battery, events: (await ringJson(`/api/history/${cm.id}?limit=10`)).map(e => `${e.local} ${e.kind}${e.cv ? ' ' + e.cv : ''}`) }) } catch { ctx.ring = 'ring server unreachable' }
  for (const k of Object.keys(ctx)) if (ctx[k] == null) delete ctx[k]
  return cut(JSON.stringify(ctx), 14000)
}
const SYS = "You are Benny's concise personal assistant. You analyze the data from Benny's desktop widgets (usage, meals, weight, physique check-ins, gratitude/reflection, WHOOP recovery/strain/sleep, Hue lights, Ring doorbell, widget process status), given as a JSON snapshot. Answer plainly and briefly for a Telegram chat: a few short sentences or a short bullet list, no markdown headers, no tables. Base answers on the data; say so if the data doesn't cover it. Times are US Central. You can take real actions only through the provided tools (hue_set, restart_widget, ring_snapshot, get_status, widget_visibility, widget_power). Never claim an action happened unless a tool returned ok:true; report the verified result. If a tool fails, say so honestly with the error. If no tool fits a request, say you can't do that."
const memory = new Map()
export async function hAsk(q, chat = cfg.chatId) {
  q = (q || '').trim(); if (!q) return { text: 'Usage: /ask &lt;question&gt; — or just type a question.' }
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
  if (cfg.asks?.date !== day) cfg.asks = { date: day, n: 0 }
  if (cfg.asks.n >= ASK_CAP) return { text: `Daily limit of ${ASK_CAP} questions reached. Resets at midnight.` }
  const xcfg = gw.cfgAI(); const model = xcfg.models?.chat || xcfg.default_model
  const hist = memory.get(chat) || []
  const messages = [{ role: 'system', content: SYS }, ...hist, { role: 'user', content: `Widget data snapshot:\n${await buildContext()}\n\nQuestion: ${q}` }]
  const tools = AI_TOOLS.map(t => ({ type: 'function', function: t.def }))
  const tot = { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } }
  let a = '(no answer)'
  for (let round = 0; round < 5; round++) {
    let jr; try { jr = await gw.chat('telegram', { temperature: 0.2, max_tokens: 600, messages, tools, tool_choice: 'auto' }, { task: 'chat' }) } catch (e) { if (e instanceof gw.BudgetError) return { text: '⛔ ' + esc(e.message) }; throw e }
    const u0 = jr.usage || {}; tot.prompt_tokens += u0.prompt_tokens | 0; tot.completion_tokens += u0.completion_tokens | 0; tot.prompt_tokens_details.cached_tokens += u0.prompt_tokens_details?.cached_tokens | 0; tot.completion_tokens_details.reasoning_tokens += u0.completion_tokens_details?.reasoning_tokens | 0
    const msg = jr.choices?.[0]?.message || {}
    if (!msg.tool_calls?.length) { a = msg.content?.trim() || '(no answer)'; break }
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls })
    for (const tc of msg.tool_calls) { let res; const t = AI_TOOLS.find(x => x.def.name === tc.function.name)
      try { res = t ? await t.run(JSON.parse(tc.function.arguments || '{}'), chat) : { ok: false, error: 'unknown tool' } } catch (e) { res = { ok: false, error: e.message } }
      log('tool', tc.function.name, tc.function.arguments, '->', JSON.stringify(res).slice(0, 300))
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res) }) }
  }
  const j = { usage: tot }
  cfg.asks.n++; saveCfg()
  hist.push({ role: 'user', content: q }, { role: 'assistant', content: a }); while (hist.length > MEM_TURNS * 2) hist.shift(); memory.set(chat, hist)
  const u = j.usage || {}; const line = { time: new Date().toISOString(), source: 'telegram', model, prompt_tokens: u.prompt_tokens | 0, cached_tokens: u.prompt_tokens_details?.cached_tokens | 0, completion_tokens: u.completion_tokens | 0, reasoning_tokens: u.completion_tokens_details?.reasoning_tokens | 0 }
  const p = xcfg.prices_per_million_usd[model]; const cost = p ? ((line.prompt_tokens - line.cached_tokens) * p.input + line.cached_tokens * p.cached_input + (line.completion_tokens + line.reasoning_tokens) * p.output) / 1e6 : 0
  log('ask', `tokens ${line.prompt_tokens}/${line.completion_tokens} cost $${cost.toFixed(5)}`)
  return { text: esc(a), cost, usage: line }
}
export function hReset(chat = cfg.chatId) { memory.delete(chat); return { text: '🧹 Conversation memory cleared.' } }
// ---------- Telegram ----------
const API = `https://api.telegram.org/bot${TOKEN}`
export async function tg(method, body, form) {
  const r = await fetch(`${API}/${method}`, form ? { method: 'POST', body: form } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  const j = await r.json(); if (!j.ok) throw new Error(`${method}: ${j.description}`); return j.result
}
export async function send(res, chat = cfg.chatId) {
  const kb = res.buttons?.length ? { inline_keyboard: res.buttons } : undefined
  if (res.photo) { const f = new FormData(); f.append('chat_id', String(chat)); f.append('caption', res.text || ''); f.append('parse_mode', 'HTML'); if (kb) f.append('reply_markup', JSON.stringify(kb)); f.append('photo', new Blob([res.photo], { type: 'image/jpeg' }), 'snap.jpg'); return tg('sendPhoto', null, f) }
  return tg('sendMessage', { chat_id: chat, text: res.text, parse_mode: 'HTML', reply_markup: kb, disable_web_page_preview: true })
}
export const alert = t => cfg.chatId ? send({ text: '🔔 ' + t }).catch(e => log('alert send err', e.message)) : log('alert dropped (no chat)', t)
async function run(text, chat) { try { if (!text.startsWith('/')) tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {}); await send(await dispatch(text, chat), chat) } catch (e) { log('cmd err', text, e.message); await send({ text: '⚠️ ' + esc(e.message) }, chat).catch(() => {}) } }
async function poll() {
  let off = cfg.offset || 0
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset: off, timeout: 50, allowed_updates: ['message', 'callback_query'] })
      for (const u of ups) {
        off = u.update_id + 1; cfg.offset = off
        const m = u.message, q = u.callback_query; const chat = m?.chat?.id ?? q?.message?.chat?.id
        if (!cfg.chatId && m?.chat?.type === 'private' && /^\/start/.test(m.text || '')) { cfg.chatId = chat; cfg.chatUser = m.from?.username || m.from?.first_name; saveCfg(); log('chat captured', chat); await send({ text: 'WidgetHub bot is online ✅ This chat is now the only one allowed to control it.' }) }
        if (chat !== cfg.chatId) { log('ignored chat', chat); continue }
        if (m?.text) await run(m.text, chat)
        if (q) { await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {}); const [k, v] = q.data.split(/:(.*)/s)
          if (k === 'hoff' || k === 'hsnz') { await hueCallback(k, v, q).catch(e => log('huecb', e.message)); continue }
          await run(k === 'cmd' ? v : k === 'restart' ? '/restart ' + v : k === 'hue' ? '/hue ' + v : v === 'snapf' ? '/ring snap force' : '/ring ' + v, chat) }
      }
      saveCfg()
    } catch (e) { log('poll err', e.message); await new Promise(r => setTimeout(r, 5000)) }
  }
}
// ---------- watchers ----------
let lastStates = null, ringDown = false, seen = null
async function watchProcs() { try { const s = await widgetStates()
  if (lastStates) for (const k of Object.keys(WIDGETS)) if (lastStates[k].length && !s[k].length && !restarting.has(k) && !hooks.isStopped?.(k)) alert(`${WIDGETS[k].name} widget stopped running.`) ; lastStates = s } catch (e) { log('watchProcs', e.message) } }
async function watchRing() {
  try { const r = await fetch(RING + '/api/health', { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error('HTTP ' + r.status)
    if (ringDown) { ringDown = false; alert('Ring server is reachable again.') } } catch (e) { if (!ringDown) { ringDown = true; alert('Ring server (127.0.0.1:8765) unreachable: ' + esc(e.message)) } return }
  try { const cams = await ringJson('/api/cameras'); const first = !seen; seen ||= new Set(cfg.seenRing || [])
    for (const c of cams) for (const e of await ringJson(`/api/history/${c.id}?limit=10`)) {
      if (seen.has(e.id)) continue; seen.add(e.id)
      if (!first || cfg.seenRing) if (['ding', 'motion', 'on_demand_link'].includes(e.kind) && e.kind !== 'on_demand_link') {
        const what = e.kind === 'ding' ? '🛎️ Doorbell ring' : e.cv === 'human' || e.cv === 'person' ? '🚶 Person detected' : '👀 Motion'
        if (cfg.chatId) { try { const s = await hRingSnap(true); s.text = `${what} — ${esc(c.name)} at ${e.local || e.time}`; await send(s) } catch { alert(`${what} — ${esc(c.name)} at ${e.local || e.time}`) } }
      } }
    cfg.seenRing = [...seen].slice(-200); saveCfg() } catch (e) { log('watchRing', e.message) }
}
// ---------- Hue on-duration watcher ----------
export const HUE_STATE = path.join(H, 'hue-onsince.json'); const HUE_LIMIT_MS = 3 * 3600e3, SNOOZE_MS = 3600e3
const dur = ms => { const m = Math.floor(ms / 60000); return `${Math.floor(m / 60)}h ${m % 60}m` }
export async function hueTick(o = {}) {
  const file = o.file || HUE_STATE, now = o.now || Date.now(), sendFn = o.send || send
  const [groups, lights] = o.data || await Promise.all([hue('/groups'), hue('/lights')])
  let st = {}; try { st = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}; st.groups ||= {}; st.lights ||= {}
  for (const [id, l] of Object.entries(lights)) { const on = l.state.on && l.state.reachable !== false
    if (on) st.lights[id] ||= { name: l.name, since: new Date(now).toISOString() }; else delete st.lights[id] }
  const sent = []
  for (const [id, g] of Object.entries(groups)) { if (g.type !== 'Room' && g.type !== 'Zone') continue
    if (!g.state?.any_on) { delete st.groups[id]; continue }
    const e = st.groups[id] ||= { name: g.name, since: new Date(now).toISOString() }; e.name = g.name
    const age = now - Date.parse(e.since)
    if (g.type === 'Room' && age > HUE_LIMIT_MS && !e.alerted && !(e.snoozeUntil > now)) {
      e.alerted = true
      try { const m = await sendFn({ text: `💡 <b>${esc(g.name)}</b> has been on for ${dur(age)}. Turn it off?`, buttons: [[{ text: 'Turn off', callback_data: 'hoff:' + id }, { text: 'Keep on (snooze 1h)', callback_data: 'hsnz:' + id }]] }); e.msgId = m?.message_id; sent.push(g.name) } catch (err) { e.alerted = false; log('hue alert err', err.message) }
    } }
  st.updated = new Date(now).toISOString(); fs.writeFileSync(file, JSON.stringify(st, null, 2)); return { st, sent }
}
export async function hueCallback(kind, id, q, o = {}) {
  const file = o.file || HUE_STATE, put = o.put || ((p, b) => hue(p, 'PUT', b)), edit = o.edit || (b => tg('editMessageText', b))
  let st = {}; try { st = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}; st.groups ||= {}; const e = st.groups[id]; const name = esc(e?.name || 'Room ' + id)
  let text
  if (kind === 'hoff') { const r = await put(`/groups/${id}/action`, { on: false }); const err = Array.isArray(r) && r.find(x => x.error)
    if (err) text = `⚠️ Couldn't turn off ${name}: ${esc(err.error.description)}`; else { delete st.groups[id]; text = `✅ ${name} turned off.` } }
  else { if (e) { e.alerted = false; e.snoozeUntil = Date.now() + SNOOZE_MS }; text = `⏰ Keeping ${name} on. I'll ask again in 1h if it's still on.` }
  fs.writeFileSync(file, JSON.stringify(st, null, 2))
  if (q?.message) await edit({ chat_id: q.message.chat.id, message_id: q.message.message_id, text, parse_mode: 'HTML' }).catch(x => log('edit err', x.message))
  return text
}// ---------- local alert endpoint ----------
function alertServer(api) {
  http.createServer((req, res) => {
    if (!(req.method === 'POST' && req.url.startsWith('/alert'))) { if (api) return api(req, res); res.writeHead(404); return res.end() }
    let b = ''; req.on('data', d => { b += d; if (b.length > 8000) req.destroy() })
    req.on('end', async () => { let t = b; try { const j = JSON.parse(b); t = j.text || j.message || b } catch {}
      if (!cfg.chatId) { res.writeHead(503); return res.end('no chat') }
      try { await send({ text: '🔔 ' + esc(t) }); res.writeHead(200); res.end('ok') } catch (e) { res.writeHead(502); res.end('send failed') } })
  }).listen(8766, '127.0.0.1', () => log('alert endpoint 127.0.0.1:8766'))
}
if (process.argv[2] === 'test') { const r = await dispatch(process.argv.slice(3).join(' ')); console.log(r.text, r.photo ? `[photo ${r.photo.length} bytes]` : '', r.buttons ? `[${r.buttons.length} button rows]` : '') }
else if (process.argv[1]?.endsWith('bot.mjs')) startBot()
export function startBot(api) {
  log('starting'); alertServer(api); poll()
  watchProcs(); setInterval(watchProcs, 60000); setTimeout(watchRing, 5000); setInterval(watchRing, 60000); const ht = () => hueTick().catch(e => log('hueTick', e.message)); setTimeout(ht, 8000); setInterval(ht, 120000)
}