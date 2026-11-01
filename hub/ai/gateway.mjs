// WidgetHub AI gateway: one place for the xAI key, models, caps, retries, cache and cost logging.
import fs from 'node:fs'
import * as P from '../../shared/paths.mjs'
const CFG_FILE = P.HUB + '\\ai-config.json', LOGF = P.DATA + '\\xai-usage.jsonl'
export const cfgAI = () => JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, ''))
let alertFn = null; export const setAlert = f => { alertFn = f }
export function costOf(c, l) { const p = c.prices_per_million_usd[l.model] || c.prices_per_million_usd[c.default_model]; if (!p) return 0
  const cached = l.cached_tokens || 0; return ((l.prompt_tokens - cached) * p.input + cached * p.cached_input + (l.completion_tokens + (l.reasoning_tokens || 0)) * p.output) / 1e6 }
const dayKey = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
export function spend() {
  const c = cfgAI(), today = dayKey(Date.now()), month = today.slice(0, 7)
  const r = { today: 0, month: 0, total: 0, calls: 0, todayCalls: 0, byCaller: {}, caps: c.caps, model: c.default_model }
  let txt = ''; try { txt = fs.readFileSync(LOGF, 'utf8') } catch {}
  for (const line of txt.split(/\r?\n/)) { if (!line.trim()) continue
    try { const o = JSON.parse(line.replace(/^\uFEFF/, '')); const x = costOf(c, o), d = dayKey(o.time)
      r.total += x; r.calls++; if (d.slice(0, 7) === month) r.month += x
      if (d === today) { r.today += x; r.todayCalls++; r.byCaller[o.source] = (r.byCaller[o.source] || 0) + x } } catch {} }
  return r
}
export class BudgetError extends Error {}
let inflight = 0, warnedDay = null; const waiters = [], cache = new Map()
async function slot(max) { while (inflight >= max) await new Promise(r => waiters.push(r)); inflight++ }
function release() { inflight--; const w = waiters.shift(); if (w) w() }
const sleep = ms => new Promise(r => setTimeout(r, ms))
export function checkBudget(caller) {
  const c = cfgAI(), s = spend(), k = c.caps
  if (s.today >= k.daily_usd) throw new BudgetError(`Daily AI cap of $${k.daily_usd} reached ($${s.today.toFixed(3)} spent today). Resets at midnight.`)
  if (s.month >= k.monthly_usd) throw new BudgetError(`Monthly AI cap of $${k.monthly_usd} reached.`)
  if (s.total >= k.total_usd) throw new BudgetError(`Total API credit limit of $${k.total_usd} reached.`)
  const pc = c.per_caller_daily_usd?.[caller]; if (pc != null && (s.byCaller[caller] || 0) >= pc) throw new BudgetError(`Daily cap for ${caller} ($${pc}) reached.`)
  return s
}
// body = an xAI chat-completions body. Model is chosen here from ai-config.json (one switch for everything).
export async function chat(caller, body, opts = {}) {
  const c = cfgAI(); const s = checkBudget(caller)
  const hasImg = JSON.stringify(body.messages || []).includes('"image_url"')
  const task = opts.task || body.task || (hasImg ? 'vision' : body.response_format ? 'json' : 'chat'); delete body.task
  body.model = c.models?.[task] || c.default_model
  const t = c.tasks?.[task]; if (t) { if (body.temperature == null && t.temperature != null) body.temperature = t.temperature; if (body.max_tokens == null && t.max_tokens) body.max_tokens = t.max_tokens }
  const ck = (c.cache_tasks || []).includes(task) && !body.tools ? caller + JSON.stringify(body) : null
  if (ck) { const hit = cache.get(ck); if (hit && Date.now() - hit.t < (c.cache_ttl_s || 600) * 1000) return { ...hit.j, _cached: true, _cost: 0 } }
  const key = fs.readFileSync(P.SECRETS + '\\xai.key', 'utf8').trim()
  await slot(c.max_concurrent || 2); let r, j
  try {
    for (let i = 0; i < 4; i++) {
      try { r = await fetch('https://api.x.ai/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout((c.timeout_s || 120) * 1000) })
        j = await r.json().catch(() => ({}))
        if ((r.status === 429 || r.status >= 500) && i < 3) { await sleep(1000 * 2 ** i); continue }
        break
      } catch (e) { if (i < 3) { await sleep(1000 * 2 ** i); continue } throw e }
    }
  } finally { release() }
  if (!r.ok) { const e = new Error('xAI ' + r.status + ': ' + JSON.stringify(j.error || j).slice(0, 200)); e.status = r.status; throw e }
  const u = j.usage || {}
  const line = { time: new Date().toISOString(), source: caller, model: body.model, prompt_tokens: u.prompt_tokens | 0, cached_tokens: u.prompt_tokens_details?.cached_tokens | 0, completion_tokens: u.completion_tokens | 0, reasoning_tokens: u.completion_tokens_details?.reasoning_tokens | 0 }
  fs.appendFileSync(LOGF, JSON.stringify(line) + '\r\n')
  const cost = costOf(c, line), after = s.today + cost, day = dayKey(Date.now())
  if (after >= c.caps.daily_usd * (c.caps.warn_pct / 100) && warnedDay !== day) { warnedDay = day; alertFn?.(`AI spend today is $${after.toFixed(2)}, ${Math.round(after / c.caps.daily_usd * 100)}% of the $${c.caps.daily_usd} daily cap.`) }
  if (ck) cache.set(ck, { t: Date.now(), j })
  j._cost = cost; return j
}