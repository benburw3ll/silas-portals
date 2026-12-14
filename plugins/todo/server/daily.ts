// The portal master's daily line (ADR-0025): deterministic, from To-do's own tables, no AI. The
// tasks done first (the list is the point), then the day's timed blocks, their minutes and the
// areas most worked: "3 done · 5 timed blocks, 1 h 40 min: Home, Admin". Then the Daily items
// ticked on that Daily day, done only (#1473): "Daily: 3 done." Null for a day with none.
import { MAX_DAILY_LINE_CHARS, type PluginContext } from '@silas/sdk'
import { blockMinutes } from './board.ts'
import { dailyDoneCount } from './daily-list.ts'
import { allAreas, doneCount, sessionsOn } from './store.ts'
import { duration } from './time.ts'

/** The most area names the line gives. */
const MAX_NAMES = 3

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const work = (await sessionsOn(ctx, day)).filter((s) => s.kind === 'work')
  const done = await doneCount(ctx, day)
  const ticked = await dailyDoneCount(ctx, day)
  const dailyText = ticked === 0 ? '' : `Daily: ${String(ticked)} done.`
  if (work.length === 0 && done === 0) return dailyText === '' ? null : dailyText
  const withDaily = (line: string) => (dailyText === '' ? line : `${line}. ${dailyText}`)
  const now = ctx.now()
  const byArea = new Map<string | null, number>()
  let total = 0
  for (const s of work) {
    const m = blockMinutes(s, now)
    total += m
    byArea.set(s.areaId, (byArea.get(s.areaId) ?? 0) + m)
  }
  const areas = new Map((await allAreas(ctx)).map((a) => [a.id, a.name]))
  const names = [...byArea.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => (id === null ? 'No category' : (areas.get(id) ?? null)))
    .filter((n): n is string => n !== null)
    .slice(0, MAX_NAMES)
  const doneText = done === 0 ? '' : `${String(done)} done · `
  if (work.length === 0) return withDaily(`${String(done)} done`)
  const blocks = `${doneText}${String(work.length)} timed ${work.length === 1 ? 'block' : 'blocks'}, ${duration(total)}`
  // Long area names give way first, so the line keeps to its limit.
  for (let n = names.length; n >= 0; n--) {
    const list = n === 0 ? '' : `: ${names.slice(0, n).join(', ')}`
    const line = withDaily(`${blocks}${list}`)
    if (line.length <= MAX_DAILY_LINE_CHARS) return line
  }
  return withDaily(blocks).slice(0, MAX_DAILY_LINE_CHARS)
}
