// The fields a person has besides their name, as one form: the add row's "More" and the card's
// Edit both draw it, so the two can't drift. docs/design/people.md has the words.
import { Button } from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import {
  BirthdayInput,
  MAX_CIRCLE_NAME_CHARS,
  MAX_HOW_MET_CHARS,
  MAX_NICKNAME_CHARS,
  type Circle,
  type Person,
} from '../contract.ts'
import { birthdayLabel, fullDay } from '../dates.ts'
import { bareSet, cap, field, muted, number, quiet, row, select, stack } from './card-look.ts'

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

/** A person's fields as a draft, for Edit. */
export const draftOf = (person: Person): PersonDraft => ({
  nickname: person.nickname ?? '',
  circle: person.circle,
  howMet: person.howMet ?? '',
  birthday:
    person.birthday === null
      ? { month: null, day: null, year: null }
      : { month: person.birthday.month, day: person.birthday.day, year: person.birthday.year },
  metOn: person.metOn,
})

/** One line: runs of spaces made one, the ends trimmed. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * The draft's birthday as the contract takes it, once it has a month and a day that make a real
 * day (no 30 February, no 29 February in a year without one); the year only when known.
 * Undefined while it is half there or impossible, null when it is empty.
 */
export function birthdayOf(b: PersonDraft['birthday']): BirthdayInput | null | undefined {
  if (b.month === null && b.day === null && b.year === null) return null
  if (b.month === null || b.day === null) return undefined
  const input: BirthdayInput =
    b.year === null ? { month: b.month, day: b.day } : { month: b.month, day: b.day, year: b.year }
  return BirthdayInput.safeParse(input).success ? input : undefined
}

/** Why the birthday as typed won't be saved, in one plain line; null when it will (or is empty). */
export function birthdayProblem(b: PersonDraft['birthday']): string | null {
  if (birthdayOf(b) !== undefined) return null
  if (b.month === null || b.day === null) {
    return "A birthday needs a month and a day, so it won't be saved yet."
  }
  const day = birthdayLabel({ month: b.month, day: b.day })
  if (!BirthdayInput.safeParse({ month: b.month, day: b.day }).success) {
    return `There's no ${day}, so the birthday won't be saved.`
  }
  if (b.year !== null && b.month === 2 && b.day === 29 && b.year >= 1900 && b.year <= 2200) {
    return `${String(b.year)} had no 29 Feb, so the birthday won't be saved.`
  }
  return "That year can't be right, so the birthday won't be saved."
}

/** Each field as it would be saved: a value, null for empty, undefined for "leave it as it was". */
function settled(d: PersonDraft) {
  const circle = d.circle === null ? null : oneLine(d.circle)
  return {
    nickname: oneLine(d.nickname) || null,
    // "New circle…" with no name yet says nothing about the circle.
    circle: circle === '' ? undefined : circle,
    howMet: d.howMet.trim() || null,
    metOn: d.metOn,
    birthday: birthdayOf(d.birthday),
  }
}

/**
 * The draft as an input for `people.add`: only what is set, and a birthday only once it has a
 * month and a day that make a real day.
 */
export const draftInput = (draft: PersonDraft): DraftInput => {
  const s = settled(draft)
  return {
    ...(s.nickname === null ? {} : { nickname: s.nickname }),
    ...(s.circle == null ? {} : { circle: s.circle }),
    ...(s.howMet === null ? {} : { howMet: s.howMet }),
    ...(s.birthday == null ? {} : { birthday: s.birthday }),
    ...(s.metOn === null ? {} : { metOn: s.metOn }),
  }
}

/** What Edit sends to `people.update`: each field that changed, null for one emptied. */
export interface DraftPatch {
  nickname?: string | null
  circle?: string | null
  howMet?: string | null
  metOn?: string | null
  birthday?: BirthdayInput | null
}

/**
 * The fields the draft changed since `was`, as `people.update` takes them: null clears one. A
 * birthday that is half there or impossible, and "New circle…" with no name, leave theirs as
 * they were.
 */
export function draftPatch(draft: PersonDraft, was: PersonDraft): DraftPatch {
  const now = settled(draft)
  const before = settled(was)
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const patch: DraftPatch = {}
  if (!same(now.nickname, before.nickname)) patch.nickname = now.nickname
  if (now.circle !== undefined && !same(now.circle, before.circle)) patch.circle = now.circle
  if (!same(now.howMet, before.howMet)) patch.howMet = now.howMet
  if (!same(now.metOn, before.metOn)) patch.metOn = now.metOn
  if (now.birthday !== undefined && !same(now.birthday, before.birthday)) {
    patch.birthday = now.birthday
  }
  return patch
}

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/** The circle select's value for "make a new one". */
const NEW = '+new'
/** The circle select's value for "no circle". */
const NONE = ''

/** Digits only, as a number; null for none. */
const digits = (text: string): number | null => {
  const d = text.replace(/\D/g, '')
  return d === '' ? null : Number(d)
}

const label: CSSProperties = { ...stack(4) }
const numberField: CSSProperties = { ...field, ...number }

export interface PersonFieldsProps {
  value: PersonDraft
  onChange: (next: PersonDraft) => void
  /** The owner's circles, for the dropdown. */
  circles: readonly Circle[]
  /** The owner's day, for "met on: today". */
  today: string
}

/**
 * The form: nickname, circle (a dropdown of the owner's circles, "No circle" and "New circle…",
 * which opens a field for its name), how you know them, the birthday as a month, a day and an
 * optional year (never a date picker that forces a year), and the day they met. No autoFocus:
 * the body never grabs the keyboard.
 */
export function PersonFields({ value, onChange, circles, today }: PersonFieldsProps): ReactElement {
  const set = (patch: Partial<PersonDraft>) => {
    onChange({ ...value, ...patch })
  }
  const setBirthday = (patch: Partial<PersonDraft['birthday']>) => {
    onChange({ ...value, birthday: { ...value.birthday, ...patch } })
  }
  // Whether the owner picked "New circle…": the field under it holds the name. A draft reset to
  // no circle (the add row after a save) ends it.
  const [naming, setNaming] = useState(false)
  if (naming && value.circle === null) setNaming(false)
  const nameField = useRef<HTMLInputElement>(null)
  const focusName = useRef(false)
  useEffect(() => {
    if (!focusName.current) return
    focusName.current = false
    nameField.current?.focus()
  })
  const sorted = [...circles].sort((a, b) => a.sort - b.sort)
  const isNaming = naming && value.circle !== null
  // A circle the draft names that is not in the list yet (still loading, or just made).
  const unlisted =
    !isNaming && value.circle !== null && !sorted.some((c) => c.name === value.circle)
  const picked = isNaming ? NEW : (value.circle ?? NONE)
  const problem = birthdayProblem(value.birthday)
  return (
    <div
      data-person-fields=""
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
        gap: 10,
        minWidth: 0,
      }}
    >
      <label style={label}>
        <span style={cap}>Nickname</span>
        <input
          autoComplete="off"
          maxLength={MAX_NICKNAME_CHARS}
          value={value.nickname}
          onChange={(e) => {
            set({ nickname: e.currentTarget.value })
          }}
          style={field}
        />
      </label>
      <div style={label}>
        <label style={label}>
          <span style={cap}>Circle</span>
          <select
            value={picked}
            onChange={(e) => {
              const v = e.currentTarget.value
              if (v === NEW) {
                setNaming(true)
                focusName.current = true
                set({ circle: '' })
              } else {
                setNaming(false)
                set({ circle: v === NONE ? null : v })
              }
            }}
            style={select}
          >
            <option value={NONE}>No circle</option>
            {sorted.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
            {unlisted && value.circle !== null && (
              <option value={value.circle}>{value.circle}</option>
            )}
            <option value={NEW}>New circle…</option>
          </select>
        </label>
        {isNaming && (
          <input
            ref={nameField}
            aria-label="New circle name"
            placeholder="Its name, such as Family"
            autoComplete="off"
            maxLength={MAX_CIRCLE_NAME_CHARS}
            value={value.circle ?? ''}
            onChange={(e) => {
              set({ circle: e.currentTarget.value })
            }}
            style={field}
          />
        )}
      </div>
      <label style={{ ...label, gridColumn: '1 / -1' }}>
        <span style={cap}>How you know them</span>
        <input
          autoComplete="off"
          placeholder="Barista at the café on the corner, mornings"
          maxLength={MAX_HOW_MET_CHARS}
          value={value.howMet}
          onChange={(e) => {
            set({ howMet: e.currentTarget.value })
          }}
          style={field}
        />
      </label>
      <fieldset style={{ ...bareSet, ...label }}>
        <legend style={{ ...cap, padding: 0, marginBottom: 4 }}>Birthday</legend>
        <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
          <select
            aria-label="Birthday month"
            value={value.birthday.month === null ? '' : String(value.birthday.month)}
            onChange={(e) => {
              const v = e.currentTarget.value
              setBirthday({ month: v === '' ? null : Number(v) })
            }}
            style={{ ...select, flex: '1 1 96px' }}
          >
            <option value="">Month…</option>
            {MONTH_NAMES.map((m, i) => (
              <option key={m} value={String(i + 1)}>
                {m}
              </option>
            ))}
          </select>
          <input
            aria-label="Birthday day"
            placeholder="Day"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={value.birthday.day === null ? '' : String(value.birthday.day)}
            onChange={(e) => {
              setBirthday({ day: digits(e.currentTarget.value) })
            }}
            style={{ ...numberField, width: 52, flex: 'none' }}
          />
          <input
            aria-label="Birth year, if known"
            placeholder="Year"
            title="The year, if you know it"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={value.birthday.year === null ? '' : String(value.birthday.year)}
            onChange={(e) => {
              setBirthday({ year: digits(e.currentTarget.value) })
            }}
            style={{ ...numberField, width: 70, flex: 'none' }}
          />
        </div>
        {problem !== null && (
          <p data-birthday-problem="" style={muted}>
            {problem}
          </p>
        )}
      </fieldset>
      <fieldset style={{ ...bareSet, ...label }}>
        <legend style={{ ...cap, padding: 0, marginBottom: 4 }}>Met on</legend>
        <div style={row}>
          <input
            type="date"
            aria-label="Met on"
            value={value.metOn ?? ''}
            onChange={(e) => {
              const v = e.currentTarget.value
              set({ metOn: v === '' ? null : v })
            }}
            style={{ ...numberField, flex: '1 1 130px' }}
          />
          {value.metOn !== today && (
            <Button
              style={quiet}
              title={`Met today, ${fullDay(today)}`}
              onClick={() => {
                set({ metOn: today })
              }}
            >
              Today
            </Button>
          )}
          {value.metOn !== null && (
            <Button
              style={quiet}
              onClick={() => {
                set({ metOn: null })
              }}
            >
              Clear
            </Button>
          )}
        </div>
      </fieldset>
    </div>
  )
}
