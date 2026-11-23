// The year at a glance, on the wide page: every birthday by month, January to December.
import { Num } from '@silas/ui'
import type { CSSProperties, ReactElement } from 'react'
import type { Person } from '../contract.ts'
import { compareNames } from '../match.ts'
import { cap, ellipsis, muted, plainList, stack } from './card-look.ts'
import { MONTH_NAMES } from './fields.tsx'

export interface YearByMonthProps {
  /** Everyone loaded; the ones without a birthday or archived are left out here. */
  people: readonly Person[]
  /** The owner's day, so today's month can be marked. */
  today: string
  /** Opens a person's card. */
  onOpen: (id: string) => void
}

const rowButton: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '22px minmax(0, 1fr)',
  columnGap: 8,
  alignItems: 'baseline',
  width: '100%',
  minHeight: 26,
  padding: '3px 4px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 13,
  textAlign: 'left',
  cursor: 'pointer',
}

/** The people with a birthday, archived ones left out, by month: by day, then by name, in each. */
export function byMonth(people: readonly Person[]): Person[][] {
  const months: Person[][] = MONTH_NAMES.map(() => [])
  for (const p of people) {
    if (p.archivedAt !== null || p.birthday === null) continue
    months[p.birthday.month - 1]?.push(p)
  }
  for (const m of months) {
    m.sort(
      (a, b) => (a.birthday?.day ?? 0) - (b.birthday?.day ?? 0) || compareNames(a.name, b.name),
    )
  }
  return months
}

/** The twelve months, January to December: the day in the number face and the name; a press opens them. */
export function YearByMonth({ people, today, onOpen }: YearByMonthProps): ReactElement {
  const months = byMonth(people)
  const thisMonth = Number(today.slice(5, 7))
  const any = months.some((m) => m.length > 0)
  return (
    <section aria-label="Birthdays by month" data-year="" style={stack(10)}>
      <h3 style={cap}>Birthdays by month</h3>
      {!any ? (
        <p style={muted}>
          No birthdays yet. A person's card takes one, the year only if you know it.
        </p>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
            gap: '12px 16px',
            minWidth: 0,
          }}
        >
          {MONTH_NAMES.map((name, i) => {
            const now = i + 1 === thisMonth
            const inMonth = months[i] ?? []
            return (
              <section
                key={name}
                aria-label={name}
                data-month={i + 1}
                aria-current={now ? 'date' : undefined}
                style={stack(2)}
              >
                <h4
                  style={{
                    ...cap,
                    color: now ? 'var(--wb-text)' : 'var(--wb-text-muted)',
                    paddingLeft: 4,
                  }}
                >
                  {name}
                </h4>
                {inMonth.length === 0 ? (
                  <p aria-hidden style={{ ...muted, paddingLeft: 4 }}>
                    --
                  </p>
                ) : (
                  <ul style={plainList}>
                    {inMonth.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          title={p.name}
                          style={rowButton}
                          onClick={() => {
                            onOpen(p.id)
                          }}
                        >
                          <Num>{p.birthday?.day ?? ''}</Num>
                          <span style={ellipsis}>{p.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
    </section>
  )
}
