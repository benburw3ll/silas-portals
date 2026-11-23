// The fields a person has besides their name, as one form: the add row's "More" and the card's
// Edit both draw it, so the two can't drift. docs/design/people.md has the words.
import type { ReactElement } from 'react'
import type { BirthdayInput, Circle, Person } from '../contract.ts'

/** What the form holds while the owner types. Empty text and null mean "not set". */
export interface PersonDraft {
  nickname: string
  /** A circle's name: one of the owner's, a new one typed under "New circle…", or null for none. */
  circle: string | null
  howMet: string
  /** A month and a day, with the year only when known; all null for no birthday. */
  birthday: { month: number | null; day: number | null; year: number | null }
  /** The day they met, or null. */
  metOn: string | null
}

export const EMPTY_DRAFT: PersonDraft = {
  nickname: '',
  circle: null,
  howMet: '',
  birthday: { month: null, day: null, year: null },
  metOn: null,
}

/** The draft's set fields as `people.add` takes them: nothing for an empty one. */
export interface DraftInput {
  nickname?: string
  circle?: string
  howMet?: string
  birthday?: BirthdayInput
  metOn?: string
}

/** A person's fields as a draft, for Edit. A stub until the card's builder lands it. */
export const draftOf = (_person: Person): PersonDraft => EMPTY_DRAFT

/**
 * The draft as an input for `people.add`: only what is set, and a birthday only once it has a
 * month and a day. A stub until the card's builder lands it.
 */
export const draftInput = (_draft: PersonDraft): DraftInput => ({})

export interface PersonFieldsProps {
  value: PersonDraft
  onChange: (next: PersonDraft) => void
  /** The owner's circles, for the dropdown. */
  circles: readonly Circle[]
  /** The owner's day, for "met on: today". */
  today: string
}

/** The form. A stub until the card's builder lands it. */
export function PersonFields(_props: PersonFieldsProps): ReactElement | null {
  return null
}
