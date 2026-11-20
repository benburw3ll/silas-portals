// Photo to list: choose or take a photo, downsize it in the browser, send it to todo.fromPhoto,
// then show the tips and the tasks (the first three ticked) with "Add n tasks" and "Start the
// first one". Builder 4 (panels) owns this file; the lead wrote the props.
import type { ReactElement } from 'react'
import type { Area } from '../contract.ts'

export function PhotoPanel(_props: { areas: Area[]; onDone: () => void }): ReactElement {
  return <p>Photo to list</p>
}
