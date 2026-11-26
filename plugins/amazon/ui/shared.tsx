// What the Amazon widget's cards share: a few styles, the overview's type and useKept.
import { useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import type { overview } from '../contract.ts'

export type Overview = z.output<(typeof overview)['output']>

/** The value, or the last one it had while a new one loads, so a list keeps its place. */
export function useKept<T>(value: T | undefined): T | undefined {
  const [kept, setKept] = useState(value)
  if (value !== undefined && value !== kept) setKept(value)
  return value ?? kept
}

export const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }

/** A list with no bullets, its rows apart by a hairline. */
export const list: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

/** One row: the words on the left take the room, the controls stay their size. */
export const row: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
}

/**
 * Words that can be long, such as what the owner typed in a search: they wrap at spaces, and a
 * word longer than the line (a model code, a pasted link) breaks anywhere, so no line sets the
 * body's narrowest width, which the console's pane hears (#1270). Never on a box that holds a
 * button: its label would break too.
 */
export const anywhere: CSSProperties = { minWidth: 0, overflowWrap: 'anywhere' }

/** The prefixed box a line clamp needs: still the one Chromium clamps lines in. */
const clampBox = { display: '-webkit-box', WebkitBoxOrient: 'vertical' } as const

/**
 * A product name, which can run to 200 characters: it wraps, and is cut after two lines between
 * words with the full name as its title, shown on hover. One line that never wrapped made the
 * body over 1000 px wide in the console's 655 px pane (#1270).
 */
export const name: CSSProperties = {
  ...anywhere,
  ...clampBox,
  WebkitLineClamp: 2,
  overflow: 'hidden',
}

export const grow: CSSProperties = { flex: 1, minWidth: 0 }

export const numbers: CSSProperties = { fontFamily: 'var(--wb-font-number)' }

export const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '4px 8px',
  borderRadius: 'var(--wb-control-radius)',
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text)',
  font: 'inherit',
}
