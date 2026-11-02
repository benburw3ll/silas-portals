// WidgetButler AI gateway: one place for the Claude key, models, caps, retries, cache and cost logging.
// Callers still send an OpenAI-style chat body (messages / tools / response_format / image_url parts) and get the same
// shape back (choices[0].message), so the widgets did not need rewriting when the hub moved from xAI to Claude.
import fs from 'node:fs'
import Anthropic from '@anthropic-ai/sdk'
import * as P from '../../shared/paths.mjs'
const CFG_FILE = P.HUB + '\\ai-config.json', LOGF = P.DATA + '\\ai-usage.jsonl', LEGACY_LOGF = P.DATA + '\\xai-usage.jsonl'
const KEY_FILE = P.SECRETS + '\\anthropic.key'
export const cfgAI = () => JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^﻿/, ''))
let alertFn = null; export const setAlert = f => { alertFn = f }
// Unknown models (e.g. a refusal fallback picked by the API) are priced with the conservative "_unknown" row.
export function costOf(c, l) { const t = c.prices_per_million_usd, p = t[l.model] || t._unknown || t[c.default_model]; if (!p) return 0
  const cached = l.cached_tokens || 0, written = l.cache_write_tokens || 0
  return ((l.prompt_tokens - cached - written) * p.input + cached * p.cached_input + written * (p.cache_write ?? p.input) + (l.completion_tokens + (l.reasoning_tokens || 0)) * p.output) / 1e6 }
const dayKey = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
// Spend covers the Claude log plus the old xAI log, so moving providers did not reset the total cap.
export function spend() {
  const c = cfgAI(), today = dayKey(Date.now()), month = today.slice(0, 7)
  const r = { today: 0, month: 0, total: 0, calls: 0, todayCalls: 0, byCaller: {}, byModel: {}, caps: c.caps, model: c.default_model }
  for (const f of [LEGACY_LOGF, LOGF]) { let txt = ''; try { txt = fs.readFileSync(f, 'utf8') } catch {}
    for (const line of txt.split(/\r?\n/)) { if (!line.trim()) continue
      try { const o = JSON.parse(line.replace(/^﻿/, '')); const x = costOf(c, o), d = dayKey(o.time)
        r.total += x; r.calls++; r.byModel[o.model] = (r.byModel[o.model] || 0) + x; if (d.slice(0, 7) === month) r.month += x
        if (d === today) { r.today += x; r.todayCalls++; r.byCaller[o.source] = (r.byCaller[o.source] || 0) + x } } catch {} } }
  return r
}
export class BudgetError extends Error {}
let inflight = 0, warnedDay = null, client = null, clientKey = null; const waiters = [], cache = new Map()
async function slot(max) { while (inflight >= max) await new Promise(r => waiters.push(r)); inflight++ }
function release() { inflight--; const w = waiters.shift(); if (w) w() }
// Key from secrets\anthropic.key; without the file the SDK falls back to ANTHROPIC_API_KEY / an `ant auth login` profile.
function getClient(c) {
  let key = null; try { key = fs.readFileSync(KEY_FILE, 'utf8').trim() || null } catch {}
  const env = process.env, profileDir = (env.USERPROFILE || '') + '\\.config\\anthropic'
  if (!key && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_PROFILE && !fs.existsSync(profileDir)) throw new Error('Claude API key not set up: save it to secrets\\anthropic.key')
  if (!client || key !== clientKey) { client = new Anthropic({ ...(key ? { apiKey: key } : {}), maxRetries: 3, timeout: (c.timeout_s || 120) * 1000 }); clientKey = key }
  return client
}
export function checkBudget(caller) {
  const c = cfgAI(), s = spend(), k = c.caps
  if (s.today >= k.daily_usd) throw new BudgetError(`Daily AI cap of $${k.daily_usd} reached ($${s.today.toFixed(3)} spent today). Resets at midnight.`)
  if (s.month >= k.monthly_usd) throw new BudgetError(`Monthly AI cap of $${k.monthly_usd} reached.`)
  if (s.total >= k.total_usd) throw new BudgetError(`Total API credit limit of $${k.total_usd} reached.`)
  const pc = c.per_caller_daily_usd?.[caller]; if (pc != null && (s.byCaller[caller] || 0) >= pc) throw new BudgetError(`Daily cap for ${caller} ($${pc}) reached.`)
  return s
}
// ---------- OpenAI-style body -> Claude Messages request ----------
const JSON_RULE = 'Reply with exactly one valid JSON object and nothing else: no prose before or after it, no code fences.'
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(p => p.type === 'text').map(p => p.text).join('\n') : String(c ?? '')
function partToBlock(p) {
  if (p.type === 'text') return { type: 'text', text: p.text }
  if (p.type === 'image_url') { const url = p.image_url?.url || p.image_url || ''
    const m = /^data:([^;]+);base64,(.*)$/s.exec(url)
    return m ? { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } } : { type: 'image', source: { type: 'url', url } } }
  return { type: 'text', text: JSON.stringify(p) }
}
export function toClaude(body, json) {
  const system = [], messages = []
  const add = (role, blocks) => { const last = messages[messages.length - 1]; if (last && last.role === role) last.content.push(...blocks); else messages.push({ role, content: blocks }) }
  for (const m of body.messages || []) {
    if (m.role === 'system') { system.push(textOf(m.content)); continue }
    if (m.role === 'tool') { add('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(empty)' }]); continue }
    if (m.role === 'assistant') {
      if (m._claude) { add('assistant', m._claude); continue }   // raw Claude content from an earlier round (keeps thinking blocks)
      const blocks = []; const t = textOf(m.content); if (t.trim()) blocks.push({ type: 'text', text: t })
      for (const tc of m.tool_calls || []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: JSON.parse(tc.function.arguments || '{}') })
      if (blocks.length) add('assistant', blocks); continue }
    add('user', typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []).map(partToBlock))
  }
  if (json) system.push(JSON_RULE)
  const req = { messages }; if (system.length) req.system = system.join('\n\n')
  if (body.tools?.length) req.tools = body.tools.map(t => { const f = t.function || t; return { name: f.name, description: f.description || '', input_schema: f.parameters || { type: 'object', properties: {} } } })
  if (body.tool_choice === 'none') req.tool_choice = { type: 'none' }
  return req
}
// ---------- Claude response -> OpenAI-style response ----------
const FINISH = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length', refusal: 'content_filter', pause_turn: 'stop' }
function cleanJson(s) { const t = s.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''); const a = t.indexOf('{'), b = t.lastIndexOf('}'); return a >= 0 && b > a ? t.slice(a, b + 1) : t }
export function fromClaude(r, json) {
  const text = r.content.filter(b => b.type === 'text').map(b => b.text).join('')
  const tool_calls = r.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }))
  const message = { role: 'assistant', content: json ? cleanJson(text) : text, _claude: r.content }
  if (tool_calls.length) message.tool_calls = tool_calls
  if (r.stop_reason === 'refusal') message.refusal = r.stop_details?.explanation || `declined (${r.stop_details?.category || 'policy'})`
  const u = r.usage || {}, cr = u.cache_read_input_tokens || 0, cw = u.cache_creation_input_tokens || 0
  return { id: r.id, object: 'chat.completion', model: r.model, stop_reason: r.stop_reason, choices: [{ index: 0, message, finish_reason: FINISH[r.stop_reason] || r.stop_reason }],
    usage: { prompt_tokens: (u.input_tokens || 0) + cr + cw, completion_tokens: u.output_tokens || 0, prompt_tokens_details: { cached_tokens: cr, cache_write_tokens: cw }, completion_tokens_details: { reasoning_tokens: 0 } } }
}
// body = an OpenAI-style chat body. Model and effort come from ai-config.json (one switch for everything).
export async function chat(caller, body, opts = {}) {
  const c = cfgAI(); const s = checkBudget(caller)
  const hasImg = JSON.stringify(body.messages || []).includes('"image_url"')
  const task = opts.task || body.task || (hasImg ? 'vision' : body.response_format ? 'json' : 'chat')
  const json = body.response_format?.type === 'json_object' || task === 'json'
  const model = c.models?.[task] || c.default_model, t = c.tasks?.[task] || {}
  const req = { model, max_tokens: Math.max(body.max_tokens || 0, t.max_tokens || 4096), ...toClaude(body, json) }
  if (t.effort) req.output_config = { effort: t.effort }
  // body.cache: cache the stable system prompt + tools, and let the growing conversation tail cache automatically.
  if (body.cache) { req.cache_control = { type: 'ephemeral' }; if (typeof req.system === 'string') req.system = [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] }
  if (c.fallbacks) { req.betas = [c.fallbacks_beta || 'server-side-fallback-2026-07-01']; req.fallbacks = c.fallbacks }
  const ck = (c.cache_tasks || []).includes(task) && !body.tools ? caller + JSON.stringify(req) : null
  if (ck) { const hit = cache.get(ck); if (hit && Date.now() - hit.t < (c.cache_ttl_s || 600) * 1000) return { ...hit.j, _cached: true, _cost: 0 } }
  const api = getClient(c)
  await slot(c.max_concurrent || 2); let r
  try { r = req.betas ? await api.beta.messages.create(req) : await api.messages.create(req) }
  catch (e) { const msg = e instanceof Anthropic.AuthenticationError ? 'Claude API key invalid (secrets\\anthropic.key)' : e instanceof Anthropic.APIError ? `Claude ${e.status ?? 'connection error'}: ${String(e.message).slice(0, 200)}` : e.message
    const err = new Error(msg); err.status = e.status; throw err }
  finally { release() }
  const j = fromClaude(r, json), u = j.usage
  const line = { time: new Date().toISOString(), source: caller, model: r.model, prompt_tokens: u.prompt_tokens, cached_tokens: u.prompt_tokens_details.cached_tokens, cache_write_tokens: u.prompt_tokens_details.cache_write_tokens, completion_tokens: u.completion_tokens, reasoning_tokens: 0, stop: r.stop_reason }
  fs.appendFileSync(LOGF, JSON.stringify(line) + '\r\n')
  const cost = costOf(c, line), after = s.today + cost, day = dayKey(Date.now())
  if (after >= c.caps.daily_usd * (c.caps.warn_pct / 100) && warnedDay !== day) { warnedDay = day; alertFn?.(`AI spend today is $${after.toFixed(2)}, ${Math.round(after / c.caps.daily_usd * 100)}% of the $${c.caps.daily_usd} daily cap.`) }
  if (ck && r.stop_reason !== 'refusal') cache.set(ck, { t: Date.now(), j })
  j._cost = cost; return j
}
