// Add a person: one row, the name first, and Enter saves with the name alone. "More" opens the
// rest (the card's own form, ui/fields.tsx) and a first note, in a box of its own under the row;
// whatever is left empty stays unset. The name field, and More with what it held, clear at once
// so the next one can be typed while this one saves; one that fails comes back, unless the next
// one was started. Once saved, one muted line says who was added, with a way to their card, so a
// name added alone is a press away from its birthday. No autoFocus: the body never grabs the
// keyboard.
import { squash } from '@silas/sdk'
import { Button } from '@silas/ui'
import { useLayoutEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { add, MAX_NAME_CHARS, MAX_NOTE_CHARS, type Circle } from '../contract.ts'
import { draftInput, EMPTY_DRAFT, PersonFields, type PersonDraft } from './fields.tsx'
import { alertLine, field, heading, muted, quiet, stack, useChange } from './pieces.tsx'

/** "More": the rest of the form, set apart from the lists under it. */
const moreBox: CSSProperties = {
  ...stack(10),
  padding: '10px 12px 12px',
  borderRadius: 8,
  border: '1px solid var(--wb-card-border)',
  background: 'var(--wb-card-bg)',
}

/** A button that reads as the words of a sentence. */
const linkButton: CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  color: 'var(--wb-text)',
  textDecoration: 'underline',
  textUnderlineOffset: 2,
}

export function AddPerson(props: {
  circles: readonly Circle[]
  today: string
  /** Opens a card: the "Added Person A" line's way to the person just added. */
  onOpen?: (id: string) => void
}) {
  const [name, setName] = useState('')
  const [more, setMore] = useState(false)
  const [draft, setDraft] = useState<PersonDraft>(EMPTY_DRAFT)
  const [note, setNote] = useState('')
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null)
  const adding = useChange(add)
  const clean = squash(name)
  // The form as it stands now (kept as each render commits), for an add that fails after the
  // next one was started.
  const form = useRef({ name, draft, note })
  useLayoutEffect(() => {
    form.current = { name, draft, note }
  })

  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (clean === '') return
    const kept = { name, more, draft, note }
    const first = note.trim()
    const input = {
      name: clean,
      ...(more ? draftInput(draft) : {}),
      ...(more && first !== '' ? { note: first } : {}),
    }
    // What More held is this person's, so it leaves with the name: the next one starts blank.
    setName('')
    if (more) {
      setDraft(EMPTY_DRAFT)
      setNote('')
      setMore(false)
    }
    adding
      .mutateAsync(input)
      .then((p) => {
        setAdded({ id: p.id, name: p.name })
      })
      .catch(() => {
        // It comes back as typed, but never over the next one.
        const now = form.current
        if (now.name !== '') return
        if (!kept.more) {
          setName(kept.name)
          return
        }
        if (now.draft !== EMPTY_DRAFT || now.note !== '') return
        setName(kept.name)
        setDraft(kept.draft)
        setNote(kept.note)
        setMore(true)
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
        <div data-add-more="" style={moreBox}>
          <PersonFields
            value={draft}
            onChange={setDraft}
            circles={props.circles}
            today={props.today}
          />
          <label style={stack(4)}>
            <span style={heading}>First note</span>
            <textarea
              aria-label="First note"
              placeholder="Something they said or like, if there is one"
              maxLength={MAX_NOTE_CHARS}
              rows={2}
              value={note}
              onChange={(e) => {
                setNote(e.currentTarget.value)
              }}
              style={{ ...field, resize: 'vertical' }}
            />
          </label>
        </div>
      )}
      {added !== null && adding.error === null && (
        <p data-added="" style={muted}>
          Added {added.name}.
          {props.onOpen !== undefined && (
            <>
              {' '}
              <button
                type="button"
                style={linkButton}
                onClick={() => {
                  props.onOpen?.(added.id)
                }}
              >
                Open their card
              </button>
            </>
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
