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

/** A product name on one line, cut with an ellipsis; the full name is its title. */
export const name: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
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
