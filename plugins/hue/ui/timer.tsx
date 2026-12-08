// A room's own timer in the widget (#1240): in an opened room, "Turns off after" and the warning
// before it, sent with hue.setRoomTimer when the owner changes one; the row's state line ends
// "off in 12m" while it counts, or "kept on" once Keep on was pressed. Zones have none: a light
// sits in one room but many zones, so a zone's timer would fight its rooms'.
import { useAction } from '@silas/sdk/react'
import { Num } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import { dashboard, setRoomTimer, type Room } from '../contract.ts'
import { muted, warn } from './shared.tsx'

const AFTER: readonly (readonly [number, string])[] = [
  [15, '15 min'],
  [30, '30 min'],
  [45, '45 min'],
  [60, '1 h'],
  [90, '1 h 30'],
  [120, '2 h'],
  [180, '3 h'],
]

const WARN: readonly (readonly [number, string])[] = [
  [0, 'No warning'],
  [5, 'Warn 5 min before'],
  [10, 'Warn 10 min before'],
  [15, 'Warn 15 min before'],
]

const select: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--wb-control-radius)',
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 12,
}

/** The end of a timed room's state line: " · off in 12m", " · kept on", or nothing. */
/**
 * The warning to send with a new length, so changing the length never brings back a warning the
 * owner turned off: "No warning" stays off, a warning that still fits stays, and one that no
 * longer fits is left for the action to pick.
 */
export function keptWarning(
  t: { warnMinutes: number } | null | undefined,
  minutes: number,
): { warnMinutes?: number } {
  if (t === null || t === undefined) return {}
  return t.warnMinutes === 0 || t.warnMinutes < minutes ? { warnMinutes: t.warnMinutes } : {}
}

export function timerNote(r: Room, now: Date): ReactNode {
  if (r.timer === null || !r.anyOn) return null
  if (r.timer.kept) return ' · kept on'
  if (r.timer.offAt === null) return null
  const mins = Math.max(1, Math.ceil((Date.parse(r.timer.offAt) - now.getTime()) / 60_000))
  return (
    <>
      {' · off in '}
      <Num>
        {mins >= 60
          ? `${String(Math.floor(mins / 60))}h ${String(mins % 60)}m`
          : `${String(mins)}m`}
      </Num>
    </>
  )
}

/** The opened room's timer: Never or so many minutes, and the warning before it. */
export function RoomTimerControl({ room }: { room: Room }) {
  const save = useAction(setRoomTimer, { invalidates: [dashboard] })
  if (room.type !== 'Room') return null
  const t = room.timer
  // A length the menu doesn't list (set by Silas, say) still shows as itself.
  const after =
    t === null || AFTER.some(([m]) => m === t.offAfterMinutes)
      ? AFTER
      : [...AFTER, [t.offAfterMinutes, `${String(t.offAfterMinutes)} min`] as const]
  const warns = WARN.filter(([m]) => t === null || m < t.offAfterMinutes)
  return (
    <>
      <div style={{ ...muted, fontWeight: 600, margin: '10px 2px 4px' }}>TURNS OFF AFTER</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <select
          aria-label={`${room.name} turns off after`}
          value={t === null ? '' : String(t.offAfterMinutes)}
          disabled={save.isPending}
          onChange={(e) => {
            const v = e.currentTarget.value
            save.mutate(
              v === ''
                ? { room: room.id, offAfterMinutes: null }
                : { room: room.id, offAfterMinutes: Number(v), ...keptWarning(t, Number(v)) },
            )
          }}
          style={select}
        >
          <option value="">Never</option>
          {after.map(([m, words]) => (
            <option key={m} value={String(m)}>
              {words}
            </option>
          ))}
        </select>
        {t !== null && (
          <select
            aria-label={`${room.name} warning`}
            value={String(t.warnMinutes)}
            disabled={save.isPending}
            onChange={(e) => {
              save.mutate({
                room: room.id,
                offAfterMinutes: t.offAfterMinutes,
                warnMinutes: Number(e.currentTarget.value),
              })
            }}
            style={select}
          >
            {(warns.some(([m]) => m === t.warnMinutes)
              ? warns
              : [...warns, [t.warnMinutes, `Warn ${String(t.warnMinutes)} min before`] as const]
            ).map(([m, words]) => (
              <option key={m} value={String(m)}>
                {words}
              </option>
            ))}
          </select>
        )}
      </div>
      {save.error !== null && (
        <p role="alert" style={{ ...warn, margin: '4px 2px 0' }}>
          {save.error.message}
        </p>
      )}
    </>
  )
}
