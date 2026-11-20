// Patterns: the one finding card the body shows (with its buttons), and the full panel (findings,
// notes, "What am I missing?"). Builder 4 (panels) owns this file; the lead wrote the props.
import type { ReactElement } from 'react'
import type { Area, Finding, Task } from '../contract.ts'

/** The one finding in the body, with its buttons (Shrink, Park a week, Use 30, Not useful...). */
export function FindingCard(_props: {
  finding: Finding
  areas: Area[]
  tasks: Task[]
}): ReactElement {
  return <p>Finding</p>
}

/** The full page's right column: findings, notes and "What am I missing?". */
export function PatternsPanel(_props: { areas: Area[] }): ReactElement {
  return <p>Patterns</p>
}
