// The list side's shared pieces: the reads (again on every people.updated), the writes, the
// styles, one person's row, the view switch and the fold. A circle is a text label, never a
// colour, and nothing here is red or amber: a failed save reads in muted words.
import type { ActionContract } from '@silas/sdk'
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react'
import { circles, list, upcoming, updated, type Birthday } from '../contract.ts'
import { birthdayLabel } from '../dates.ts'

// ---------------------------------------------------------------------------------------------
// Reads and writes

/**
 * Everyone, the archived too (the list splits them off), with the owner's day: read again at
 * their midnight too, when "Today" moves on with no write to say so.
 */
export function usePeople() {
  return useQuery(list, { archived: true }, { refreshOn: [updated], refreshOnDayTurn: true })
}

/** The birthdays coming up (30 days unless asked) and when the texts go out; again at midnight. */
export function useComing(days?: number) {
  return useQuery(upcoming, days === undefined ? {} : { days }, {
    refreshOn: [updated],
    refreshOnDayTurn: true,
  })
}

/** The owner's circles in their order, for the groups and the add row's dropdown. */
export function useCircles() {
  return useQuery(circles, {}, { refreshOn: [updated] })
}

/** A write: the lists are read again once it lands (people.updated says so too). */
export function useChange<C extends ActionContract>(action: C) {
  return useAction(action, { invalidates: [list, upcoming, circles] })
}

// ---------------------------------------------------------------------------------------------
// Styles

export const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
export const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
export const ellipsis: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
/** A section's heading: the label capitals, with room for a count at the right. */
export const heading: CSSProperties = {
  margin: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
export const field: CSSProperties = {
  padding: '7px 10px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 13,
  minWidth: 0,
}
/** A plain text control (the shared Button, drawn quiet): the tertiary moves. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
export const plainList: CSSProperties = { margin: 0, padding: 0, listStyle: 'none' }
/** A failed save's words: muted, never red. */
export const alertLine: CSSProperties = { ...muted, color: 'var(--wb-text-secondary)' }
export const stack = (gap: number): CSSProperties => ({
  display: 'grid',
  gap,
  minWidth: 0,
  alignContent: 'start',
})
/** A bare button: no browser look. Pair it with useFocusRing. */
const bare: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  minWidth: 0,
}

/**
 * A bare button's focus ring: an inline style can't say :focus-visible, so the ring is state, on
 * for keyboard focus only. Spread `ring` last.
 */
export function useFocusRing(): {
  ring: CSSProperties
  focus: { onFocus: (e: FocusEvent<HTMLElement>) => void; onBlur: () => void }
} {
  const [on, setOn] = useState(false)
  return {
    ring: on ? { boxShadow: 'var(--wb-focus)' } : {},
    focus: {
      onFocus: (e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setOn(keyboard)
      },
      onBlur: () => {
        setOn(false)
      },
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Pieces

/** A titled part of the list: its heading, an optional count, then its rows. */
export function Part(props: { title: string; count?: number; level?: 2 | 3; children: ReactNode }) {
  const H = props.level === 3 ? 'h3' : 'h2'
  return (
    <section aria-label={props.title} style={stack(6)}>
      <H style={heading}>
        <span style={ellipsis}>{props.title}</span>
        {props.count !== undefined && <Num>{props.count}</Num>}
      </H>
      {props.children}
    </section>
  )
}

/** What one person's row shows: the list's Person and a search hit both fit it. */
export interface RowPerson {
  id: string
  name: string
  nickname: string | null
  birthday: Pick<Birthday, 'month' | 'day'> | null
}

const rowGrid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  columnGap: 12,
  alignItems: 'center',
  width: '100%',
  minHeight: 36,
  padding: '5px 6px',
  borderRadius: 6,
}

/**
 * One person in a list: the name with the nickname after it (muted), one muted line under it (how
 * the owner knows them, or a note that matched), and the birthday at the right in the number
 * face ("15 Apr", never a year). A press opens their card.
 */
export function PersonRow(props: {
  p: RowPerson
  line: string | null
  onOpen: (id: string) => void
}) {
  const { p } = props
  const ring = useFocusRing()
  return (
    <li data-person={p.id} style={{ borderBottom: '1px solid var(--wb-card-border)' }}>
      <button
        type="button"
        style={{ ...bare, ...rowGrid, ...ring.ring }}
        {...ring.focus}
        onClick={() => {
          props.onOpen(p.id)
        }}
      >
        <span style={{ display: 'grid', minWidth: 0 }}>
          <span style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text)' }}>
            {p.name}
            {p.nickname !== null && (
              <span style={{ color: 'var(--wb-text-muted)' }}> {p.nickname}</span>
            )}
          </span>
          {props.line !== null && props.line !== '' && (
            <span style={{ ...muted, ...ellipsis }}>{props.line}</span>
          )}
        </span>
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-secondary)' }}>
          {p.birthday === null ? '' : birthdayLabel(p.birthday)}
        </span>
      </button>
    </li>
  )
}

/** Segmented tabs: pressed buttons in a group. */
export function Tabs<T extends string>(props: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div
      role="group"
      aria-label={props.label}
      style={{
        display: 'inline-flex',
        gap: 2,
        padding: 2,
        borderRadius: 7,
        border: '1px solid var(--wb-control-border)',
        justifySelf: 'start',
      }}
    >
      {props.options.map((o) => {
        const on = o.value === props.value
        return (
          <Button
            key={o.value}
            aria-pressed={on}
            style={{
              padding: '2px 10px',
              fontSize: 12,
              border: 'none',
              background: on ? 'var(--wb-track)' : 'transparent',
              color: on ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
            }}
            onClick={() => {
              props.onChange(o.value)
            }}
          >
            {o.label}
          </Button>
        )
      })}
    </div>
  )
}

const foldButton: CSSProperties = {
  ...bare,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  minHeight: 32,
  padding: '4px 2px',
  borderTop: '1px solid var(--wb-card-border)',
  color: 'var(--wb-text-secondary)',
  fontSize: 13,
  fontWeight: 600,
}

/** A fold: one line with a count, closed until pressed. */
export function Fold(props: {
  label: string
  count?: number
  /** Set with `onToggle` when something else opens the fold too; closed and its own otherwise. */
  open?: boolean
  onToggle?: (open: boolean) => void
  children: () => ReactNode
}) {
  const [own, setOwn] = useState(false)
  const open = props.open ?? own
  const setOpen = props.onToggle ?? setOwn
  const ring = useFocusRing()
  return (
    <section aria-label={props.label} style={stack(6)} data-fold={props.label}>
      <h3 style={{ margin: 0, fontSize: 'inherit' }}>
        <button
          type="button"
          aria-expanded={open}
          style={{ ...foldButton, ...ring.ring }}
          {...ring.focus}
          onClick={() => {
            setOpen(!open)
          }}
        >
          <span style={ellipsis}>
            {props.label}
            {props.count !== undefined && (
              <>
                {' '}
                (<Num>{props.count}</Num>)
              </>
            )}
          </span>
          <span aria-hidden style={{ marginLeft: 'auto', color: 'var(--wb-text-muted)' }}>
            {open ? '▾' : '▸'}
          </span>
        </button>
      </h3>
      {open && props.children()}
    </section>
  )
}
