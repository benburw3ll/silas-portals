// Shared hub helpers, used by bot.mjs and by each widget's tools.mjs: the log, file, date and PowerShell helpers, and tool() for AI tools.
import fs from 'node:fs'; import path from 'node:path'; import { execFile } from 'node:child_process'
import * as P from '../shared/paths.mjs'
// Set by the hub at start: reload(key) makes a widget re-read its data (actions.mjs), send(res, chat) posts to Telegram (bot.mjs), vis / afterRestart / isStopped (hub.mjs).
export const hooks = {}
export const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', NODE = 'C:\\Program Files\\nodejs\\node.exe', CT = 'America/Chicago'
// Strings the log never shows (bot.mjs adds the Telegram token).
export const secrets = []
const LOG = path.join(P.DATA, 'hub', 'bot.log')
export const log = (...a) => { let s = `${new Date().toISOString()} ${a.join(' ')}`; for (const x of secrets) s = s.split(x).join('***'); try { fs.appendFileSync(LOG, s + '\n') } catch {} }
export const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
export const rd = f => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '') } catch { return null } }
export const readJson = f => { const s = rd(f); if (s == null) throw new Error('No data yet (' + path.basename(f) + ' missing)'); return JSON.parse(s) }
export const scrub = s => s == null ? null : String(s).replace(/("?(username|key|token|secret|password|api_key)"?\s*[:=]\s*)"[^"]*"/gi, '$1"***"').replace(/https?:\/\/\S+/g, '[url]')
export const cut = (s, n) => s == null ? null : (s.length > n ? s.slice(0, n) + '…[trimmed]' : s)
export const strip = s => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
// Local time with offset, like PowerShell (Get-Date).ToString('o'); widgets store their timestamps this way.
export const isoLocal = (d = new Date()) => { const o = -d.getTimezoneOffset(), p = n => String(Math.floor(Math.abs(n))).padStart(2, '0'); return new Date(d.getTime() + o * 60000).toISOString().replace('Z', '') + (o < 0 ? '-' : '+') + p(o / 60) + ':' + p(o % 60) }
export const dayCT = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: CT }), dayLocal = () => isoLocal().slice(0, 10)
export const addDays = (k, n) => new Date(Date.parse(k) + n * 864e5).toISOString().slice(0, 10)
export const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '')
// The OneDrive mirror a widget keeps of its Documents folder, unless Documents is already inside OneDrive.
export const oneDrive = sub => { const o = process.env.OneDrive; return o && fs.existsSync(o) && !P.DOCS.toLowerCase().startsWith(o.toLowerCase()) ? [path.join(o, sub)] : [] }
export function atomicWrite(f, data, bak) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', data); if (bak && fs.existsSync(f)) fs.copyFileSync(f, f + '.bak'); fs.renameSync(f + '.tmp', f) }
export function csvRows(s) { const out = []; let row = [], f = '', q = false
  for (let i = 0; i < s.length; i++) { const c = s[i]
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++ } else q = false } else f += c }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = '' } else f += c }
  if (f || row.length) { row.push(f); out.push(row) }; return out }
// Runs a widget's own PowerShell AI script (hue-ai.ps1, meal-ask.ps1) and returns its result hashtable as JSON. Arguments go through env vars, not the command line.
export function runPs(script, args, ms = 150000) {
  const env = { ...process.env }; args.forEach((a, i) => { env['WH_A' + i] = String(a ?? '') })
  const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $r = & '${script}' ${args.map((_, i) => '$env:WH_A' + i).join(' ')}; @($r)[-1] | ConvertTo-Json -Compress -Depth 6`
  return new Promise(res => execFile(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { env, windowsHide: true, timeout: ms, maxBuffer: 1 << 22 }, (e, o) => {
    try { res(JSON.parse(String(o || '').trim().split(/\r?\n/).pop())) } catch { res({ ok: false, err: e ? String(e.message).slice(0, 200) : 'no result' }) } }))
}
// An AI tool: def is what Claude sees (OpenAI-style function), run(args, chat) returns a plain object, { ok: false, error } on failure.
export const tool = (name, description, properties, run, required = []) => ({ def: { name, description, parameters: { type: 'object', properties, required } }, run })
export const DAY = d => ({ type: 'string', description: d + ' (YYYY-MM-DD)' }), STR = d => ({ type: 'string', description: d })
