// Weight widget, hub side: reads and writes the same CSV and mirrors as the storage section of weight-widget.ps1, then tells the widget to reload.
import path from 'node:path'
import * as P from '../../shared/paths.mjs'
import { hooks, log, rd, csvRows, isDay, isoLocal, dayLocal, addDays, atomicWrite, oneDrive, tool, DAY } from '../../hub/lib.mjs'
export const PATHS = { weight: `${P.DOCS}\\Weight\\weight-log.csv`, weightMirrors: [`${P.DATA}\\weight-backup`, ...oneDrive('Weight')] }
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
export const tools = [
  tool('weight_history', 'Weight widget (daily scale weigh-ins, lbs): entries and stats (start, end, change, min, max, average) for a date range; defaults to the last 30 days. Use for any question about body weight, trend or progress.', { from: DAY('First day, inclusive'), to: DAY('Last day, inclusive; default today') }, weightHistory),
  tool('weight_log', 'Weight widget: record a weigh-in in lbs ("weighed 182.4 this morning", "log 181"). Defaults to today; an existing entry for that date is replaced and its old value returned.', { lbs: { type: 'number' }, date: DAY('Day of the weigh-in, default today') }, weightLog, ['lbs']),
]
export const labels = { weight_history: 'Read weigh-ins', weight_log: 'Log a weigh-in' }
