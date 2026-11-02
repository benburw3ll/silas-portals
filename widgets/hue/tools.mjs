// Hue widget, hub side: the bridge API, the /hue Telegram command and the AI tools. hue() is also used by the on-for alerts in hub\bot.mjs.
import fs from 'node:fs'
import * as P from '../../shared/paths.mjs'
import { esc, scrub, runPs, tool, STR } from '../../hub/lib.mjs'
export function hueCfg() { return JSON.parse(fs.readFileSync(`${P.SECRETS}\\hue.json`, 'utf8').replace(/^﻿/, '')) }
export async function hue(p, method = 'GET', body) { const c = hueCfg(); const r = await fetch(`http://${c.bridge}/api/${c.username}${p}`, { method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(6000) }); return r.json() }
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
  const c = hueCfg(), r = await runPs(`${P.WIDGETS}\\hue\\hue-ai.ps1`, [`http://${c.bridge}/api/${c.username}`, description])
  return r.ok ? { ok: r.n > 0, result: r.summary, lights_changed: r.n, skipped_unreachable: r.skipped, ...(r.n > 0 ? {} : { error: 'No reachable lights were changed' }) } : { ok: false, error: scrub(r.err) }
}
export const tools = [
  tool('hue_status', 'Hue widget (smart lights): which rooms and lights are on, brightness, reachability, and scene names. Use it for questions about the lights.', {}, hueStatus),
  tool('hue_set', 'Hue widget (smart lights): turn a room, zone or single light on/off, set brightness in percent, or apply a named scene. Use for "turn off the lights", "bedroom to 30%", "kitchen on". Use target "all" when no room is named. Returns the state re-read from the bridge.', { target: STR('Room, zone or light name (e.g. "Living room", "Office"), or "all"'), power: { type: 'string', enum: ['on', 'off'] }, brightness: { type: 'number', description: 'Brightness 1-100 percent' }, scene: STR('Scene name') }, hueSet, ['target']),
  tool('hue_mood', 'Hue widget AI (smart lights): set colors or a vibe from a free description, e.g. "cozy movie night", "make the living room blue", "sunset colors". Use hue_set instead for plain on/off, brightness or a named scene.', { description: STR('What the lights should look like, including the room if one was named') }, hueMood, ['description']),
]
// Short names for the Bot tab's switches.
export const labels = { hue_status: 'See lights and scenes', hue_set: 'Turn lights on/off, dim, scenes', hue_mood: 'Set colors from a description' }
