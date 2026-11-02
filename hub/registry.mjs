// Widget registry: every widgets\<key>\widget.json, plus the AI tools in that folder's tools.mjs. The hub builds its widget table,
// the bot's tools and prompt groups, the Bot tab's labels and the AI caller tokens from here. `node hub\check-widgets.mjs` checks each widget.
import fs from 'node:fs'; import path from 'node:path'
import * as P from '../shared/paths.mjs'
import { PS, NODE } from './lib.mjs'
const psArgs = f => ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', f]
// The folder name is the widget's key (pipe name, layout key, API name); order sets where it shows in lists and the prompt.
export const MANIFESTS = fs.readdirSync(P.WIDGETS, { withFileTypes: true })
  .filter(d => d.isDirectory() && fs.existsSync(path.join(P.WIDGETS, d.name, 'widget.json')))
  .map(d => ({ key: d.name, ...JSON.parse(fs.readFileSync(path.join(P.WIDGETS, d.name, 'widget.json'), 'utf8').replace(/^﻿/, '')) }))
  .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
// match finds the running process by its command line, so it must stay unique to this script.
const proc = (k, name, entry, extra) => { const script = `${P.WIDGETS}\\${k}\\${entry}`, node = entry.endsWith('.mjs')
  return { name, script, exe: node ? NODE : PS, args: node ? [script] : psArgs(script), match: `widgets\\${k}\\${entry}`, ...extra } }
// Widgets first, then their daemons (helper servers with no window, such as the Ring server).
export const WIDGETS = Object.fromEntries([
  ...MANIFESTS.map(m => [m.key, proc(m.key, m.name, m.entry)]),
  ...MANIFESTS.flatMap(m => (m.daemons || []).map(d => [d.key, proc(m.key, d.name, d.entry, { daemon: true })])),
])
// Widget keys come from URLs, Telegram and AI tool calls: only WIDGETS' own keys count, so "constructor" or "__proto__" is no widget.
export const isWidget = k => typeof k === 'string' && Object.hasOwn(WIDGETS, k)
// Imported relative to this file (not P.WIDGETS), so bot.mjs's own imports of a widget's tools.mjs get the same module.
const mods = Object.fromEntries(await Promise.all(MANIFESTS.map(async m =>
  [m.key, fs.existsSync(path.join(P.WIDGETS, m.key, 'tools.mjs')) ? await import(new URL(`../widgets/${m.key}/tools.mjs`, import.meta.url)) : {}])))
export const TOOLS = MANIFESTS.flatMap(m => mods[m.key].tools || [])
export const GROUPS = MANIFESTS.filter(m => mods[m.key].tools?.length).map(m => ({ key: m.key, name: m.name, about: m.about, tools: mods[m.key].tools.map(t => t.def.name) }))
export const LABELS = Object.assign({}, ...MANIFESTS.map(m => mods[m.key].labels || {}))
// Hub token names the widgets' scripts use (Invoke-AiChat '<caller>', or a GET with that token).
export const CALLERS = MANIFESTS.flatMap(m => m.callers || [])
