// The year at a glance, on the wide page: every birthday by month, January to December.
import type { ReactElement } from 'react'
import type { Person } from '../contract.ts'

export interface YearByMonthProps {
  /** Everyone loaded; the ones without a birthday or archived are left out here. */
  people: readonly Person[]
  /** The owner's day, so today's month can be marked. */
  today: string
  /** Opens a person's card. */
  onOpen: (id: string) => void
}

/** The twelve months. A stub until the card's builder lands it. */
export function YearByMonth(_props: YearByMonthProps): ReactElement | null {
  return null
}
