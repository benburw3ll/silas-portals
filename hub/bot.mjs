// WidgetButler Telegram bot - outbound long-polling only; local alert endpoint on 127.0.0.1:8766
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import { execFile, spawn } from 'node:child_process'
import * as P from '../shared/paths.mjs'
import * as gw from './ai/gateway.mjs'
import * as R from './rules.mjs'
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
  usage: { name: 'Usage', script: `${WROOT}\\usage\\widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\usage\\widget.ps1`), match: 'widgets\\usage\\widget.ps1' },
  gratitude: { name: 'Gratitude', script: `${WROOT}\\gratitude\\gratitude-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\gratitude\\gratitude-widget.ps1`), match: 'gratitude-widget.ps1' },
  physique: { name: 'Physique', script: `${WROOT}\\physique\\physique-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\physique\\physique-widget.ps1`), match: 'physique-widget.ps1' },
  hue: { name: 'Hue', script: `${WROOT}\\hue\\hue-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\hue\\hue-widget.ps1`), match: 'hue-widget.ps1' },
  meal: { name: 'Meal', script: `${WROOT}\\meal\\meal-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\meal\\meal-widget.ps1`), match: 'meal-widget.ps1' },
  weight: { name: 'Weight', script: `${WROOT}\\weight\\weight-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\weight\\weight-widget.ps1`), match: 'weight-widget.ps1' },
  ring: { name: 'Ring', script: `${RW}\\ring-widget.ps1`, exe: PS, args: psArgs(`${RW}\\ring-widget.ps1`), match: 'ring-widget.ps1' },
  whoop: { name: 'WHOOP', script: `${WROOT}\\whoop\\whoop-widget.ps1`, exe: PS, args: psArgs(`${WROOT}\\whoop\\whoop-widget.ps1`), match: 'whoop-widget.ps1' },
  ringserver: { name: 'Ring server', script: `${RW}\\server.mjs`, exe: NODE, args: [`${RW}\\server.mjs`], match: 'widgets\\ring\\server.mjs', node: true },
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
// Widgets start through run-hidden.vbs (wscript, window style 0), the way start-hub.vbs starts the hub: PowerShell gets a console
// (with none, some widgets exit at once), and a console that starts hidden is never opened in Windows Terminal, so it stays out of Alt+Tab.
export function spawnWidget(k) { const w = WIDGETS[k]
  spawn('C:\\Windows\\System32\\wscript.exe', [P.HUB + '\\run-hidden.vbs', w.exe, ...w.args], { detached: true, stdio: 'ignore', cwd: path.dirname(w.script) }).unref() }
export const restarting = new Set()
export async function hRestart(arg) {
  const k = (arg || '').toLowerCase().replace(/[\s-]/g, ''); const w = WIDGETS[k]
  if (!w) return { text: 'Usage: /restart &lt;widget&gt;\nWidgets: ' + Object.keys(WIDGETS).join(', '), buttons: Object.keys(WIDGETS).map(x => [{ text: WIDGETS[x].name, callback_data: 'restart:' + x }]) }
  restarting.add(k)
  try {
    const pids = (await widgetStates())[k]
    for (const p of pids) { try { process.kill(p) } catch {} }
    await new Promise(r => setTimeout(r, 1500))
    spawnWidget(k)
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
  try { const s = gw.spend(), k = s.caps, usd = v => '$' + v.toFixed(v < 1 ? 4 : 2)
    out.push(`Claude API (${esc(s.model)}): today ${usd(s.today)} of $${k.daily_usd} · month ${usd(s.month)} of $${k.monthly_usd} · total ${usd(s.total)} of $${k.total_usd}`)
    if (Object.keys(s.byCaller).length) out.push('Today by widget: ' + Object.entries(s.byCaller).map(([n, v]) => `${n} ${usd(v)}`).join(', '))
  } catch (e) { out.push('AI spend: no data') }
  return { text: out.join('\n') }
}
// The meal day in progress is tracker.cur (it only moves on "end day"), not the calendar weekday. Mirrors PinsFor/ItemsFor in meal-widget.ps1.
const MEAL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export function mealDay() {
  const t = JSON.parse(fs.readFileSync(`${UW}\\meal-tracker.json`, 'utf8').replace(/^﻿/, '')), plan = JSON.parse(fs.readFileSync(`${UW}\\meal-plan.json`, 'utf8').replace(/^﻿/, ''))
  const day = t.cur || new Date().toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Chicago' }), date = new Date(Date.parse(t.week) + MEAL_DAYS.indexOf(day) * 864e5)
  const pins = (plan.pins || []).filter(p => p.days ? p.days.includes(day) : p.everyDays ? (n => n >= 0 && n % p.everyDays === 0)(Math.round((date - Date.parse(p.start)) / 864e5)) : false).map(p => p.name)
  const groups = [...(plan.groups || []).map(g => [g.name, g.items || []]), ['Pins', pins]].filter(([, items]) => items.length)
  return { day, date: date.toISOString().slice(0, 10), groups: groups.map(([g, items]) => ({ group: g, items: items.map(i => ({ item: i, done: !!t.checks?.[`${day}|${g}|${i}`] })) })) }
}
export async function hMeal() {
  const m = mealDay(), all = m.groups.flatMap(g => g.items), done = all.filter(i => i.done).length
  const out = [`<b>Meals — ${m.day}</b> (${m.date}) · ${done}/${all.length} checked`]
  for (const g of m.groups) out.push(`<b>${esc(g.group)}</b>`, ...g.items.map(i => `${i.done ? '✅' : '⬜'} ${esc(i.item)}`))
  return { text: out.join('\n') }
}
export async function mealCmd(cmd, text = '') {
  const dir = `${UW}\\meal-cmds`; fs.mkdirSync(dir, { recursive: true })
  const id = 'tg' + Date.now(); fs.writeFileSync(`${dir}\\${id}.cmd.json`, JSON.stringify({ cmd, text }))
  const rf = `${dir}\\${id}.result.json`, end = Date.now() + 90000
  while (Date.now() < end) { await new Promise(r => setTimeout(r, 700)); if (fs.existsSync(rf)) { try { const o = JSON.parse(fs.readFileSync(rf, 'utf8').replace(/^﻿/, '')); fs.unlinkSync(rf); return { ok: !!o.ok, text: o.ok ? '✅ ' + esc(o.summary || 'Done') : '⚠️ ' + esc(o.err || 'Failed') } } catch {} } }
  try { fs.unlinkSync(`${dir}\\${id}.cmd.json`) } catch {}
  return { ok: false, text: 'Meal widget did not answer. Is it running? Try /restart meal' }
}
const HELP = `<b>WidgetButler bot</b>
Just type what you want; I'll work out which widget it's for. For example:
• turn off the lights · make the living room cozy
• how much has my weight changed this month · log 181.4
• what's left to eat today · I had the chicken
• how did I sleep · grateful for a slow morning · did anyone come to the door
Commands:
/status — which widgets are running
/restart &lt;widget&gt; — ${Object.keys(WIDGETS).join(', ')}
/hue on|off|&lt;scene&gt; — Hue lights
/ring snap — latest doorbell snapshot · /ring events — recent Ring events
/usage — AI usage summary
/meal — today's meal checklist · /check &lt;item&gt; · /endday · /plan &lt;change&gt;
/ask &lt;question&gt; — same as just typing
/rules — the rules I follow. Say "from now on …" to teach me a new one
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
    case '/rules': return hRules()
    case '/show': case '/hide': return hooks.vis ? hooks.vis(cmd.slice(1), arg) : { text: 'Show/hide needs the WidgetButler main program.' }
    case '/usage': return hUsage()
    case '/meal': case '/meals': return hMeal()
    case '/plan': case '/mealedit': return arg ? mealCmd('edit', arg) : { text: 'Usage: /plan &lt;change&gt;' }
    case '/endday': return mealCmd('endday')
    case '/check': return arg ? mealCmd('check', arg) : { text: 'Usage: /check &lt;item&gt;' }
    default: return { text: 'Unknown command. /help' }
  }
}
// ---------- AI assistant: each widget gets its own tools, and Claude routes a plain-language message to the right one ----------
const DOCS = P.DOCS, CT = 'America/Chicago'
const rd = f => { try { return fs.readFileSync(f, 'utf8').replace(/^﻿/, '') } catch { return null } }
const scrub = s => s == null ? null : String(s).replace(/("?(username|key|token|secret|password|api_key)"?\s*[:=]\s*)"[^"]*"/gi, '$1"***"').replace(/https?:\/\/\S+/g, '[url]')
const cut = (s, n) => s == null ? null : (s.length > n ? s.slice(0, n) + '…[trimmed]' : s)
const strip = s => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
// Local time with offset, like PowerShell (Get-Date).ToString('o'); widgets store their timestamps this way.
export const isoLocal = (d = new Date()) => { const o = -d.getTimezoneOffset(), p = n => String(Math.floor(Math.abs(n))).padStart(2, '0'); return new Date(d.getTime() + o * 60000).toISOString().replace('Z', '') + (o < 0 ? '-' : '+') + p(o / 60) + ':' + p(o % 60) }
const dayCT = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: CT }), dayLocal = () => isoLocal().slice(0, 10)
const addDays = (k, n) => new Date(Date.parse(k) + n * 864e5).toISOString().slice(0, 10)
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '')
const oneDrive = sub => { const o = process.env.OneDrive; return o && fs.existsSync(o) && !DOCS.toLowerCase().startsWith(o.toLowerCase()) ? [path.join(o, sub)] : [] }
// Same files and mirrors the Weight and Gratitude widgets write (see their storage sections); tests point these elsewhere.
export const PATHS = { weight: `${DOCS}\\Weight\\weight-log.csv`, weightMirrors: [`${UW}\\weight-backup`, ...oneDrive('Weight')], gratitude: `${DOCS}\\Gratitude`, gratitudeMirrors: [`${UW}\\gratitude-backup`, ...oneDrive('Gratitude')], reflection: `${UW}\\reflection-cache.json` }
function atomicWrite(f, data, bak) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', data); if (bak && fs.existsSync(f)) fs.copyFileSync(f, f + '.bak'); fs.renameSync(f + '.tmp', f) }
function csvRows(s) { const out = []; let row = [], f = '', q = false
  for (let i = 0; i < s.length; i++) { const c = s[i]
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++ } else q = false } else f += c }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = '' } else f += c }
  if (f || row.length) { row.push(f); out.push(row) }; return out }
// Runs a widget's own PowerShell AI script (hue-ai.ps1, meal-ask.ps1) and returns its result hashtable as JSON. Arguments go through env vars, not the command line.
function runPs(script, args, ms = 150000) {
  const env = { ...process.env }; args.forEach((a, i) => { env['WH_A' + i] = String(a ?? '') })
  const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $r = & '${script}' ${args.map((_, i) => '$env:WH_A' + i).join(' ')}; @($r)[-1] | ConvertTo-Json -Compress -Depth 6`
  return new Promise(res => execFile(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { env, windowsHide: true, timeout: ms, maxBuffer: 1 << 22 }, (e, o) => {
    try { res(JSON.parse(String(o || '').trim().split(/\r?\n/).pop())) } catch { res({ ok: false, err: e ? String(e.message).slice(0, 200) : 'no result' }) } }))
}
// ---------- Hue ----------
const norm = s => String(s || '').toLowerCase().replace(/\b(the|lights?|lamps?)\b/g, '').replace(/\s+/g, ' ').trim()
async function hueStatus() {
  const [groups, lights, scenes] = await Promise.all([hue('/groups'), hue('/lights'), hue('/scenes')]), pct = b => b == null ? undefined : Math.round(b / 2.54)
  const roomOf = id => Object.values(groups).find(g => g.type === 'Room' && g.lights?.includes(id))?.name
  return { ok: true, rooms: Object.values(groups).filter(g => g.type === 'Room' || g.type === 'Zone').map(g => ({ name: g.name, type: g.type, on: g.state?.all_on ? 'all' : g.state?.any_on ? 'some' : 'off', bri_pct: pct(g.action?.bri) })),
    lights: Object.entries(lights).map(([id, l]) => ({ name: l.name, room: roomOf(id), on: !!l.state.on, bri_pct: pct(l.state.bri), reachable: l.state.reachable !== false })),
    scenes: [...new Set(Object.values(scenes).map(s => s.name + (s.group && groups[s.group] ? ` (${groups[s.group].name})` : '')))].slice(0, 60) }
}
async function hueSet({ target, power, brightness, scene }) {
  const [groups, lights] = await Promise.all([hue('/groups'), hue('/lights')]); const n = norm(target)
  const pick = (obj, pred) => Object.entries(obj).find(([, x]) => { const k = norm(x.name); return k && pred(k) })
  let kind = 'group', hit = /^(all|everything|house|home)?$/.test(n) ? ['0', { name: 'All lights' }] : null
  hit ||= pick(groups, x => x === n) || pick(groups, x => x.includes(n) || n.includes(x))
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
  const isOn = kind === 'group' ? !!v.state?.any_on : !!v.state?.on
  const verified = body.on === undefined ? true : isOn === body.on
  return { ok: verified, target: obj.name, type: kind, requested: { ...body, scene: scene || undefined }, verified_state: kind === 'group' ? { any_on: v.state?.any_on, all_on: v.state?.all_on, bri: v.action?.bri } : { on: v.state?.on, bri: v.state?.bri }, ...(verified ? {} : { error: 'Bridge accepted the command but state did not change' }) }
}
async function hueMood({ description }) {
  const c = hueCfg(), r = await runPs(`${WROOT}\\hue\\hue-ai.ps1`, [`http://${c.bridge}/api/${c.username}`, description])
  return r.ok ? { ok: r.n > 0, result: r.summary, lights_changed: r.n, skipped_unreachable: r.skipped, ...(r.n > 0 ? {} : { error: 'No reachable lights were changed' }) } : { ok: false, error: scrub(r.err) }
}
// ---------- Weight ----------
export function weightRows() { const m = new Map()
  for (const [d, v, at] of csvRows(rd(PATHS.weight) || '').slice(1)) { const x = parseFloat(v); if (isDay(d) && isFinite(x)) m.set(d, { date: d, lbs: x, at: at || '' }) }
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date)) }
const r1 = v => Math.round(v * 10) / 10, wPick = r => ({ date: r.date, lbs: r.lbs })
export function weightHistory({ from, to } = {}) {
  const all = weightRows(); if (!all.length) return { ok: true, result: 'No weigh-ins logged yet.' }
  const t = isDay(to) ? to : dayLocal(), f = isDay(from) ? from : addDays(t, -30), sel = all.filter(r => r.date >= f && r.date <= t), before = all.filter(r => r.date < f).pop()
  const out = { ok: true, range: { from: f, to: t }, count: sel.length, whole_log: { entries: all.length, first: wPick(all[0]), latest: wPick(all.at(-1)) } }
  if (sel.length) { const v = sel.map(r => r.lbs); Object.assign(out, { start: wPick(sel[0]), end: wPick(sel.at(-1)), change_lbs: r1(sel.at(-1).lbs - sel[0].lbs), min_lbs: Math.min(...v), max_lbs: Math.max(...v), avg_lbs: r1(v.reduce((a, b) => a + b, 0) / v.length) }) }
  if (before) out.last_before_range = wPick(before)
  if (sel.length <= 90) out.entries = sel.map(wPick)
  else { const wk = {}; for (const r of sel) (wk[addDays(r.date, -((new Date(r.date).getUTCDay() + 6) % 7))] ||= []).push(r.lbs)
    out.weekly_avg = Object.entries(wk).map(([w, v]) => ({ week_of: w, avg_lbs: r1(v.reduce((a, b) => a + b, 0) / v.length), n: v.length })) }
  return out
}
export async function weightLog({ lbs, date }) {
  const v = r1(Number(lbs)), d = date || dayLocal()
  if (!(v >= 50 && v <= 700)) return { ok: false, error: 'Weight must be between 50 and 700 lbs' }
  if (!isDay(d) || d > dayLocal()) return { ok: false, error: 'Date must be YYYY-MM-DD and not in the future' }
  const rows = weightRows(), prev = rows.find(r => r.date === d)
  const next = rows.filter(r => r.date !== d).concat({ date: d, lbs: v, at: isoLocal() }).sort((a, b) => a.date.localeCompare(b.date))
  const txt = 'date,weight_lbs,logged_at\n' + next.map(r => `${r.date},${r.lbs.toFixed(1)},${r.at}\n`).join('')
  atomicWrite(PATHS.weight, txt, true)
  for (const m of PATHS.weightMirrors) { try { atomicWrite(path.join(m, 'weight-log.csv'), txt, true) } catch (e) { log('weight mirror', m, e.message) } }
  await hooks.reload?.('weight')
  return { ok: true, saved: { date: d, lbs: v }, ...(prev ? { replaced_lbs: prev.lbs } : {}) }
}
// ---------- Gratitude (same markdown + CSV format as SaveEntry in gratitude-widget.ps1) ----------
const grDay = (txt, key) => { const r = {}; let inn = false
  for (const l of (txt || '').split(/\r?\n/)) { if (l.startsWith('## ')) { inn = l.startsWith('## ' + key); continue }; const m = inn && /^([123])\. (\(correction\) )?(.*)$/.exec(l); if (m) r[m[1]] = m[3] }
  return r }
export async function gratitudeAdd({ text, number }) {
  text = String(text || '').replace(/[\r\n]+/g, ' ').trim(); if (!text) return { ok: false, error: 'Empty entry' }
  const now = new Date(), key = dayCT(now), yr = key.slice(0, 4), dow = now.toLocaleDateString('en-US', { timeZone: CT, weekday: 'short' })
  const md = path.join(PATHS.gratitude, `gratitude-${yr}.md`), csv = path.join(PATHS.gratitude, 'gratitude-all.csv'), old = rd(md), have = grDay(old, key)
  const n = number != null ? Number(number) : [1, 2, 3].find(i => !have[i])
  if (!n) return { ok: false, error: 'Today already has all 3 gratitude entries. Pass number 1-3 to replace one.', today: have }
  if (![1, 2, 3].includes(n)) return { ok: false, error: 'number must be 1, 2 or 3' }
  const corr = have[n] ? '(correction) ' : '', hdr = `## ${key} ${dow}`, lastHdr = (old || '').split(/\r?\n/).filter(l => l.startsWith('## ')).pop()
  let body = old == null ? `# Gratitude ${yr}\n` : ''; if (lastHdr !== hdr) body += `\n${hdr}\n\n`
  atomicWrite(md, (old || '') + body + `${n}. ${corr}${text}\n`)
  atomicWrite(csv, (rd(csv) ?? 'date,number,text,saved_at\n') + `${key},${n},"${(corr + text).replace(/"/g, '""')}",${isoLocal(now)}\n`)
  for (const m of PATHS.gratitudeMirrors) for (const f of [md, csv]) { try { atomicWrite(path.join(m, path.basename(f)), fs.readFileSync(f)) } catch (e) { log('gratitude mirror', m, e.message) } }
  await hooks.reload?.('gratitude')
  return { ok: true, saved: { date: key, number: n, text }, ...(corr ? { replaced: have[n] } : {}) }
}
export function gratitudeEntries({ from, to } = {}) {
  const t = isDay(to) ? to : dayCT(), f = isDay(from) ? from : addDays(t, -14), by = new Map()
  for (const [d, n, txt] of csvRows(rd(path.join(PATHS.gratitude, 'gratitude-all.csv')) || '').slice(1)) if (isDay(d) && d >= f && d <= t) by.set(d + '|' + n, { date: d, number: +n, text: String(txt).replace(/^\(correction\) /, '') })
  let refl = null; try { const r = JSON.parse(rd(PATHS.reflection)); refl = { date: r.date, ...r.reflection } } catch {}
  return { ok: true, range: { from: f, to: t }, entries: [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number), latest_reflection: refl }
}
// ---------- other widgets ----------
const readJson = f => { const s = rd(f); if (s == null) throw new Error('No data yet (' + path.basename(f) + ' missing)'); return JSON.parse(s) }
function physiqueCheckins({ limit } = {}) {
  const c = readJson(`${DOCS}\\Physique\\checkins.json`); const n = Math.max(1, Math.min(20, Number(limit) || 5))
  return { ok: true, total: c.length, checkins: [...c].sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-n).map(({ photos, ...x }) => ({ ...x, photos: photos?.length || 0 })) }
}
const tool = (name, description, properties, run, required = []) => ({ def: { name, description, parameters: { type: 'object', properties, required } }, run })
const DAY = d => ({ type: 'string', description: d + ' (YYYY-MM-DD)' }), STR = d => ({ type: 'string', description: d })
const mealRes = r => ({ ok: r.ok, result: strip(r.text) })
export const AI_TOOLS = [
  tool('hue_status', 'Hue widget (smart lights): which rooms and lights are on, brightness, reachability, and scene names. Use it for questions about the lights.', {}, hueStatus),
  tool('hue_set', 'Hue widget (smart lights): turn a room, zone or single light on/off, set brightness in percent, or apply a named scene. Use for "turn off the lights", "bedroom to 30%", "kitchen on". Use target "all" when no room is named. Returns the state re-read from the bridge.', { target: STR('Room, zone or light name (e.g. "Living room", "Office"), or "all"'), power: { type: 'string', enum: ['on', 'off'] }, brightness: { type: 'number', description: 'Brightness 1-100 percent' }, scene: STR('Scene name') }, hueSet, ['target']),
  tool('hue_mood', 'Hue widget AI (smart lights): set colors or a vibe from a free description, e.g. "cozy movie night", "make the living room blue", "sunset colors". Use hue_set instead for plain on/off, brightness or a named scene.', { description: STR('What the lights should look like, including the room if one was named') }, hueMood, ['description']),
  tool('weight_history', 'Weight widget (daily scale weigh-ins, lbs): entries and stats (start, end, change, min, max, average) for a date range; defaults to the last 30 days. Use for any question about body weight, trend or progress.', { from: DAY('First day, inclusive'), to: DAY('Last day, inclusive; default today') }, weightHistory),
  tool('weight_log', 'Weight widget: record a weigh-in in lbs ("weighed 182.4 this morning", "log 181"). Defaults to today; an existing entry for that date is replaced and its old value returned.', { lbs: { type: 'number' }, date: DAY('Day of the weigh-in, default today') }, weightLog, ['lbs']),
  tool('meal_today', "Meal widget (coach's meal plan): the checklist for the meal day in progress, every food, supplement and medication item with done or not done. Use for \"what have I eaten\", \"what's left today\", \"did I take my meds\".", {}, async () => ({ ok: true, ...mealDay() })),
  tool('meal_plan', 'Meal widget: the whole meal plan (meal groups with foods and amounts, training split, pinned items such as supplements and medication with their schedule).', {}, async () => ({ ok: true, plan: readJson(`${UW}\\meal-plan.json`) })),
  tool('meal_check', 'Meal widget: tick off an item on the meal day in progress ("ate my rice", "had the chicken"). Pass a distinctive part of the item name as it appears in meal_today.', { item: STR('Part of the item name') }, async a => mealRes(await mealCmd('check', a.item)), ['item']),
  tool('meal_edit_plan', 'Meal widget: change the meal plan itself with a plain-language edit ("swap chicken for turkey in meal 3"). Uses AI.', { change: STR('The change to make') }, async a => mealRes(await mealCmd('edit', a.change)), ['change']),
  tool('meal_end_day', 'Meal widget: end the meal day in progress and log it, moving to the next day. Only when Benny asks to end or close out the day.', {}, async () => mealRes(await mealCmd('endday'))),
  tool('meal_ask', "Meal widget AI: analysis of diet adherence over past days (streaks, what gets missed, consistency, trends). Uses AI. For today's checklist use meal_today instead.", { question: STR('The question, in full') }, async a => { const r = await runPs(`${WROOT}\\meal\\meal-ask.ps1`, [UW, a.question]); return r.ok ? { ok: true, answer: r.text } : { ok: false, error: scrub(r.err) } }, ['question']),
  tool('whoop_data', 'WHOOP widget: latest recovery %, HRV, resting heart rate, day strain, sleep (hours, performance, efficiency) and the last 7 days. Use for recovery, strain, sleep or HRV questions.', {}, async () => ({ ok: true, ...readJson(`${UW}\\whoop\\latest.json`) })),
  tool('physique_checkins', 'Physique widget: progress check-ins (date, weight, notes, status, scores). Use for physique, body composition or check-in questions.', { limit: { type: 'number', description: 'How many recent check-ins, default 5' } }, physiqueCheckins),
  tool('gratitude_entries', 'Gratitude widget (journal): gratitude entries for a date range (default the last 14 days) plus the latest AI reflection.', { from: DAY('First day'), to: DAY('Last day') }, gratitudeEntries),
  tool('gratitude_add', "Gratitude widget: save a gratitude journal entry for today (\"grateful for ...\", \"add to my gratitude ...\"). Up to 3 per day; it fills the next free slot. Pass number 1-3 only to replace that slot. Save his words as he said them, lightly cleaned up.", { text: STR('The entry'), number: { type: 'number', enum: [1, 2, 3] } }, gratitudeAdd, ['text']),
  tool('ring_events', 'Ring widget (doorbell camera): recent doorbell rings and motion events with times. Use for "did anyone come by", "any motion at the door".', {}, async () => ({ ok: true, result: strip((await hRingEvents()).text) })),
  tool('ring_snapshot', 'Ring widget: take a fresh doorbell camera snapshot and send the photo to this chat ("show me the front door").', {}, async (a, chat) => { const s = await hRingSnap(true); if (!s.photo) return { ok: false, error: strip(s.text) }; await send(s, chat); return { ok: true, result: 'Photo sent to chat: ' + strip(s.text) } }),
  tool('ai_usage', 'Usage widget: AI spend today, this month and in total against the caps.', {}, async () => ({ ok: true, result: strip((await hUsage()).text) })),
  tool('get_status', 'Live running / not-running status of every widget process and the Ring server.', {}, async () => ({ ok: true, result: strip((await hStatus()).text) })),
  tool('restart_widget', 'Restart a desktop widget process. Names: ' + Object.keys(WIDGETS).join(', '), { name: { type: 'string', enum: Object.keys(WIDGETS) } }, async a => { const t = (await hRestart(a.name)).text; return { ok: t.startsWith('✅'), result: t } }, ['name']),
  tool('bot_rules', `Bot rules: list the owner's standing rules for you, add one, or switch one on or off. Add only when the owner explicitly asks you to remember something or to behave differently from now on ("from now on ...", "always ...", "stop ..."), written as one short instruction in their words. For on/off pass the rule's number or id from list.`, { action: { type: 'string', enum: ['list', 'add', 'on', 'off'] }, text: STR('The rule, for add'), id: STR('Rule number or id, for on/off') },
    async a => a.action === 'add' ? R.addRule(a.text, 'telegram') : a.action === 'on' || a.action === 'off' ? R.setRule(a.id, a.action === 'on') : { ok: true, rules: R.get().rules.map((r, i) => ({ n: i + 1, id: r.id, text: r.text, on: r.on })) }, ['action']),
]
// Which tools belong to which widget: builds the widget list in the system prompt and the switches in the hub window's Bot tab.
export const GROUPS = [
  { key: 'hue', name: 'Hue', about: 'smart lights (rooms, lamps, brightness, scenes, colors, moods)', tools: ['hue_status', 'hue_set', 'hue_mood'] },
  { key: 'weight', name: 'Weight', about: 'daily scale weigh-ins in lbs', tools: ['weight_history', 'weight_log'] },
  { key: 'meal', name: 'Meal', about: "the coach's meal plan, the daily food checklist, supplement and medication pins, adherence", tools: ['meal_today', 'meal_plan', 'meal_check', 'meal_edit_plan', 'meal_end_day', 'meal_ask'] },
  { key: 'whoop', name: 'WHOOP', about: 'recovery, HRV, resting heart rate, strain, sleep', tools: ['whoop_data'] },
  { key: 'physique', name: 'Physique', about: 'progress check-ins', tools: ['physique_checkins'] },
  { key: 'gratitude', name: 'Gratitude', about: 'gratitude journal and reflections', tools: ['gratitude_entries', 'gratitude_add'] },
  { key: 'ring', name: 'Ring', about: 'doorbell camera, visitors, motion', tools: ['ring_events', 'ring_snapshot'] },
  { key: 'usage', name: 'Usage', about: 'AI spend', tools: ['ai_usage'] },
  { key: 'programs', name: 'Widget programs', about: 'the widgets themselves (running, show/hide, start/stop, restart)', tools: ['get_status', 'widget_visibility', 'widget_power', 'restart_widget'] },
  { key: 'bot', name: 'Bot rules', about: 'the standing rules you follow, which the owner can teach you', tools: ['bot_rules'] },
]
const memory = new Map()
const md2html = s => esc(s).replace(/^\s*[-*] /gm, '• ').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
async function runTool(tc, chat) {
  const t = AI_TOOLS.find(x => x.def.name === tc.function.name); let res
  try { res = !t ? { ok: false, error: 'unknown tool' } : !R.toolOn(t.def.name) ? { ok: false, error: 'This tool is switched off in the Bot settings.' } : await t.run(JSON.parse(tc.function.arguments || '{}'), chat) } catch (e) { res = { ok: false, error: e.message } }
  log('tool', tc.function.name, tc.function.arguments, '->', JSON.stringify(res).slice(0, 300))
  return cut(JSON.stringify(res), 8000)
}
export async function hAsk(q, chat = cfg.chatId) {
  q = (q || '').trim(); if (!q) return { text: 'Usage: /ask &lt;question&gt; — or just type a question.' }
  const s = R.get(), day = dayCT(), cap = s.limits.asks_per_day
  if (cfg.asks?.date !== day) cfg.asks = { date: day, n: 0 }
  if (cfg.asks.n >= cap) return { text: `Daily limit of ${cap} questions reached. Resets at midnight.` }
  const hist = memory.get(chat) || [], now = new Date().toLocaleString('en-US', { timeZone: CT, dateStyle: 'full', timeStyle: 'short' })
  // The system prompt and tool list only change when the bot settings do, so they are cached (cache: true); the time goes in the user turn to keep that prefix stable.
  const messages = [{ role: 'system', content: R.buildSystem(GROUPS, s) }, ...hist, { role: 'user', content: `[${now}]\n${q}` }]
  const tools = AI_TOOLS.filter(t => R.toolOn(t.def.name, s)).map(t => ({ type: 'function', function: t.def }))
  let a = null, cost = 0; const used = []
  for (let round = 0; a == null; round++) {
    let jr; try { jr = await gw.chat('telegram', { messages, tools, cache: true, ...(round >= 6 ? { tool_choice: 'none' } : {}) }, { task: 'chat' }) } catch (e) { if (e instanceof gw.BudgetError) return { text: '⛔ ' + esc(e.message) }; throw e }
    cost += jr._cost || 0; const msg = jr.choices?.[0]?.message || {}
    if (!msg.tool_calls?.length || round >= 6) { a = msg.content?.trim() || (msg.refusal ? `I can't help with that one (${msg.refusal}).` : '(no answer)'); break }
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls, _claude: msg._claude })
    const res = await Promise.all(msg.tool_calls.map(tc => runTool(tc, chat)))   // parallel calls; their results go back together
    msg.tool_calls.forEach((tc, i) => { used.push(tc.function.name); messages.push({ role: 'tool', tool_call_id: tc.id, content: res[i] }) })
  }
  cfg.asks.n++; saveCfg()
  hist.push({ role: 'user', content: q }, { role: 'assistant', content: a }); while (hist.length > s.limits.memory_turns * 2) hist.shift(); memory.set(chat, hist)
  log('ask', `tools [${used.join(',')}] cost $${cost.toFixed(5)}`)
  return { text: md2html(a), cost, tools: used }
}
export function hReset(chat = cfg.chatId) { memory.delete(chat); return { text: '🧹 Conversation memory cleared.' } }
export function hRules() {
  const rs = R.get().rules, where = 'Edit them in the WidgetButler window (click the tray icon, then Bot).'
  if (!rs.length) return { text: `No rules yet. Say "from now on …" to teach me one. ${where}` }
  return { text: `<b>Your rules</b>\n${rs.map((r, i) => `${r.on ? '✅' : '⏸'} ${i + 1}. ${esc(r.text)}`).join('\n')}\nSay "from now on …" to teach me a new one. ${where}` }
}
// ---------- Telegram ----------
const API = `https://api.telegram.org/bot${TOKEN}`
export async function tg(method, body, form) {
  const r = await fetch(`${API}/${method}`, form ? { method: 'POST', body: form } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  const j = await r.json(); if (!j.ok) throw new Error(`${method}: ${j.description}`); return j.result
}
export async function send(res, chat = cfg.chatId) {
  const kb = res.buttons?.length ? { inline_keyboard: res.buttons } : undefined
  if (res.photo) { const f = new FormData(); f.append('chat_id', String(chat)); f.append('caption', res.text || ''); f.append('parse_mode', 'HTML'); if (kb) f.append('reply_markup', JSON.stringify(kb)); f.append('photo', new Blob([res.photo], { type: 'image/jpeg' }), 'snap.jpg'); return tg('sendPhoto', null, f) }
  // Telegram caps a message at 4096 chars: split on line breaks (buttons go on the last part). If the HTML is rejected, resend as plain text.
  const parts = ['']; for (const l of String(res.text || '…').split('\n').flatMap(x => x.match(/[\s\S]{1,3900}/g) || [''])) { const c = parts.length - 1; if (parts[c] && parts[c].length + l.length > 3900) parts.push(l); else parts[c] = parts[c] ? parts[c] + '\n' + l : l }
  let r; for (let i = 0; i < parts.length; i++) { const body = { chat_id: chat, text: parts[i] || '…', parse_mode: 'HTML', reply_markup: i === parts.length - 1 ? kb : undefined, disable_web_page_preview: true }
    try { r = await tg('sendMessage', body) } catch (e) { if (!/parse entities/i.test(e.message)) throw e; r = await tg('sendMessage', { ...body, parse_mode: undefined, text: body.text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') }) } }
  return r
}
export const alert = t => cfg.chatId ? send({ text: '🔔 ' + t }).catch(e => log('alert send err', e.message)) : log('alert dropped (no chat)', t)
async function run(text, chat) {
  let iv
  try { if (!text.startsWith('/')) { const typing = () => tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {}); typing(); iv = setInterval(typing, 4500) }
    await send(await dispatch(text, chat), chat) }
  catch (e) { log('cmd err', text, e.message); await send({ text: '⚠️ ' + esc(e.message) }, chat).catch(() => {}) }
  finally { clearInterval(iv) }
}
// Updates run one at a time in arrival order, but off the polling loop, so a slow AI answer never stalls getUpdates or button presses.
let queue = Promise.resolve()
const enqueue = f => { queue = queue.then(f).catch(e => log('queue err', e.message)) }
async function poll() {
  let off = cfg.offset || 0
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset: off, timeout: 50, allowed_updates: ['message', 'callback_query'] })
      for (const u of ups) {
        off = u.update_id + 1; cfg.offset = off
        const m = u.message, q = u.callback_query; const chat = m?.chat?.id ?? q?.message?.chat?.id
        if (!cfg.chatId && m?.chat?.type === 'private' && /^\/start/.test(m.text || '')) { cfg.chatId = chat; cfg.chatUser = m.from?.username || m.from?.first_name; saveCfg(); log('chat captured', chat); await send({ text: 'WidgetButler bot is online ✅ This chat is now the only one allowed to control it.' }) }
        if (chat !== cfg.chatId) { log('ignored chat', chat); continue }
        if (m?.text) enqueue(() => run(m.text, chat))
        if (q) { tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {}); const [k, v] = q.data.split(/:(.*)/s)
          if (k === 'hoff' || k === 'hsnz' || k === 'hkeep') { enqueue(() => hueCallback(k, v, q).catch(e => log('huecb', e.message))); continue }
          enqueue(() => run(k === 'cmd' ? v : k === 'restart' ? '/restart ' + v : k === 'hue' ? '/hue ' + v : v === 'snapf' ? '/ring snap force' : '/ring ' + v, chat)) }
      }
      saveCfg()
    } catch (e) { log('poll err', e.message); await new Promise(r => setTimeout(r, 5000)) }
  }
}
// ---------- watchers ----------
let lastStates = null, ringDown = false, seen = null
async function watchProcs() { try { const s = await widgetStates()
  if (lastStates && R.get().alerts.widget_down) for (const k of Object.keys(WIDGETS)) if (lastStates[k].length && !s[k].length && !restarting.has(k) && !hooks.isStopped?.(k)) alert(`${WIDGETS[k].name} widget stopped running.`) ; lastStates = s } catch (e) { log('watchProcs', e.message) } }
async function watchRing() {
  const al = R.get().alerts
  try { const r = await fetch(RING + '/api/health', { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error('HTTP ' + r.status)
    if (ringDown) { ringDown = false; if (al.ring_server_down) alert('Ring server is reachable again.') } } catch (e) { if (!ringDown) { ringDown = true; if (al.ring_server_down) alert('Ring server (127.0.0.1:8765) unreachable: ' + esc(e.message)) } return }
  try { const cams = await ringJson('/api/cameras'); const first = !seen; seen ||= new Set(cfg.seenRing || [])
    for (const c of cams) for (const e of await ringJson(`/api/history/${c.id}?limit=10`)) {
      if (seen.has(e.id)) continue; seen.add(e.id)
      if (!first || cfg.seenRing) if (e.kind === 'ding' || e.kind === 'motion') {
        const person = e.cv === 'human' || e.cv === 'person'
        if (!(e.kind === 'ding' ? al.ring_ding : person ? al.ring_person : al.ring_motion)) continue
        const what = e.kind === 'ding' ? '🛎️ Doorbell ring' : person ? '🚶 Person detected' : '👀 Motion'
        if (cfg.chatId) { try { const s = await hRingSnap(true); s.text = `${what} — ${esc(c.name)} at ${e.local || e.time}`; await send(s) } catch { alert(`${what} — ${esc(c.name)} at ${e.local || e.time}`) } }
      } }
    cfg.seenRing = [...seen].slice(-200); saveCfg() } catch (e) { log('watchRing', e.message) }
}
// ---------- Hue on-duration watcher ----------
// The on-for limit and snooze length come from the Bot settings (alerts.hue_on_hours, 0 = never ask; alerts.hue_snooze_min); tests pass o.limitMs / o.snoozeMin.
export const HUE_STATE = path.join(H, 'hue-onsince.json')
const dur = ms => { const m = Math.floor(ms / 60000); return `${Math.floor(m / 60)}h ${m % 60}m` }
const mins = m => m % 60 ? `${m} min` : `${m / 60}h`
export async function hueTick(o = {}) {
  const file = o.file || HUE_STATE, now = o.now || Date.now(), sendFn = o.send || send, al = R.get().alerts
  const limit = o.limitMs ?? al.hue_on_hours * 3600e3, snooze = o.snoozeMin ?? al.hue_snooze_min
  const [groups, lights] = o.data || await Promise.all([hue('/groups'), hue('/lights')])
  let st = {}; try { st = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}; st.groups ||= {}; st.lights ||= {}
  for (const [id, l] of Object.entries(lights)) { const on = l.state.on && l.state.reachable !== false
    if (on) st.lights[id] ||= { name: l.name, since: new Date(now).toISOString() }; else delete st.lights[id] }
  const sent = []
  for (const [id, g] of Object.entries(groups)) { if (g.type !== 'Room' && g.type !== 'Zone') continue
    if (!g.state?.any_on) { delete st.groups[id]; continue }
    const e = st.groups[id] ||= { name: g.name, since: new Date(now).toISOString() }; e.name = g.name
    const age = now - Date.parse(e.since)
    if (limit > 0 && g.type === 'Room' && age > limit && !e.alerted && !e.keep && !(e.snoozeUntil > now)) {
      e.alerted = true
      try { const m = await sendFn({ text: `💡 <b>${esc(g.name)}</b> has been on for ${dur(age)}. Turn it off?`, buttons: [[{ text: 'Turn off', callback_data: 'hoff:' + id }, { text: `Snooze ${mins(snooze)}`, callback_data: 'hsnz:' + id }], [{ text: 'Keep on until I turn it off', callback_data: 'hkeep:' + id }]] }); e.msgId = m?.message_id; sent.push(g.name) } catch (err) { e.alerted = false; log('hue alert err', err.message) }
    } }
  st.updated = new Date(now).toISOString(); fs.writeFileSync(file, JSON.stringify(st, null, 2)); return { st, sent }
}
export async function hueCallback(kind, id, q, o = {}) {
  const file = o.file || HUE_STATE, put = o.put || ((p, b) => hue(p, 'PUT', b)), edit = o.edit || (b => tg('editMessageText', b))
  let st = {}; try { st = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}; st.groups ||= {}; const e = st.groups[id]; const name = esc(e?.name || 'Room ' + id)
  let text; const snooze = o.snoozeMin ?? R.get().alerts.hue_snooze_min
  if (kind === 'hoff') { const r = await put(`/groups/${id}/action`, { on: false }); const err = Array.isArray(r) && r.find(x => x.error)
    if (err) text = `⚠️ Couldn't turn off ${name}: ${esc(err.error.description)}`; else { delete st.groups[id]; text = `✅ ${name} turned off.` } }
  // keep lasts until the room is seen fully off: hueTick then drops its entry, and the next time it's on the timer starts fresh.
  else if (kind === 'hkeep') { if (e) { e.alerted = false; e.keep = true }; text = `💡 Keeping ${name} on. I won't ask again until it's been turned off.` }
  else { if (e) { e.alerted = false; e.snoozeUntil = Date.now() + snooze * 60000 }; text = `⏰ Keeping ${name} on. I'll ask again in ${mins(snooze)} if it's still on.` }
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
if (process.argv[2] === 'test') import('./actions.mjs').then(async () => { const r = await dispatch(process.argv.slice(3).join(' ')); console.log(r.text, r.photo ? `[photo ${r.photo.length} bytes]` : '', r.buttons ? `[${r.buttons.length} button rows]` : '', r.tools ? `[tools: ${r.tools.join(', ') || 'none'}]` : '') })
else if (process.argv[1]?.endsWith('bot.mjs')) startBot()
export function startBot(api) {
  log('starting'); alertServer(api); poll()
  watchProcs(); setInterval(watchProcs, 60000); setTimeout(watchRing, 5000); setInterval(watchRing, 60000); const ht = () => hueTick().catch(e => log('hueTick', e.message)); setTimeout(ht, 8000); setInterval(ht, 120000)
}