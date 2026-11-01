// WidgetHub supervisor: launches widgets hidden, restarts crashed ones with backoff, show/hide over named pipes.
import fs from 'node:fs'; import path from 'node:path'; import net from 'node:net'; import { spawn } from 'node:child_process'
import * as P from '../shared/paths.mjs'
import { WIDGETS, widgetStates, restarting, alert, log } from './bot.mjs'
const STATE = P.DATA + '\\hub-state.json'
export const state = (() => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')) } catch { return {} } })()
state.hidden ||= {}; state.stopped ||= {}
export const saveState = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2))
export const hasIpc = k => k !== 'ringserver'
export function pipe(name, cmd, timeout = 3500) {
  return new Promise(res => {
    let buf = '', done = false; const fin = v => { if (!done) { done = true; try { s.destroy() } catch {}; res(v) } }
    const s = net.connect('\\\\.\\pipe\\widgethub-' + name, () => s.write(cmd + '\n'))
    s.on('data', d => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) { try { fin(JSON.parse(buf.slice(0, i))) } catch { fin(null) } } })
    s.on('error', () => fin(null)); setTimeout(() => fin(null), timeout)
  })
}
export async function list() {
  const st = await widgetStates()
  return Promise.all(Object.entries(WIDGETS).map(async ([k, w]) => {
    const running = st[k].length > 0; let visible = null
    if (running && hasIpc(k)) { const p = await pipe(k, 'ping', 1500); visible = p ? p.visible : null }
    return { key: k, name: w.name, running, pids: st[k], visible, ipc: hasIpc(k), stopped: !!state.stopped[k], hiddenPref: !!state.hidden[k] }
  }))
}
export async function setVisible(key, cmd) {
  const keys = key === 'all' ? Object.keys(WIDGETS).filter(hasIpc) : [key]
  if (!keys.every(k => WIDGETS[k] && hasIpc(k))) return { ok: false, error: `Unknown or non-visual widget "${key}"` }
  if (key === 'all' && cmd === 'toggle') { const l = await list(); cmd = l.some(x => x.ipc && x.running && x.visible) ? 'hide' : 'show' }
  const out = {}
  for (const k of keys) { const c = cmd
    const r = await pipe(k, c); out[k] = r ? r.visible : 'no response'
    if (r && c !== 'reload') state.hidden[k] = !r.visible }
  saveState(); return { ok: Object.values(out).every(v => v !== 'no response'), visible: out }
}
async function applyHidden(k) {
  if (!state.hidden[k] || !hasIpc(k)) return
  for (let i = 0; i < 30; i++) { const r = await pipe(k, 'hide', 1500); if (r) return; await new Promise(z => setTimeout(z, 1500)) }
}
export function launch(k) { const w = WIDGETS[k]
  // Launch via the archived Startup shortcut through explorer (same as a login start). A detached node spawn gives PowerShell no console and some widgets exit at once.
  const lnk = path.join(P.ROOT, 'archive', 'startup', w.lnk)
  const c = fs.existsSync(lnk) ? spawn('C:\\Windows\\explorer.exe', [lnk], { detached: true, stdio: 'ignore' }) : spawn(w.exe, w.args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(w.script) }); c.unref(); log('supervisor launched', k); applyHidden(k) }
export async function start(k) { if (!WIDGETS[k]) return { ok: false, error: 'unknown widget' }; delete state.stopped[k]; saveState()
  if ((await widgetStates())[k].length) return { ok: true, already: true }; launch(k); await new Promise(z => setTimeout(z, 5000)); return { ok: (await widgetStates())[k].length > 0 } }
export async function stop(k) { if (!WIDGETS[k]) return { ok: false, error: 'unknown widget' }; state.stopped[k] = true; saveState()
  for (const p of (await widgetStates())[k]) { try { process.kill(p) } catch {} }; await new Promise(z => setTimeout(z, 1500)); return { ok: (await widgetStates())[k].length === 0 } }
export const afterRestart = k => applyHidden(k)
const crashes = {}, nextTry = {}
export async function superviseTick() {
  let st; try { st = await widgetStates() } catch (e) { return log('supervise', e.message) }
  for (const k of Object.keys(WIDGETS)) {
    if (st[k].length || state.stopped[k] || restarting.has(k)) continue
    const now = Date.now(); if (nextTry[k] && now < nextTry[k]) continue
    crashes[k] = (crashes[k] || []).filter(t => now - t < 600e3); crashes[k].push(now)
    if (crashes[k].length > 5) { if (!state.stopped[k]) { state.stopped[k] = true; saveState(); alert(`${WIDGETS[k].name} keeps crashing; supervisor gave up. Start it again from the tray.`) } continue }
    const n = crashes[k].length; nextTry[k] = now + [5, 30, 120, 300, 300][Math.min(n - 1, 4)] * 1000
    launch(k)
  }
}
export function startSupervisor() { superviseTick(); setInterval(superviseTick, 15000)
  setTimeout(async () => { for (const k of Object.keys(state.hidden)) if (state.hidden[k]) applyHidden(k) }, 3000) }