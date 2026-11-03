// WidgetButler main program: Telegram bot + supervisor + show/hide + AI gateway + actions + control panel, all on 127.0.0.1.
import fs from 'node:fs'; import crypto from 'node:crypto'; import { spawn, execFile } from 'node:child_process'
import * as P from '../shared/paths.mjs'
import * as bot from './bot.mjs'
import * as sup from './supervisor.mjs'
import * as gw from './ai/gateway.mjs'
import { describe, runAction, ACTIONS } from './actions.mjs'
import * as R from './rules.mjs'
import * as reg from './registry.mjs'
const TOK_FILE = P.SECRETS + '\\hub-tokens.json'
// The hub's own callers, then each widget's (the "callers" in its widget.json). A new one gets a token on the next hub start.
const CALLERS = ['tray', 'panel', 'cli', 'telegram', ...reg.CALLERS]
// Only these callers may change the bot's settings (its rules are instructions to the AI); widget tokens can read them.
const ADMIN = ['panel', 'cli', 'tray']
// Requests must name the hub by its local address, so a web page that rebinds its DNS name to 127.0.0.1 can't read the panel (and its token).
const HOSTS = ['127.0.0.1:8766', 'localhost:8766']
let tokens = {}; try { tokens = JSON.parse(fs.readFileSync(TOK_FILE, 'utf8')) } catch {}
let changed = false; for (const c of CALLERS) if (!tokens[c]) { tokens[c] = crypto.randomBytes(24).toString('hex'); changed = true }
if (changed) fs.writeFileSync(TOK_FILE, JSON.stringify(tokens, null, 2))
// A Map, not an object: "constructor" or "__proto__" as a token must not find a caller.
const byToken = new Map(Object.entries(tokens).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [v, k]))
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
const readBody = (req, max = 40e6) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(new Error('too big')); req.destroy() } else ch.push(d) }); req.on('end', () => ok(Buffer.concat(ch).toString('utf8'))); req.on('error', no) })
const PANEL = fs.readFileSync(P.HUB + '\\panel\\index.html', 'utf8')
// What the Bot tab shows: the settings, the built-in rules, each widget's tools with on/off, and the exact system prompt.
function botView() { const s = R.get()
  return { settings: s, core: R.coreRules(s), system: R.buildSystem(bot.GROUPS, s), poller: bot.pollerOn(),
    groups: bot.GROUPS.map(g => ({ key: g.key, name: g.name, about: g.about, tools: g.tools.map(n => ({ name: n, label: bot.LABELS[n] || n.replace(/_/g, ' '), description: ACTIONS[n]?.def.description || '', on: R.toolOn(n, s) })) })) } }
function api(req, res) {
  (async () => {
    const u = new URL(req.url, 'http://x'), seg = u.pathname.split('/').filter(Boolean)
    if (!HOSTS.includes(String(req.headers.host || '').toLowerCase())) return json(res, 403, { error: 'bad host' })
    // The panel carries no token: the tray's hub window injects it (window.__HUB_TOKEN__), so this page is safe to serve without auth.
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PANEL) }
    // telegramPoller: whether this hub polls Telegram; the new core polls only once it says false (ADR-0011).
    if (u.pathname === '/api/health') return json(res, 200, { ok: true, pid: process.pid, uptime: process.uptime(), telegramPoller: bot.pollerOn() })
    const caller = byToken.get((req.headers.authorization || '').replace(/^Bearer\s+/i, ''))
    if (!caller) return json(res, 401, { error: 'bad token' })
    if (req.method === 'POST' && u.pathname.startsWith('/alert')) {
      let b; try { b = await readBody(req, 8000) } catch { return }
      bot.log('alert from', caller, 'len', b.length); const [code, text] = await bot.postAlert(b); res.writeHead(code); return res.end(text) }
    // The new core polls Telegram after the cutover and hands over each update it doesn't own (v0.1's commands and
    // buttons); it has already answered the button press. Same queue and chat check as a polled update.
    if (req.method === 'POST' && u.pathname === '/api/telegram/update') {
      if (!ADMIN.includes(caller)) return json(res, 403, { error: 'not allowed' })
      let b; try { b = JSON.parse(await readBody(req, 64000)) } catch { return json(res, 400, { error: 'bad json' }) }
      if (!b || typeof b !== 'object' || !Number.isInteger(b.update_id) || !(b.message || b.callback_query)) return json(res, 400, { error: 'expected one Telegram update' })
      const accepted = await bot.handleUpdate(b, { fromCore: true }); bot.log('telegram update from', caller, accepted ? 'queued' : 'ignored')
      return json(res, 202, { ok: true, accepted })
    }
    if (req.method === 'GET' && u.pathname === '/api/widgets') return json(res, 200, await sup.list())
    if (req.method === 'POST' && seg[0] === 'api' && seg[1] === 'widgets' && seg[2] && seg[3]) {
      const k = seg[2], a = seg[3]
      if (k !== 'all' && !bot.isWidget(k)) return json(res, 404, { error: 'unknown widget' })
      if (['show', 'hide', 'toggle', 'reload'].includes(a)) return json(res, 200, await sup.setVisible(k, a))
      if (a === 'start') return json(res, 200, await sup.start(k))
      if (a === 'stop') return json(res, 200, await sup.stop(k))
      if (a === 'restart') { if (k === 'all') { const out = {}; for (const x of Object.keys(bot.WIDGETS)) out[x] = (await bot.hRestart(x)).text; return json(res, 200, { ok: true, out }) }
        delete sup.state.stopped[k]; sup.saveState(); return json(res, 200, { ok: true, text: (await bot.hRestart(k)).text }) }
      return json(res, 404, { error: 'unknown action' })
    }
    if (req.method === 'POST' && u.pathname === '/ai/chat') {
      let body; try { body = JSON.parse(await readBody(req)) } catch (e) { return json(res, 400, { error: { message: 'bad json' } }) }
      try { return json(res, 200, await gw.chat(caller, body)) }
      catch (e) { return json(res, e instanceof gw.BudgetError ? 429 : 502, { error: { message: e.message, budget: e instanceof gw.BudgetError } }) }
    }
    if (req.method === 'GET' && u.pathname === '/ai/usage') { const s = gw.spend(); return json(res, 200, s) }
    if (req.method === 'GET' && u.pathname === '/api/bot') return json(res, 200, botView())
    if (req.method === 'PUT' && u.pathname === '/api/bot') {
      if (!ADMIN.includes(caller)) return json(res, 403, { error: 'not allowed' })
      let b; try { b = JSON.parse(await readBody(req, 2e5)) } catch { return json(res, 400, { error: 'bad json' }) }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return json(res, 400, { error: 'expected an object' })
      R.save(b); bot.log('bot settings saved by', caller); return json(res, 200, botView())
    }
    if (req.method === 'GET' && u.pathname === '/api/actions') return json(res, 200, describe())
    if (req.method === 'POST' && seg[0] === 'api' && seg[1] === 'actions' && seg[2]) {
      if (seg[2] === 'bot_rules' && !ADMIN.includes(caller)) return json(res, 403, { error: 'not allowed' })
      let a = {}; try { a = JSON.parse((await readBody(req, 1e5)) || '{}') } catch {}; return json(res, 200, await runAction(seg[2], a)) }
    json(res, 404, { error: 'not found' })
  })().catch(e => { bot.log('api err', e.message); try { json(res, 500, { error: e.message }) } catch {} })
  return true
}
// Telegram /show and /hide, and hub-aware restarts/alerts
bot.hooks.vis = async (cmd, arg) => { const k = (arg || 'all').toLowerCase(); const r = await sup.setVisible(k, cmd); return { text: r.ok ? `${cmd === 'show' ? '👁' : '🙈'} ${Object.entries(r.visible).map(([n, v]) => `${n}: ${v ? 'visible' : 'hidden'}`).join(', ')}` : '⚠️ ' + (r.error || JSON.stringify(r.visible)) } }
bot.hooks.afterRestart = k => sup.afterRestart(k)
bot.hooks.isStopped = k => !!sup.state.stopped[k]
gw.setAlert(t => bot.alert(t))
bot.log('hub starting'); bot.startBot(api); sup.startSupervisor()
// tray app (C#) - start it if built and not running
const TRAY = P.HUB + '\\tray\\bin\\WidgetButlerTray.exe'
function ensureTray() { if (!fs.existsSync(TRAY)) return
  execFile('tasklist', ['/FI', 'IMAGENAME eq WidgetButlerTray.exe', '/NH'], { windowsHide: true }, (e, o) => { if (!/WidgetButlerTray\.exe/i.test(o || '')) { const c = spawn(TRAY, [], { detached: true, stdio: 'ignore' }); c.unref(); bot.log('tray launched') } }) }
setTimeout(ensureTray, 2000); setInterval(ensureTray, 60000)