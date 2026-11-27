// The add line at the top of the body (#1095): one line is a task, read as Telegram reads it
// (plugins/todo/quick.ts): "sort the mail 25m #home tomorrow" is a 25-minute task in Home, on
// tomorrow. It never refuses: no length takes the task's default, no #tag sends no category (the
// server puts it in "Other"), and no day word puts it on the day being looked at (today when that
// is today or a past day). A title already open adds nothing: the line says where that task is
// and points at its row. No autoFocus: the body never grabs the keyboard. Beside Add, the List
// view puts its Photo to list (ui/photo.tsx).
import { Button } from '@silas/ui'
import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { add, MAX_TITLE_CHARS, type Area, type Board, type Task } from '../contract.ts'
import { areaKey, parseQuickAdd, whenToDay } from '../quick.ts'
import { useChange } from './hooks.ts'
import { alertLine, buttons, field, quiet, secondary } from './styles.ts'
import { addDays, dateWords, dayName } from './time.ts'

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * "#Example Area" for a category whose name has spaces: the shared parser reads a tag as one word,
 * so a known name is joined first ("#Example-Area", which areaKey matches to it). Longest first.
 */
export function joinAreaTags(line: string, areas: readonly Pick<Area, 'name'>[]): string {
  let out = line
  const spaced = areas
    .map((a) => a.name.trim())
    .filter((name) => /\s/.test(name))
    .sort((x, y) => y.length - x.length)
  for (const name of spaced) {
    const words = name.split(/\s+/).map(escape).join('\\s+')
    out = out.replace(new RegExp(`#${words}(?=\\s|$)`, 'iu'), `#${name.split(/\s+/).join('-')}`)
  }
  return out
}

/**
 * What todo.add gets for one quick line, or null when it holds no title. The day is the line's day
 * word, else `dayInView` (today when that is today or a past day); null is the Backlog, and today
 * is left out, as the server's default.
 */
export function addInput(text: string, b: Pick<Board, 'day' | 'areas'>, dayInView: string) {
  const parsed = parseQuickAdd(joinAreaTags(text, b.areas))
  if (parsed === null) return null
  const target =
    parsed.when === null ? (dayInView > b.day ? dayInView : b.day) : whenToDay(parsed.when, b.day)
  const known =
    parsed.area === null
      ? undefined
      : b.areas.find((a) => areaKey(a.name) === areaKey(parsed.area ?? ''))
  return {
    title: parsed.title,
    ...(parsed.minutes === null ? {} : { minutes: parsed.minutes }),
    ...(parsed.area === null ? {} : { area: known?.name ?? parsed.area }),
    ...(target === b.day ? {} : { day: target }),
  }
}

/** Where an open task is, in words: "on today", "in the Backlog", "on Thursday, Mar 5". */
function whereOf(t: Task, today: string): string {
  if (t.day === null) return 'in the Backlog'
  if (t.day <= today) return 'on today'
  if (t.day === addDays(today, 1)) return 'on tomorrow'
  return `on ${dayName(t.day, today)}, ${dateWords(t.day)}`
}

export function AddLine(props: {
  b: Board
  viewDay: string
  /** Every day on the screen (the week's seven); the one in view when not given. */
  shownDays?: readonly string[]
  /** Points at a task's row by its id; null lets go. */
  onPoint: (id: string | null) => void
  /** Shows a day: null is today. */
  onShow: (day: string | null) => void
  /** What sits beside Add: the List view's Photo to list. */
  aside?: ReactNode
}) {
  const { b, viewDay, onPoint, onShow } = props
  const shown = props.shownDays ?? [viewDay]
  // Whether a task's row is on the screen now: the Backlog always is, a day only while in view.
  const inView = (t: Task) =>
    t.day === null || (t.day <= b.day ? shown.includes(b.day) : shown.includes(t.day))
  const [text, setText] = useState('')
  // What the last line did, when it is worth a word: "already on the list", or where it went.
  const [said, setSaid] = useState<{ line: string; show: Task | null } | null>(null)
  const adding = useChange(add)
  const input = addInput(text, b, viewDay)
  // A brain dump: the field clears at once, so the next line can be typed while this one saves.
  // A line that fails comes back into the field, unless something new is already typed there.
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (input === null) return
    const line = text
    setText('')
    setSaid(null)
    onPoint(null)
    adding
      .mutateAsync(input)
      .then((t) => {
        const where = whereOf(t, b.day)
        const show = inView(t) ? null : t
        if (t.already) {
          setSaid({ line: `"${t.title}" is already on the list, ${where}.`, show })
          onPoint(t.id)
          return
        }
        // Gone somewhere the screen isn't showing: say where, with a way there.
        if (show !== null) setSaid({ line: `Added ${where}.`, show })
      })
      .catch(() => {
        setText((now) => (now === '' ? line : now))
      })
  }
  return (
    <form aria-label="Add a task" onSubmit={submit} style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <input
          aria-label="Add a task"
          placeholder="Add a task · 25m #area tomorrow"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={MAX_TITLE_CHARS + 60}
          value={text}
          onChange={(e) => {
            setText(e.currentTarget.value)
            if (said !== null) {
              setSaid(null)
              onPoint(null)
            }
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || text === '') return
            e.preventDefault()
            setText('')
          }}
          style={{ ...field, flex: 1, fontSize: 14, padding: '8px 10px' }}
        />
        <Button type="submit" disabled={input === null}>
          Add
        </Button>
        {props.aside}
      </div>
      {said !== null && (
        <p role="status" data-add-said="" style={{ ...secondary, ...buttons, gap: 6 }}>
          <span>{said.line}</span>
          {said.show !== null && (
            <Button
              style={quiet}
              onClick={() => {
                const t = said.show
                if (t === null) return
                onShow(t.day === null || t.day <= b.day ? null : t.day)
                onPoint(t.id)
                setSaid({ ...said, show: null })
              }}
            >
              Show it
            </Button>
          )}
        </p>
      )}
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </form>
  )
}
