// Gratitude widget, hub side: same markdown + CSV format and mirrors as SaveEntry in gratitude-widget.ps1, then tells the widget to reload.
import fs from 'node:fs'; import path from 'node:path'
import * as P from '../../shared/paths.mjs'
import { hooks, log, rd, csvRows, isDay, isoLocal, dayCT, addDays, atomicWrite, oneDrive, tool, DAY, STR, CT } from '../../hub/lib.mjs'
export const PATHS = { gratitude: `${P.DOCS}\\Gratitude`, gratitudeMirrors: [`${P.DATA}\\gratitude-backup`, ...oneDrive('Gratitude')], reflection: `${P.DATA}\\reflection-cache.json` }
const grDay = (txt, key) => { const r = {}; let inn = false
  for (const l of (txt || '').split(/\r?\n/)) { if (l.startsWith('## ')) { inn = l.startsWith('## ' + key); continue }; const m = inn && /^([123])\. (\(correction\) )?(.*)$/.exec(l); if (m) r[m[1]] = m[3] }
  return r }
export async function gratitudeAdd({ text, number }) {
  text = String(text || '').replace(/[\r\n]+/g, ' ').trim(); if (!text) return { ok: false, error: 'Empty entry' }
  const now = new Date(), key = dayCT(now), yr = key.slice(0, 4), dow = now.toLocaleDateString('en-US', { timeZone: CT, weekday: 'short' })
  const md = path.join(PATHS.gratitude, `gratitude-${yr}.md`), csv = path.join(PATHS.gratitude, 'gratitude-all.csv'), old = rd(md), have = grDay(old, key)
  const n = number != null ? Number(number) : [1, 2, 3].find(i => !have[i])
  if (!n) return { ok: false, error: 'Today already has all 3 gratitude entries. Pass number 1-3 to replace one.', today: have }
  if (![1, 2, 3].includes(n)) return { ok: false, error: 'number must be 1, 2 or 3' }
  const corr = have[n] ? '(correction) ' : '', hdr = `## ${key} ${dow}`, lastHdr = (old || '').split(/\r?\n/).filter(l => l.startsWith('## ')).pop()
  let body = old == null ? `# Gratitude ${yr}\n` : ''; if (lastHdr !== hdr) body += `\n${hdr}\n\n`
  atomicWrite(md, (old || '') + body + `${n}. ${corr}${text}\n`)
  atomicWrite(csv, (rd(csv) ?? 'date,number,text,saved_at\n') + `${key},${n},"${(corr + text).replace(/"/g, '""')}",${isoLocal(now)}\n`)
  for (const m of PATHS.gratitudeMirrors) for (const f of [md, csv]) { try { atomicWrite(path.join(m, path.basename(f)), fs.readFileSync(f)) } catch (e) { log('gratitude mirror', m, e.message) } }
  await hooks.reload?.('gratitude')
  return { ok: true, saved: { date: key, number: n, text }, ...(corr ? { replaced: have[n] } : {}) }
}
export function gratitudeEntries({ from, to } = {}) {
  const t = isDay(to) ? to : dayCT(), f = isDay(from) ? from : addDays(t, -14), by = new Map()
  for (const [d, n, txt] of csvRows(rd(path.join(PATHS.gratitude, 'gratitude-all.csv')) || '').slice(1)) if (isDay(d) && d >= f && d <= t) by.set(d + '|' + n, { date: d, number: +n, text: String(txt).replace(/^\(correction\) /, '') })
  let refl = null; try { const r = JSON.parse(rd(PATHS.reflection)); refl = { date: r.date, ...r.reflection } } catch {}
  return { ok: true, range: { from: f, to: t }, entries: [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number), latest_reflection: refl }
}
export const tools = [
  tool('gratitude_entries', 'Gratitude widget (journal): gratitude entries for a date range (default the last 14 days) plus the latest AI reflection.', { from: DAY('First day'), to: DAY('Last day') }, gratitudeEntries),
  tool('gratitude_add', "Gratitude widget: save a gratitude journal entry for today (\"grateful for ...\", \"add to my gratitude ...\"). Up to 3 per day; it fills the next free slot. Pass number 1-3 only to replace that slot. Save his words as he said them, lightly cleaned up.", { text: STR('The entry'), number: { type: 'number', enum: [1, 2, 3] } }, gratitudeAdd, ['text']),
]
export const labels = { gratitude_entries: 'Read entries', gratitude_add: 'Add an entry' }
