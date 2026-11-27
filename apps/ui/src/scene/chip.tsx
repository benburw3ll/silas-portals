// The status chip's list (the owner's finding, 2026-11-27: a red "1 RED" could not be pressed and
// did not say what it meant; docs/design/desktop-console.md section 6). While the chip counts
// portals, red or waiting, it is a button: a press shows under it, at once, what it counts and
// why, a row a portal with its name and its own line, and each row opens that portal. Escape, a
// press outside, the window losing the keyboard, a pick and the console closing close it. In the
// page's memory only: nothing is sent, stored or said anywhere else.
import { LineText } from '@silas/ui'
import { useEffect, useId, useState, type CSSProperties, type RefObject } from 'react'
import styles from './Console.module.css'
import type { Portal } from './data.ts'
import { GlyphIcon } from './glyphs.tsx'
import { reasonOf, type ConsoleStatus } from './status.ts'

/** The list's title, by the chip's level. */
export const chipListTitle = (level: ConsoleStatus['level']) =>
  level === 'red' ? 'What’s red' : 'What’s waiting'

/** The chip's name as a button: how many, and that a press shows which ("1 red: show what"). */
export const chipLabel = (status: Pick<ConsoleStatus, 'level' | 'counted'>) =>
  `${String(status.counted.length)} ${status.level === 'red' ? 'red' : 'waiting'}: show what`

export interface ChipList {
  /** The list is open. */
  shown: boolean
  /** The list's id, for the chip's `aria-controls`. */
  id: string
  toggle: () => void
  close: () => void
}

/**
 * The list's open state: shut when the console closes or the chip counts nothing any more, and
 * never opened by anything but the chip. A press outside the chip and the list (their elements,
 * `chip` and `list`), or the window losing the keyboard (a press in a body's window or the
 * prompt's), shuts it.
 */
export function useChipList(
  counted: number,
  consoleOpen: boolean,
  chip: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
): ChipList {
  const id = useId()
  const [shown, setShown] = useState(false)
  const [wasOpen, setWasOpen] = useState(consoleOpen)
  if (wasOpen !== consoleOpen) {
    setWasOpen(consoleOpen)
    if (!consoleOpen) setShown(false)
  }
  if (shown && counted === 0) setShown(false)
  useEffect(() => {
    if (!shown) return
    const press = (e: Event) => {
      const at = e.target
      if (at instanceof Node && (list.current?.contains(at) || chip.current?.contains(at))) return
      setShown(false)
    }
    const away = () => {
      setShown(false)
    }
    document.addEventListener('pointerdown', press, true)
    window.addEventListener('blur', away)
    return () => {
      document.removeEventListener('pointerdown', press, true)
      window.removeEventListener('blur', away)
    }
  }, [shown, chip, list])
  return {
    shown,
    id,
    toggle: () => {
      setShown((s) => !s)
    },
    close: () => {
      setShown(false)
    },
  }
}

/**
 * The list under the chip: its title, then a row per portal the chip counts, in rail order, with
 * its glyph, its name and its own line in its tone. A kept portal's body is on the desktop
 * already, so its row only closes the list, as its rail row opens nothing.
 */
export function ChipListPanel({
  status,
  list,
  listRef,
  kept,
  style,
  onOpen,
}: {
  status: Pick<ConsoleStatus, 'level' | 'counted'>
  list: ChipList
  listRef: RefObject<HTMLDivElement | null>
  kept: readonly string[]
  style: CSSProperties
  onOpen: (id: string) => void
}) {
  const titleId = `${list.id}-title`
  return (
    <div
      ref={listRef}
      id={list.id}
      role="dialog"
      aria-labelledby={titleId}
      className={styles.chipList}
      style={style}
    >
      <p id={titleId} className={styles.cap}>
        {chipListTitle(status.level)}
      </p>
      <ul>
        {status.counted.map((p: Portal) => {
          const reason = reasonOf(p)
          return (
            <li key={p.id}>
              <button
                type="button"
                className={styles.chipRow}
                data-chip-row={p.id}
                aria-label={reason === '' ? p.name : `${p.name}: ${reason}`}
                onClick={() => {
                  list.close()
                  if (!kept.includes(p.id)) onOpen(p.id)
                }}
              >
                <GlyphIcon name={p.glyph} size={16} />
                <span className={styles.chipWhy}>
                  <b>{p.name}</b>
                  {reason !== '' && (
                    <span data-tone={p.state.tone}>
                      <LineText text={reason} />
                    </span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
