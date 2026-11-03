// WidgetButler Telegram bot - outbound long-polling only; local alert endpoint on 127.0.0.1:8766
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import { execFile, spawn } from 'node:child_process'
import * as P from '../shared/paths.mjs'
import * as gw from './ai/gateway.mjs'
import * as R from './rules.mjs'
import * as reg from './registry.mjs'
import { hooks, log, secrets, esc, strip, cut, dayCT, tool, STR, PS, CT } from './lib.mjs'
// Telegram commands and alerts for one widget call into that widget's tools.mjs.
import { hue, hHue } from '../widgets/hue/tools.mjs'
import { RING, ringJson, hRingSnap, hRingEvents } from '../widgets/ring/tools.mjs'
import { hMeal, mealCmd } from '../widgets/meal/tools.mjs'
import { hUsage } from '../widgets/usage/tools.mjs'
export { hooks, log }
const H = P.DATA + '\\hub'
const TOKEN = JSON.parse(fs.readFileSync(path.join(P.SECRETS, 'telegram.json'), 'utf8').replace(/^\uFEFF/, '')).token; secrets.push(TOKEN)
const CFG = path.join(H, 'config.json'); export let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')) } catch {}
const saveCfg = () => fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2))
hooks.send = (res, chat) => send(res, chat)
// One entry per widget folder with a widget.json, plus their daemons (see registry.mjs): name, script, exe, args, match, daemon.
export const WIDGETS = reg.WIDGETS, isWidget = reg.isWidget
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
  const k = (arg || '').toLowerCase().replace(/[\s-]/g, ''); const w = isWidget(k) ? WIDGETS[k] : null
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
Alerts: Ring motion/ding, widget crashes, Ring server down, and POST http://127.0.0.1:8766/alert (with a hub token)`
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
// Each widget's tools come from its widgets\<key>\tools.mjs (registry.mjs); these are the hub's own. actions.mjs adds widget_visibility and widget_power.
export const AI_TOOLS = [
  ...reg.TOOLS,
  tool('get_status', 'Live running / not-running status of every widget process and the Ring server.', {}, async () => ({ ok: true, result: strip((await hStatus()).text) })),
  tool('restart_widget', 'Restart a desktop widget process. Names: ' + Object.keys(WIDGETS).join(', '), { name: { type: 'string', enum: Object.keys(WIDGETS) } }, async a => { const t = (await hRestart(a.name)).text; return { ok: t.startsWith('✅'), result: t } }, ['name']),
  tool('bot_rules', `Bot rules: list the owner's standing rules for you, add one, or switch one on or off. Add only when the owner explicitly asks you to remember something or to behave differently from now on ("from now on ...", "always ...", "stop ..."), written as one short instruction in their words. For on/off pass the rule's number or id from list.`, { action: { type: 'string', enum: ['list', 'add', 'on', 'off'] }, text: STR('The rule, for add'), id: STR('Rule number or id, for on/off') },
    async a => a.action === 'add' ? R.addRule(a.text, 'telegram') : a.action === 'on' || a.action === 'off' ? R.setRule(a.id, a.action === 'on') : { ok: true, rules: R.get().rules.map((r, i) => ({ n: i + 1, id: r.id, text: r.text, on: r.on })) }, ['action']),
]
// Which tools belong to which widget: builds the widget list in the system prompt and the switches in the hub window's Bot tab.
export const GROUPS = [
  ...reg.GROUPS,
  { key: 'programs', name: 'Widget programs', about: 'the widgets themselves (running, show/hide, start/stop, restart)', tools: ['get_status', 'widget_visibility', 'widget_power', 'restart_widget'] },
  { key: 'bot', name: 'Bot rules', about: 'the standing rules you follow, which the owner can teach you', tools: ['bot_rules'] },
]
// Short names for the Bot tab's tool switches; the description is in the tooltip.
export const LABELS = { ...reg.LABELS, get_status: 'See which widgets run', widget_visibility: 'Show/hide widgets', widget_power: 'Start/stop widgets', restart_widget: 'Restart widgets', bot_rules: 'Learn rules from Telegram' }
const memory = new Map()
const md2html = s => esc(s).replace(/^\s*[-*] /gm, '• ').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
async function runTool(tc, chat) {
  const t = AI_TOOLS.find(x => x.def.name === tc.function.name), t0 = Date.now(); let res
  try { res = !t ? { ok: false, error: 'unknown tool' } : !R.toolOn(t.def.name) ? { ok: false, error: 'This tool is switched off in the Bot settings.' } : await t.run(JSON.parse(tc.function.arguments || '{}'), chat) } catch (e) { res = { ok: false, error: e.message } }
  // Metadata only: the arguments and results are the owner's data (weights, journal entries, meals).
  const out = JSON.stringify(res)
  log('tool', t ? t.def.name : 'unknown', res?.ok === false ? 'error' : 'ok', `${Date.now() - t0}ms`, `args ${(tc.function.arguments || '').length}`, `result ${out?.length ?? 0}`)
  return cut(out, 8000)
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
export const alert = t => cfg.chatId ? send({ text: '🔔 ' + t }).catch(e => log('alert send err', e.message)) : log('alert dropped (no chat)', 'len', String(t).length)
// The log gets the command name, never the message: "/plan <change>" -> "/plan", plain text -> "ask".
const cmdName = text => !text.startsWith('/') ? 'ask' : '/' + (/^\/([a-z_]{1,32})(?:@\S*)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase() || '?')
async function run(text, chat) {
  let iv; const t0 = Date.now()
  try { if (!text.startsWith('/')) { const typing = () => tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {}); typing(); iv = setInterval(typing, 4500) }
    const r = await dispatch(text, chat); await send(r, chat)
    log('cmd', cmdName(text), 'ok', `${Date.now() - t0}ms`, `in ${text.length}`, `out ${String(r.text || '').length}`) }
  catch (e) { log('cmd', cmdName(text), 'error', `${Date.now() - t0}ms`, `in ${text.length}`, cut(String(e.message), 200)); await send({ text: '⚠️ ' + esc(e.message) }, chat).catch(() => {}) }
  finally { clearInterval(iv) }
}
// Updates run one at a time in arrival order, but off the polling loop, so a slow AI answer never stalls getUpdates or button presses.
let queue = Promise.resolve()
const enqueue = f => { queue = queue.then(f).catch(e => log('queue err', e.message)) }
// Migration switch (ADR-0011): "poller": false in data\hub\config.json leaves getUpdates to the new core, which hands
// the commands and buttons it doesn't own to handleUpdate() through POST /api/telegram/update. Sending is unchanged.
export const pollerOn = () => cfg.poller !== false
// One update, from the poller or from core. Core captures the chat and answers button presses itself (fromCore).
// Returns false when the update was ignored (another chat).
export async function handleUpdate(u, { fromCore = false } = {}) {
  const m = u.message, q = u.callback_query; const chat = m?.chat?.id ?? q?.message?.chat?.id
  if (!fromCore && !cfg.chatId && m?.chat?.type === 'private' && /^\/start/.test(m.text || '')) { cfg.chatId = chat; cfg.chatUser = m.from?.username || m.from?.first_name; saveCfg(); log('chat captured', chat); await send({ text: 'WidgetButler bot is online ✅ This chat is now the only one allowed to control it.' }) }
  if (chat === undefined || chat !== cfg.chatId) { log('ignored chat', chat); return false }
  if (m?.text) enqueue(() => run(m.text, chat))
  if (q) { if (!fromCore) tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {}); const [k, v] = String(q.data || '').split(/:(.*)/s)
    if (k === 'hoff' || k === 'hsnz' || k === 'hkeep') { enqueue(() => hueCallback(k, v, q).catch(e => log('huecb', e.message))); return true }
    enqueue(() => run(k === 'cmd' ? v : k === 'restart' ? '/restart ' + v : k === 'hue' ? '/hue ' + v : v === 'snapf' ? '/ring snap force' : '/ring ' + v, chat)) }
  return true
}
async function poll() {
  let off = cfg.offset || 0
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset: off, timeout: 50, allowed_updates: ['message', 'callback_query'] })
      for (const u of ups) { off = u.update_id + 1; cfg.offset = off; await handleUpdate(u) }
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
// POST /alert body: JSON { text } or { message }, or plain text. Returns [status, body]. hub.mjs's api() routes it after its Host and token checks.
export async function postAlert(b) {
  let t = b; try { const j = JSON.parse(b); t = j.text || j.message || b } catch {}
  if (!cfg.chatId) return [503, 'no chat']
  try { await send({ text: '🔔 ' + esc(t) }); return [200, 'ok'] } catch { return [502, 'send failed'] }
}
// Every request, /alert included, goes through api(); without the hub (node bot.mjs) there is no API, so nothing is served.
function alertServer(api) {
  http.createServer((req, res) => { if (api) return api(req, res); res.writeHead(404); res.end() })
    .listen(8766, '127.0.0.1', () => log('alert endpoint 127.0.0.1:8766'))
}
if (process.argv[2] === 'test') import('./actions.mjs').then(async () => { const r = await dispatch(process.argv.slice(3).join(' ')); console.log(r.text, r.photo ? `[photo ${r.photo.length} bytes]` : '', r.buttons ? `[${r.buttons.length} button rows]` : '', r.tools ? `[tools: ${r.tools.join(', ') || 'none'}]` : '') })
else if (process.argv[1]?.endsWith('bot.mjs')) startBot()
export function startBot(api) {
  log('starting'); alertServer(api); if (pollerOn()) poll(); else log('poller off: the new core polls Telegram')
  watchProcs(); setInterval(watchProcs, 60000); setTimeout(watchRing, 5000); setInterval(watchRing, 60000); const ht = () => hueTick().catch(e => log('hueTick', e.message)); setTimeout(ht, 8000); setInterval(ht, 120000)
}