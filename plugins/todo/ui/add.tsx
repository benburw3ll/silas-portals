// The add line at the top of the body: one line is a task, and it never refuses. It goes on the
// day being looked at (today when that is today or a past day). No autoFocus: the body never
// grabs the keyboard.
import { Button } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { add, MAX_TITLE_CHARS, type Board } from '../contract.ts'
import { useChange } from './hooks.ts'
import { alertLine, field } from './styles.ts'

export function AddLine({ b, viewDay }: { b: Board; viewDay: string }) {
  const [text, setText] = useState('')
  const adding = useChange(add)
  const title = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS)
  // A brain dump: the field clears at once, so the next line can be typed while this one saves.
  // A line that fails comes back into the field, unless something new is already typed there.
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (title === '') return
    const line = text
    setText('')
    const day = viewDay > b.day ? { day: viewDay } : {}
    adding.mutateAsync({ title, ...day }).catch(() => {
      setText((now) => (now === '' ? line : now))
    })
  }
  return (
    <form aria-label="Add a task" onSubmit={submit} style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <input
          aria-label="Add a task"
          placeholder="Add a task"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={MAX_TITLE_CHARS + 60}
          value={text}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || text === '') return
            e.preventDefault()
            setText('')
          }}
          style={{ ...field, flex: 1, fontSize: 14, padding: '8px 10px' }}
        />
        <Button type="submit" disabled={title === ''}>
          Add
        </Button>
      </div>
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </form>
  )
}
