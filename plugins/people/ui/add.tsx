// Add a person: one row, the name first, and Enter saves with the name alone. "More" opens the
// rest (the card's own form, ui/fields.tsx) and a first note; whatever is left empty stays unset.
// The name field clears at once so the next one can be typed while this one saves; a name that
// fails comes back. No autoFocus: the body never grabs the keyboard.
import { Button } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { add, MAX_NAME_CHARS, MAX_NOTE_CHARS, type Circle } from '../contract.ts'
import { draftInput, EMPTY_DRAFT, PersonFields, type PersonDraft } from './fields.tsx'
import { alertLine, field, quiet, stack, useChange } from './pieces.tsx'

/** A name on one line: its spaces trimmed and collapsed. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

export function AddPerson(props: { circles: readonly Circle[]; today: string }) {
  const [name, setName] = useState('')
  const [more, setMore] = useState(false)
  const [draft, setDraft] = useState<PersonDraft>(EMPTY_DRAFT)
  const [note, setNote] = useState('')
  const adding = useChange(add)
  const clean = oneLine(name)

  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (clean === '') return
    const typed = name
    const first = note.trim()
    const input = {
      name: clean,
      ...(more ? draftInput(draft) : {}),
      ...(more && first !== '' ? { note: first } : {}),
    }
    setName('')
    adding
      .mutateAsync(input)
      .then(() => {
        if (!more) return
        setDraft(EMPTY_DRAFT)
        setNote('')
        setMore(false)
      })
      .catch(() => {
        setName((now) => (now === '' ? typed : now))
      })
  }

  return (
    <form aria-label="Add a person" onSubmit={submit} style={stack(8)}>
      <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <input
          aria-label="Name"
          placeholder="Add a person by name"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={MAX_NAME_CHARS}
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || name === '') return
            e.preventDefault()
            setName('')
          }}
          style={{ ...field, flex: '1 1 auto' }}
        />
        <Button
          style={quiet}
          aria-expanded={more}
          onClick={() => {
            setMore(!more)
          }}
        >
          More
        </Button>
        <Button type="submit" variant="primary" disabled={clean === ''}>
          Add
        </Button>
      </div>
      {more && (
        <div data-add-more="" style={stack(8)}>
          <PersonFields
            value={draft}
            onChange={setDraft}
            circles={props.circles}
            today={props.today}
          />
          <textarea
            aria-label="First note"
            placeholder="A first note, if there is one"
            maxLength={MAX_NOTE_CHARS}
            rows={2}
            value={note}
            onChange={(e) => {
              setNote(e.currentTarget.value)
            }}
            style={{ ...field, resize: 'vertical' }}
          />
        </div>
      )}
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </form>
  )
}
