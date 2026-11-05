// Meal widget, hub side: reads the plan and tracker, the /meal command, and the AI tools. Writes go through the widget itself (mealCmd), so its UI and the files never disagree.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as P from '../../shared/paths.mjs'
import { esc, strip, scrub, readJson, runPs, tool, STR } from '../../hub/lib.mjs'
const UW = P.DATA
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
// Drops a command file in data\meal-cmds for the running widget to pick up, then waits for its result file.
// The id has a random part and the write refuses to overwrite: core's assistant runs tool calls in parallel, and two
// calls in the same millisecond used to share one file, so one command was lost and its caller got the other's result.
export async function mealCmd(cmd, text = '') {
  const dir = `${UW}\\meal-cmds`; fs.mkdirSync(dir, { recursive: true })
  const id = `tg${Date.now()}-${randomUUID()}`; fs.writeFileSync(`${dir}\\${id}.cmd.json`, JSON.stringify({ cmd, text }), { flag: 'wx' })
  const rf = `${dir}\\${id}.result.json`, end = Date.now() + 90000
  while (Date.now() < end) { await new Promise(r => setTimeout(r, 700)); if (fs.existsSync(rf)) { try { const o = JSON.parse(fs.readFileSync(rf, 'utf8').replace(/^﻿/, '')); fs.unlinkSync(rf); return { ok: !!o.ok, text: o.ok ? '✅ ' + esc(o.summary || 'Done') : '⚠️ ' + esc(o.err || 'Failed') } } catch {} } }
  try { fs.unlinkSync(`${dir}\\${id}.cmd.json`) } catch {}
  return { ok: false, text: 'Meal widget did not answer. Is it running? Try /restart meal' }
}
const mealRes = r => ({ ok: r.ok, result: strip(r.text) })
export const tools = [
  tool('meal_today', "Meal widget (coach's meal plan): the checklist for the meal day in progress, every food, supplement and medication item with done or not done. Use for \"what have I eaten\", \"what's left today\", \"did I take my meds\".", {}, async () => ({ ok: true, ...mealDay() })),
  tool('meal_plan', 'Meal widget: the whole meal plan (meal groups with foods and amounts, training split, pinned items such as supplements and medication with their schedule).', {}, async () => ({ ok: true, plan: readJson(`${UW}\\meal-plan.json`) })),
  tool('meal_check', 'Meal widget: tick off an item on the meal day in progress ("ate my rice", "had the chicken"). Pass a distinctive part of the item name as it appears in meal_today.', { item: STR('Part of the item name') }, async a => mealRes(await mealCmd('check', a.item)), ['item']),
  tool('meal_edit_plan', 'Meal widget: change the meal plan itself with a plain-language edit ("swap chicken for turkey in meal 3"). Uses AI.', { change: STR('The change to make') }, async a => mealRes(await mealCmd('edit', a.change)), ['change']),
  tool('meal_end_day', 'Meal widget: end the meal day in progress and log it, moving to the next day. Only when Benny asks to end or close out the day.', {}, async () => mealRes(await mealCmd('endday'))),
  tool('meal_ask', "Meal widget AI: analysis of diet adherence over past days (streaks, what gets missed, consistency, trends). Uses AI. For today's checklist use meal_today instead.", { question: STR('The question, in full') }, async a => { const r = await runPs(`${P.WIDGETS}\\meal\\meal-ask.ps1`, [UW, a.question]); return r.ok ? { ok: true, answer: r.text } : { ok: false, error: scrub(r.err) } }, ['question']),
]
export const labels = { meal_today: "Read today's checklist", meal_plan: 'Read the meal plan', meal_check: 'Check off items', meal_edit_plan: 'Edit the meal plan', meal_end_day: 'End the meal day', meal_ask: 'Analyse adherence' }
