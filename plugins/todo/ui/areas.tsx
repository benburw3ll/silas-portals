// The categories (an area, in the contract's word). The strip over the lists (#1313): a chip per
// category that narrows the lists to it, and "Edit", which opens the editor under it. The editor:
// one row per area (its square, name, open count and block length), an inline
// swatch picker over AREA_COLORS under the row (the pane is its own window and would clip a
// popover), rename, a block length, delete with a confirm step, and a field to add one. Colours
// are saved as keys, never hex; a new area takes a free colour the server picks.
import { useAction } from '@silas/sdk/react'
import { Button, Num, useFocusRing } from '@silas/ui'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import {
  AREA_COLORS,
  BLOCK_PRESETS,
  MAX_AREA_NAME_CHARS,
  MAX_AREAS,
  areas as areasAction,
  board,
  patterns,
  removeArea,
  setArea,
  type Area,
  type AreaColor,
} from '../contract.ts'
import { AREA_HEX } from './palette.ts'
import {
  choose,
  cut,
  failure,
  field,
  list,
  messageOf,
  muted,
  plain,
  quiet,
  row,
  Square,
  text,
} from './panel-shared.tsx'
import { chip } from './styles.ts'

const REFRESH = { invalidates: [board, areasAction, patterns] }
/** A swatch row holds this many: the arrows move up and down by it. */
const PER_ROW = 6
const colourWord = (c: AreaColor) => c.charAt(0).toUpperCase() + c.slice(1)

export function AreasPanel({ areas }: { areas: Area[] }): ReactElement {
  const [picking, setPicking] = useState<string | null>(null)
  const [name, setName] = useState('')
  const add = useAction(setArea, REFRESH)
  const full = areas.length >= MAX_AREAS
  const submit = () => {
    const typed = name.trim()
    if (typed === '' || full) return
    add.mutate(
      { area: typed },
      {
        onSuccess: () => {
          setName('')
        },
      },
    )
  }
  return (
    <div data-category-editor="" style={{ minWidth: 0 }}>
      {areas.length === 0 ? (
        <p style={muted}>No categories yet. Name one below, such as Home or Work.</p>
      ) : (
        <ul style={list}>
          {[...areas]
            .sort((a, b) => a.sort - b.sort)
            .map((a) => (
              <AreaRow
                key={a.id}
                area={a}
                picking={picking === a.id}
                onPick={(on) => {
                  setPicking(on ? a.id : null)
                }}
              />
            ))}
        </ul>
      )}
      <form
        style={{ ...row, flexWrap: 'nowrap', marginTop: 10 }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input
          type="text"
          aria-label="New category name"
          placeholder="New category, such as Garden"
          maxLength={MAX_AREA_NAME_CHARS}
          value={name}
          disabled={full}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
          style={{ ...field, flex: 1 }}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={add.isPending || full || name.trim() === ''}
        >
          Add
        </Button>
      </form>
      {full && (
        <p style={{ ...muted, marginTop: 4 }}>
          That's <Num>{MAX_AREAS}</Num> categories, the most there can be.
        </p>
      )}
      {add.error !== null && (
        <p role="alert" style={{ ...failure, marginTop: 4 }}>
          {messageOf(add.error)}
        </p>
      )}
    </div>
  )
}

/**
 * The categories, over the lists (#1313): one chip per category in the owner's order, with its
 * 8 px square, its name and what is open in it. It is the legend for the rows' colour bars, and a
 * press narrows the day, the Backlog and the week to that category; a second press shows the rest
 * again. The choice is the screen's only: nothing is saved or sent. "Edit" opens the editor under
 * the strip, where a category is added, renamed, recoloured, timed and deleted. With no category
 * yet the strip shows nothing until the editor is open: "Add a category" sits in the add line's
 * row then, beside Photo to list (index.tsx, #1496), so whether it is open is the body's.
 */
export function CategoryStrip(props: {
  areas: Area[]
  /** The pressed chip's category, or null for every task. */
  only: string | null
  onOnly: (id: string | null) => void
  /** The editor is open. */
  editing: boolean
  onEditing: (open: boolean) => void
}): ReactElement | null {
  const { areas, only, onOnly, editing, onEditing } = props
  const sorted = [...areas].sort((a, b) => a.sort - b.sort)
  if (areas.length === 0 && !editing) return null
  return (
    <section aria-label="Categories" data-categories="" style={{ display: 'grid', gap: 8 }}>
      {areas.length > 0 && (
        <div style={{ ...row, gap: 6 }}>
          {sorted.map((a) => {
            const on = only === a.id
            return (
              <Button
                key={a.id}
                aria-pressed={on}
                data-category={a.id}
                title={on ? 'Show every category' : `Show only ${a.name}`}
                // The pressed chip keeps the chip's fill and takes a brighter hairline.
                style={{ ...chip(on), ...(on ? { borderColor: 'var(--wb-text-secondary)' } : {}) }}
                onClick={() => {
                  onOnly(on ? null : a.id)
                }}
              >
                <Square color={AREA_HEX[a.color]} />
                <span style={cut}>{a.name}</span>
                <Num>{a.open}</Num>
              </Button>
            )
          })}
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-expanded={editing}
            onClick={() => {
              onEditing(!editing)
            }}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
        </div>
      )}
      {editing && <AreasPanel areas={areas} />}
    </section>
  )
}

function AreaRow(props: {
  area: Area
  picking: boolean
  onPick: (on: boolean) => void
}): ReactElement {
  const { area, picking, onPick } = props
  const save = useAction(setArea, REFRESH)
  const drop = useAction(removeArea, REFRESH)
  const [renaming, setRenaming] = useState(false)
  const [typed, setTyped] = useState(area.name)
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const renameField = useRef<HTMLInputElement>(null)
  const ring = useFocusRing()
  const item = useRef<HTMLLIElement>(null)
  const wasOpen = useRef(false)
  // The owner pressed Rename: the next thing typed is the new name. When the rename or the
  // delete question closes, focus goes back to the row's Rename, not to the top of the pane.
  useEffect(() => {
    if (renaming) renameField.current?.focus()
    else if (wasOpen.current && !confirming) {
      item.current?.querySelector<HTMLButtonElement>('[data-focus-back]')?.focus()
    }
    wasOpen.current = renaming || confirming
  }, [renaming, confirming])
  const closePicker = () => {
    onPick(false)
    trigger.current?.focus()
  }
  const rename = () => {
    const next = typed.trim()
    if (next === '' || next === area.name) {
      setRenaming(false)
      return
    }
    save.mutate(
      { area: area.id, rename: next },
      {
        onSuccess: () => {
          setRenaming(false)
        },
      },
    )
  }
  const presets: number[] = [...BLOCK_PRESETS]
  if (area.minutes !== null && !presets.includes(area.minutes)) presets.push(area.minutes)
  presets.sort((a, b) => a - b)
  const error = save.error ?? drop.error
  return (
    <li ref={item} style={{ minWidth: 0 }}>
      {/* One line where it fits: the colour, the name, what is open, then the timer and the
          two moves; in a narrow body the controls wrap under the name. */}
      <div style={{ ...row, rowGap: 0 }}>
        {/* The colour opens the picker: a 28 px target around the area's 8 px square. */}
        <button
          ref={trigger}
          type="button"
          aria-label={`${area.name} colour: ${colourWord(area.color)}`}
          aria-expanded={picking}
          onClick={() => {
            onPick(!picking)
          }}
          {...ring.focus}
          style={{
            ...plain,
            display: 'grid',
            placeItems: 'center',
            width: 28,
            height: 28,
            borderRadius: 6,
            flex: 'none',
            ...ring.ring,
          }}
        >
          <Square color={AREA_HEX[area.color]} />
        </button>
        {renaming ? (
          <form
            style={{ ...row, flexWrap: 'nowrap', flex: 1 }}
            onSubmit={(e) => {
              e.preventDefault()
              rename()
            }}
          >
            <input
              ref={renameField}
              type="text"
              aria-label={`New name for ${area.name}`}
              maxLength={MAX_AREA_NAME_CHARS}
              value={typed}
              onChange={(e) => {
                setTyped(e.currentTarget.value)
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.preventDefault()
                setTyped(area.name)
                setRenaming(false)
              }}
              style={{ ...field, flex: 1 }}
            />
            <Button type="submit" disabled={save.isPending || typed.trim() === ''}>
              Save
            </Button>
          </form>
        ) : (
          <>
            <span style={{ ...cut, flex: '1 1 96px', fontSize: 13 }}>{area.name}</span>
            <span style={{ ...muted, flex: 'none' }}>
              <Num>{area.open}</Num> open
            </span>
            {!confirming && (
              <span style={{ ...row, flex: 'none', gap: 2 }}>
                <select
                  aria-label={`Timer length for ${area.name}`}
                  title="How long a timer runs for a task in this category"
                  value={area.minutes === null ? '' : String(area.minutes)}
                  disabled={save.isPending}
                  onChange={(e) => {
                    const v = e.currentTarget.value
                    save.mutate({ area: area.id, minutes: v === '' ? null : Number(v) })
                  }}
                  style={{ ...choose, padding: '3px 6px', marginRight: 4 }}
                >
                  <option value="">Default timer</option>
                  {presets.map((m) => (
                    <option key={m} value={String(m)}>
                      {m} min
                    </option>
                  ))}
                </select>
                <Button
                  style={quiet}
                  data-focus-back=""
                  onClick={() => {
                    setTyped(area.name)
                    setRenaming(true)
                  }}
                >
                  Rename
                </Button>
                <Button
                  style={quiet}
                  onClick={() => {
                    setConfirming(true)
                  }}
                >
                  Delete
                </Button>
              </span>
            )}
          </>
        )}
      </div>
      {picking && <SwatchPicker area={area} save={save.mutate} onClose={closePicker} />}
      {confirming ? (
        <div style={{ ...row, paddingLeft: 34, marginTop: 2 }}>
          <span style={{ ...text, overflowWrap: 'anywhere', minWidth: 0 }}>
            Delete {area.name}? Its tasks stay, in no category.
          </span>
          <Button
            disabled={drop.isPending}
            onClick={() => {
              drop.mutate({ area: area.id })
            }}
          >
            Delete
          </Button>
          <Button
            style={quiet}
            onClick={() => {
              setConfirming(false)
            }}
          >
            Keep
          </Button>
        </div>
      ) : null}
      {error !== null && (
        <p role="alert" style={{ ...failure, marginLeft: 34 }}>
          {messageOf(error)}
        </p>
      )}
    </li>
  )
}

/**
 * The twelve colours as a radio group under the row. One Tab stop; the arrows move the focus
 * (left and right by one, up and down by a row), Enter, Space or a click picks, Escape closes.
 * The picked one shows a ✓ in its dot; the ring is the focus.
 */
function SwatchPicker(props: {
  area: Area
  save: (input: { area: string; color: AreaColor }) => void
  onClose: () => void
}): ReactElement {
  const { area, save, onClose } = props
  const [focused, setFocused] = useState(() => AREA_COLORS.indexOf(area.color))
  const group = useRef<HTMLDivElement>(null)
  // Opened by the owner's press on the colour: the focus goes to the picked swatch.
  useEffect(() => {
    group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
  }, [])
  const move = (to: number) => {
    const n = AREA_COLORS.length
    const next = ((to % n) + n) % n
    setFocused(next)
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -PER_ROW,
      ArrowDown: PER_ROW,
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      move(e.key === 'Home' ? 0 : AREA_COLORS.length - 1)
    } else if (Object.hasOwn(step, e.key)) {
      e.preventDefault()
      move(focused + (step[e.key] ?? 0))
    }
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={`Colour for ${area.name}`}
      onKeyDown={onKeyDown}
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${String(PER_ROW)}, 28px)`,
        gap: 4,
        margin: '4px 0 6px 34px',
        padding: 6,
        width: 'fit-content',
        borderRadius: 10,
        background: 'var(--wb-track)',
        border: '1px solid var(--wb-card-border)',
      }}
    >
      {AREA_COLORS.map((c, i) => (
        <Swatch
          key={c}
          color={c}
          checked={c === area.color}
          tabbable={i === focused}
          onFocus={() => {
            setFocused(i)
          }}
          onPick={() => {
            if (c !== area.color) save({ area: area.id, color: c })
            onClose()
          }}
        />
      ))}
    </div>
  )
}

function Swatch(props: {
  color: AreaColor
  checked: boolean
  tabbable: boolean
  onFocus: () => void
  onPick: () => void
}): ReactElement {
  const ring = useFocusRing()
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.checked}
      aria-label={colourWord(props.color)}
      title={colourWord(props.color)}
      tabIndex={props.tabbable ? 0 : -1}
      onClick={props.onPick}
      onFocus={(e) => {
        ring.focus.onFocus(e)
        props.onFocus()
      }}
      onBlur={ring.focus.onBlur}
      style={{
        ...plain,
        display: 'grid',
        placeItems: 'center',
        width: 28,
        height: 28,
        borderRadius: 14,
        ...ring.ring,
      }}
    >
      <span
        aria-hidden
        style={{
          display: 'grid',
          placeItems: 'center',
          width: 16,
          height: 16,
          borderRadius: 8,
          background: AREA_HEX[props.color],
          color: 'white',
          fontSize: 10,
          lineHeight: 1,
          textShadow: '0 0 2px rgba(0, 0, 0, 0.6)',
        }}
      >
        {props.checked ? '✓' : ''}
      </span>
    </button>
  )
}
