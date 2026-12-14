// Daily (#1474): the every-day list at the top of To-do's List view, under the add line and above
// today's list. A heading with how many are done ("2 of 3 done"), a row per item in its order (a
// tick box, the title and, for an item with a red light, its quiet chip, ui/daily-light.tsx),
// then "+ Daily item". Once every item is ticked it folds to one line, "Daily · all 3 done", which
// opens on a click; a new Daily day (it turns at 04:00) opens it again. With no items only
// "+ Daily item" shows. A row's ⋯: Rename in place, Red light (#1475) and Remove, which asks once
// in the row.
//
// It reads todo.daily on mount, on every todo.updated and every five minutes (the 04:00 turn
// writes nothing, so nothing announces it); the card reads the board's `daily`. Nothing here
// sends or reminds, nothing counts what wasn't done, and nothing is red (docs/design/todo.md,
// section 13).
import { defineAction, type ActionContract } from '@silas/sdk'
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num, useFocusRing } from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { updated } from '../contract.ts'
import {
  DAILY_NUDGE,
  DailyLockLine,
  LightChip,
  RedLightPanel,
  useDailyRules,
  useRemoveGoal,
  type DailyRules,
} from './daily-light.tsx'
import { CheckGlyph } from './glyphs.tsx'
import {
  alertLine,
  buttons,
  ellipsis,
  field,
  heading,
  iconButton,
  muted,
  plainList,
  quiet,
  secondary,
  stack,
} from './styles.ts'

// ---------------------------------------------------------------------------------------------
// O48: To-do's Daily actions, as the shared contract states them, until contract.ts exports them
// (todo.daily, todo.dailyTick, todo.dailySet, todo.dailyRemove). Swap these for those exports.

/** A Daily item's longest title (the contract's 1 to 80). */
export const DAILY_TITLE_CHARS = 80

const DailyItem = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  doneAt: z.string().nullable(),
})
export type DailyItem = z.infer<typeof DailyItem>

export const daily = defineAction({
  name: 'todo.daily',
  description: "The Daily list: today's Daily day, each item and whether it is done.",
  input: z.object({}),
  output: z.object({
    day: z.string(),
    items: z.array(DailyItem),
    done: z.int(),
    total: z.int(),
  }),
})
export const dailyTick = defineAction({
  name: 'todo.dailyTick',
  description: 'Ticks a Daily item done for its Daily day; done false unticks it.',
  input: z.object({ item: z.string(), done: z.boolean().optional() }),
  output: z.object({ id: z.string(), title: z.string(), day: z.string(), done: z.boolean() }),
  mutates: true,
})
export const dailySet = defineAction({
  name: 'todo.dailySet',
  description: 'Adds a Daily item, or renames one by its id.',
  input: z.object({ item: z.string().optional(), title: z.string() }),
  output: z.object({ id: z.string(), title: z.string(), already: z.literal(true).optional() }),
  mutates: true,
})
export const dailyRemove = defineAction({
  name: 'todo.dailyRemove',
  description: 'Takes an item off the Daily list.',
  input: z.object({ item: z.string() }),
  output: z.object({ id: z.string(), removed: z.boolean() }),
  mutates: true,
})

// ---------------------------------------------------------------------------------------------

/** The Daily list, read again on every todo.updated, and every five minutes for the 04:00 turn. */
function useDaily() {
  return useQuery(daily, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
}
/** A change to the Daily list: the list is read again once it lands. */
function useDailyChange<C extends ActionContract>(action: C) {
  return useAction(action, { invalidates: [daily] })
}

const checkHit: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  width: 28,
  height: 28,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--wb-text)',
  font: 'inherit',
  cursor: 'pointer',
}
const box = (on: boolean): CSSProperties => ({
  display: 'grid',
  placeItems: 'center',
  width: 16,
  height: 16,
  boxSizing: 'border-box',
  borderRadius: 4,
  border: `1.5px solid ${on ? 'var(--wb-text-secondary)' : 'var(--wb-text-muted)'}`,
})
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '28px minmax(0, 1fr) auto',
  columnGap: 8,
  alignItems: 'center',
  minHeight: 32,
}
const line: CSSProperties = { borderBottom: '1px solid var(--wb-card-border)' }
/** The heading's count: its words in the body's face, its numbers in the number face. */
const count: CSSProperties = {
  marginLeft: 'auto',
  fontSize: 12,
  fontWeight: 400,
  letterSpacing: 0,
  textTransform: 'none',
  color: 'var(--wb-text-secondary)',
  whiteSpace: 'nowrap',
}
/** The heading as a button, once every item is ticked: it folds and opens the section. */
const headButton: CSSProperties = {
  border: 'none',
  background: 'transparent',
  padding: '4px 2px',
  font: 'inherit',
  ...heading,
  width: '100%',
  minHeight: 28,
  textAlign: 'left',
  cursor: 'pointer',
}
/** What opens under a row: its moves and the remove question. */
const under: CSSProperties = { ...buttons, gap: 6, padding: '0 0 8px 36px' }
const caret: CSSProperties = { color: 'var(--wb-text-muted)' }

/** A failed change's words, in the waiting colour. */
function Failed({ error }: { error: { message: string } | null }) {
  if (error === null) return null
  return (
    <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
      {error.message}
    </span>
  )
}

/** The title as a field: Enter saves, Escape (or leaving it) keeps the old one. */
function Rename(props: {
  item: DailyItem
  busy: boolean
  onSave: (title: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(props.item.title)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The owner pressed Rename: the field takes the keys it was asked for.
    input.current?.focus()
    input.current?.select()
  }, [])
  return (
    <input
      ref={input}
      aria-label={`New name for ${props.item.title}`}
      value={text}
      maxLength={DAILY_TITLE_CHARS}
      disabled={props.busy}
      onChange={(e) => {
        setText(e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          props.onCancel()
        }
        if (e.key !== 'Enter') return
        e.preventDefault()
        const title = text.replace(/\s+/g, ' ').trim()
        if (title === '' || title === props.item.title) props.onCancel()
        else props.onSave(title)
      }}
      onBlur={props.onCancel}
      style={{ ...field, padding: '3px 8px' }}
    />
  )
}

/** What a row has open under it: its moves, the remove question, or its red light. */
type Open = null | 'moves' | 'remove' | 'light'

/**
 * One Daily item: its tick box (todo.dailyTick, done false to untick), the title, the chip of its
 * red light, and ⋯ with Rename, Red light and Remove.
 */
function DailyRow({ item, rules }: { item: DailyItem; rules: DailyRules }) {
  const ticking = useDailyChange(dailyTick)
  const renaming = useDailyChange(dailySet)
  const removing = useDailyChange(dailyRemove)
  const goalRemoving = useRemoveGoal()
  const [open, setOpen] = useState<Open>(null)
  const [naming, setNaming] = useState(false)
  const ring = useFocusRing()
  const lit = rules.mine.has(item.id)
  const busy = ticking.isPending || removing.isPending || goalRemoving.isPending
  const failed = ticking.error ?? renaming.error ?? removing.error ?? goalRemoving.error
  const toggle = (what: Open) => {
    if (what === 'light') rules.wantLights()
    setOpen(open === what ? null : what)
  }
  const remove = async () => {
    // An item with a red light lets go of its goal first (its bulb with it), then leaves.
    if (lit) await goalRemoving.mutateAsync({ nudge: DAILY_NUDGE, key: item.id })
    await removing.mutateAsync({ item: item.id })
  }
  return (
    <li data-daily-item={item.id} style={line}>
      <div style={row}>
        <button
          type="button"
          role="checkbox"
          aria-checked={item.done}
          aria-label={`Done: ${item.title}`}
          disabled={busy}
          style={{ ...checkHit, ...ring.ring }}
          {...ring.focus}
          onClick={() => {
            ticking.mutate({ item: item.id, done: !item.done })
          }}
        >
          <span style={box(item.done)}>{item.done && <CheckGlyph size={11} />}</span>
        </button>
        <span style={{ display: 'grid', gap: 4, minWidth: 0, padding: '5px 0' }}>
          {naming ? (
            <Rename
              item={item}
              busy={renaming.isPending}
              onSave={(title) => {
                renaming.mutate(
                  { item: item.id, title },
                  {
                    onSuccess: () => {
                      setNaming(false)
                    },
                  },
                )
              }}
              onCancel={() => {
                setNaming(false)
              }}
            />
          ) : (
            <span
              title={item.title}
              style={{
                ...ellipsis,
                fontSize: 13,
                color: item.done ? 'var(--wb-text-muted)' : 'var(--wb-text)',
                ...(item.done ? { textDecoration: 'line-through' } : {}),
              }}
            >
              {item.title}
            </span>
          )}
          <Failed error={failed} />
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          <LightChip
            item={item}
            rules={rules}
            open={open === 'light'}
            onToggle={() => {
              toggle('light')
            }}
          />
          <Button
            style={{ ...quiet, ...iconButton }}
            aria-label={`More for ${item.title}`}
            aria-expanded={open === 'moves' || open === 'remove'}
            title="More"
            onClick={() => {
              toggle('moves')
            }}
          >
            ⋯
          </Button>
        </span>
      </div>
      {open === 'moves' && (
        <div style={under}>
          <Button
            style={quiet}
            onClick={() => {
              setNaming(true)
              setOpen(null)
            }}
          >
            Rename
          </Button>
          <Button
            style={quiet}
            onClick={() => {
              toggle('light')
            }}
          >
            Red light
          </Button>
          <Button
            style={quiet}
            onClick={() => {
              setOpen('remove')
            }}
          >
            Remove
          </Button>
        </div>
      )}
      {open === 'remove' && (
        <div style={under} data-asking="">
          <span style={secondary}>Remove it from Daily?{lit && ' Its red light goes too.'}</span>
          <Button
            disabled={busy}
            onClick={() => {
              // A refusal shows as the row's line (the actions' errors).
              remove().catch(() => undefined)
            }}
          >
            Remove
          </Button>
          <Button
            style={quiet}
            onClick={() => {
              setOpen(null)
            }}
          >
            Keep it
          </Button>
        </div>
      )}
      {open === 'light' && (
        <RedLightPanel
          item={item}
          rules={rules}
          onDone={() => {
            setOpen(null)
          }}
        />
      )}
    </li>
  )
}

/** `+ Daily item`: one field, Enter adds (and stays open for the next), Escape closes. */
function AddDaily() {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const adding = useDailyChange(dailySet)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The owner pressed "+ Daily item": the field takes the keys it was asked for.
    if (open) input.current?.focus()
  }, [open])
  if (!open) {
    return (
      <Button
        style={{ ...quiet, justifySelf: 'end' }}
        onClick={() => {
          setOpen(true)
        }}
      >
        + Daily item
      </Button>
    )
  }
  const add = () => {
    const title = text.replace(/\s+/g, ' ').trim()
    if (title === '') return
    const typed = text
    setText('')
    adding.mutateAsync({ title }).catch(() => {
      setText((now) => (now === '' ? typed : now))
    })
  }
  return (
    <div style={stack(4)}>
      <input
        ref={input}
        aria-label="New Daily item"
        placeholder="Something to do every day"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={DAILY_TITLE_CHARS}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            add()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setText('')
            setOpen(false)
          }
        }}
        style={field}
      />
      {adding.data?.already === true && (
        <p role="status" style={muted}>
          Already on Daily: {adding.data.title}
        </p>
      )}
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </div>
  )
}

/**
 * The Daily section, at the top of the List view. Folded to one line while every item is ticked,
 * unless the owner opened it on this Daily day.
 */
export function DailySection() {
  const q = useDaily()
  const rules = useDailyRules()
  // The Daily day the owner opened the folded section on: the next day folds again only once all
  // of its items are ticked.
  const [openedOn, setOpenedOn] = useState<string | null>(null)
  const d = q.data
  if (d === undefined) {
    return q.isError ? (
      <p data-daily="" style={muted}>
        Couldn’t read the Daily list.
      </p>
    ) : null
  }
  const total = d.items.length
  const done = d.items.filter((i) => i.done).length
  const all = total > 0 && done === total
  if (all && openedOn !== d.day) {
    return (
      <section aria-label="Daily" data-daily="folded" style={stack(0)}>
        <h2 style={{ margin: 0, fontSize: 'inherit' }}>
          <button
            type="button"
            aria-expanded={false}
            aria-label={`Daily · all ${String(total)} done`}
            style={headButton}
            onClick={() => {
              setOpenedOn(d.day)
            }}
          >
            <span>Daily</span>
            <span style={count}>
              all <Num>{total}</Num> done{' '}
              <span aria-hidden style={caret}>
                ▸
              </span>
            </span>
          </button>
        </h2>
      </section>
    )
  }
  const words = (
    <span style={count}>
      <Num>{done}</Num> of <Num>{total}</Num> done
      {all && (
        <>
          {' '}
          <span aria-hidden style={caret}>
            ▾
          </span>
        </>
      )}
    </span>
  )
  return (
    // One shape with or without items, so the add field stays open while the first one lands.
    <section aria-label="Daily" data-daily={total === 0 ? 'empty' : 'open'} style={stack(4)}>
      {total > 0 && (
        <h2 style={all ? { margin: 0, fontSize: 'inherit' } : { ...heading, minHeight: 28 }}>
          {all ? (
            <button
              type="button"
              aria-expanded
              style={headButton}
              onClick={() => {
                setOpenedOn(null)
              }}
            >
              <span>Daily</span>
              {words}
            </button>
          ) : (
            <>
              <span>Daily</span>
              {words}
            </>
          )}
        </h2>
      )}
      <DailyLockLine rules={rules} />
      {total > 0 && (
        <ul style={plainList}>
          {d.items.map((item) => (
            <DailyRow key={item.id} item={item} rules={rules} />
          ))}
        </ul>
      )}
      <AddDaily />
    </section>
  )
}
