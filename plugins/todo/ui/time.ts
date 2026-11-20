// Times and words for the timer and the list: pure, so the body, the console card and the tests
// share them. The countdown is always recomputed from the block's endsAt, never counted down.
import type { Area, Board, Session, Settings, Task, TrailBlock } from '../contract.ts'
import type { z } from 'zod'

const pad = (n: number) => String(n).padStart(2, '0')

/** "14:59", or "1:02:03" from an hour: a whole number of seconds, never below zero. */
export function clockFace(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return h > 0 ? `${String(h)}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`
}

/** Where a block stands at `now`: the seconds left (rounded up, so a new block reads 15:00), or over. */
export function blockTime(
  session: Pick<Session, 'startedAt' | 'endsAt'>,
  now: number,
): { left: number; over: number; fraction: number } {
  const start = Date.parse(session.startedAt)
  const end = Date.parse(session.endsAt)
  const ms = end - now
  const span = Math.max(1, end - start)
  return {
    left: ms > 0 ? Math.ceil(ms / 1000) : 0,
    over: ms > 0 ? 0 : Math.floor(-ms / 1000),
    fraction: Math.min(1, Math.max(0, (now - start) / span)),
  }
}

/** "14:35": a time of day on the 24-hour clock, in the owner's zone (the screen's until it loads). */
export function timeOfDay(iso: string, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(Date.parse(iso))
}

/** A task's block: its own, else its area's, else the owner's default. */
export function blockMinutes(
  task: Pick<Task, 'minutes' | 'areaId'>,
  areas: readonly Area[],
  settings: Pick<Settings, 'blockMinutes'>,
): number {
  if (task.minutes !== null) return task.minutes
  const area = task.areaId === null ? undefined : areas.find((a) => a.id === task.areaId)
  return area?.minutes ?? settings.blockMinutes
}

/** "40 min", "1 h 40 min", "2 h". */
export function durationWords(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m < 60) return `${String(m)} min`
  const h = Math.floor(m / 60)
  return m % 60 === 0 ? `${String(h)} h` : `${String(h)} h ${String(m % 60)} min`
}

/** "1 block", "5 blocks". */
export const blocksWord = (n: number) => (n === 1 ? '1 block' : `${String(n)} blocks`)

/** The day `days` after a "YYYY-MM-DD" day. */
export const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/** "Tue" for a day within the week ahead, else "3 Dec": when a resting task comes back. */
export function dayWord(day: string, today: string): string {
  const days = Math.round(
    (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  )
  const at = Date.parse(`${day}T00:00:00Z`)
  if (days === 1) return 'tomorrow'
  return new Intl.DateTimeFormat(
    undefined,
    days > 1 && days < 7
      ? { weekday: 'short', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', timeZone: 'UTC' },
  ).format(at)
}

/** Whether a task rests out of the rotation today. */
export const isResting = (task: Pick<Task, 'notBefore'>, today: string) =>
  task.notBefore !== null && task.notBefore > today

type Block = z.infer<typeof TrailBlock>

/** Work blocks on today's trail (a break isn't one). */
export const workBlocks = (blocks: readonly Block[]) => blocks.filter((b) => b.kind === 'work')

/** The rotation's picks as tasks, best first, without the one that runs now. */
export function picksOf(b: Board): Task[] {
  const byId = new Map(b.tasks.map((t) => [t.id, t]))
  const running = b.running?.taskId ?? null
  return b.next
    .filter((id) => id !== running)
    .map((id) => byId.get(id))
    .filter((t): t is Task => t?.status === 'open')
}

/** A word for how a block ended: never a failure. */
export const OUTCOME_WORD: Record<NonNullable<Block['outcome']> | 'running', string> = {
  done: 'done',
  switched: 'moved on',
  stopped: 'stopped',
  ranLong: 'ran long',
  running: 'running',
}
