// Coming up, under Everyone: the birthdays in the next 30 days, at most three rows, each the day
// in the number face ("Sat 29 Nov", or "Today"), the name, "turns 40" only with a year, and the
// days to it at the right ("6d"). One muted line under it says when the birthday texts go out.
// The rows are ../glance.ts' comingRow, as the console tile draws them.
import { Num, useFocusRing } from '@silas/ui'
import type { CSSProperties } from 'react'
import { DEFAULT_UPCOMING_DAYS, type BirthdayTexts, type UpcomingBirthday } from '../contract.ts'
import { comingRow, type ComingRow } from '../glance.ts'
import { ellipsis, muted, number, Part, plainList } from './pieces.tsx'

/** The most rows Coming up shows. */
export const COMING_ROWS = 3

/**
 * "Texts at 09:00, and 7 days before, while the Birthdays nudge is on", or how to switch them on.
 * The nudge ships off and a portal can't read its switch, so a time set promises no text alone.
 */
export function TextsLine({ texts }: { texts: BirthdayTexts }) {
  if (texts.at === null) {
    return (
      <p data-texts="" style={muted}>
        Birthday texts are off: set a time and switch them on in the hub&rsquo;s People page.
      </p>
    )
  }
  const ahead = texts.daysAhead
  return (
    <p data-texts="" style={muted}>
      Texts at <Num>{texts.at}</Num>
      {ahead !== null && ahead > 0 && (
        <>
          , and <Num>{ahead}</Num> {ahead === 1 ? 'day' : 'days'} before,
        </>
      )}{' '}
      while the Birthdays nudge is on
    </p>
  )
}

const rowGrid: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  display: 'grid',
  gridTemplateColumns: '88px minmax(0, 1fr) auto',
  columnGap: 10,
  alignItems: 'baseline',
  width: '100%',
  minWidth: 0,
  padding: '5px 6px',
  borderRadius: 6,
}

function Row({ r, onOpen }: { r: ComingRow; onOpen: (id: string) => void }) {
  const ring = useFocusRing()
  return (
    <li data-coming={r.personId}>
      <button
        type="button"
        style={{ ...rowGrid, ...ring.ring }}
        {...ring.focus}
        onClick={() => {
          onOpen(r.personId)
        }}
      >
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-secondary)' }}>{r.day}</span>
        <span style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text)' }}>
          {r.name}
          {r.turns !== null && <span style={{ color: 'var(--wb-text-muted)' }}> {r.turns}</span>}
        </span>
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)' }}>{r.inDays}</span>
      </button>
    </li>
  )
}

export function ComingUp(props: {
  birthdays: readonly UpcomingBirthday[]
  texts: BirthdayTexts
  onOpen: (id: string) => void
}) {
  const rows = props.birthdays.slice(0, COMING_ROWS).map(comingRow)
  const left = props.birthdays.length - rows.length
  return (
    <Part title="Coming up">
      {rows.length === 0 ? (
        <p style={muted}>
          No birthdays in the next <Num>{DEFAULT_UPCOMING_DAYS}</Num> days.
        </p>
      ) : (
        <ul style={plainList}>
          {rows.map((r) => (
            <Row key={r.personId} r={r} onOpen={props.onOpen} />
          ))}
        </ul>
      )}
      {left > 0 && (
        <p style={muted}>
          <Num>+{left}</Num> more in the next <Num>{DEFAULT_UPCOMING_DAYS}</Num> days
        </p>
      )}
      <TextsLine texts={props.texts} />
    </Part>
  )
}
