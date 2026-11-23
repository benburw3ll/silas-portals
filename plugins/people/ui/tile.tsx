// The Coming up tile (the `coming` card view, ADR-0032): drawn in a 288 by 80 slot under the
// portal's name, about 258 by 43 for this. The next three birthdays, one line each: the day in the
// number face ("Today", "Sat 29 Nov"), the name and the days to it. A press anywhere opens the
// body under the slot. The owner picks it in the hub; it fills no slot by default.
import { useConnection } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT, useSlotCard } from '@silas/ui'
import type { CSSProperties } from 'react'
import { NO_BIRTHDAYS, tileRows, YEAR_DAYS } from '../glance.ts'
import { ellipsis, muted, number, useComing, useFocusRing } from './pieces.tsx'

const press: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  display: 'grid',
  gap: 0,
  width: '100%',
  minWidth: 0,
  borderRadius: 6,
}
const line: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '78px minmax(0, 1fr) auto',
  columnGap: 8,
  alignItems: 'baseline',
  fontSize: 12,
  lineHeight: '14px',
  minWidth: 0,
}

export function ComingTile() {
  const q = useComing(YEAR_DAYS)
  const offline = useConnection() === 'offline'
  const { expand } = useSlotCard()
  const ring = useFocusRing()
  const data = q.data
  const rows = data === undefined ? [] : tileRows(data.birthdays)
  const words =
    offline || data === undefined
      ? offline
        ? COMPACT_STATE_TEXT.offline
        : q.isError
          ? COMPACT_STATE_TEXT.failing
          : 'Connecting…'
      : rows.length === 0
        ? NO_BIRTHDAYS
        : null
  return (
    <button
      type="button"
      title="Open People"
      data-people-tile=""
      style={{ ...press, ...ring.ring }}
      {...ring.focus}
      onClick={() => {
        expand()
      }}
    >
      {words !== null ? (
        <span style={muted}>{words}</span>
      ) : (
        rows.map((r) => (
          <span key={r.personId} style={line} data-tile-row={r.personId}>
            <span style={{ ...number, color: 'var(--wb-text-secondary)' }}>{r.day}</span>
            <span style={{ ...ellipsis, color: 'var(--wb-text)' }}>{r.name}</span>
            <span style={{ ...number, color: 'var(--wb-text-muted)' }}>{r.inDays}</span>
          </span>
        ))
      )}
    </button>
  )
}
