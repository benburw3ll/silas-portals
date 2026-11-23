// A person's card: everything kept about one person and their plain notes, with Gift ideas (from
// the notes, on a press only), Edit, Archive and Delete. It opens in place of the list in the
// pane, and beside it on the wide page. docs/design/people.md has the words; every day and age
// comes from dates.ts.
import { useAction, useQuery } from '@silas/sdk/react'
import type { ActionContract } from '@silas/sdk'
import { Button, Card, Num, Toggle } from '@silas/ui'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import {
  circles,
  find,
  get,
  giftIdeas,
  list,
  MAX_NAME_CHARS,
  MAX_NOTE_CHARS,
  note,
  remove,
  removeNote,
  upcoming,
  update,
  updated,
  type Birthday,
  type Note,
  type PersonCard,
} from '../contract.ts'
import { birthdayLabel, daysBetween, fullDay, nextBirthday, turns } from '../dates.ts'
import {
  cap,
  ellipsis,
  failure,
  field,
  messageOf,
  muted,
  number,
  plainList,
  quiet,
  row,
  secondary,
  stack,
} from './card-look.ts'
import { draftOf, draftPatch, PersonFields, type PersonDraft } from './fields.tsx'

export interface PersonViewProps {
  /** The person to show; the card loads them with people.get. */
  id: string
  /** The owner's day, from people.list. */
  today: string
  /** Back to the list (Escape too). Left out on the wide page, where the card sits beside the list. */
  onBack?: () => void
  /** Called once the person is deleted, so the list closes the card. */
  onGone: () => void
}

/** A change to a person: the card, the lists, the birthdays and the circles are read again. */
const useChange = <C extends ActionContract>(action: C) =>
  useAction(action, { invalidates: [get, list, upcoming, circles, find] })

/** "Delete Person A and their 3 notes? This can't be undone." */
export function deleteQuestion(name: string, notes: number): string {
  const what =
    notes === 0 ? name : `${name} and their ${String(notes)} ${notes === 1 ? 'note' : 'notes'}`
  return `Delete ${what}? This can't be undone.`
}

/**
 * "15 Apr · turns 31 in 144 days" with a year, "15 Apr" without one: never an age without a year.
 * The day, the age and the days in the number face.
 */
export function BirthdayLine({ birthday, today }: { birthday: Birthday; today: string }) {
  const on = nextBirthday(birthday, today)
  const age = turns(birthday, on)
  const n = daysBetween(today, on)
  return (
    <p data-birthday-line="" style={{ margin: 0, fontSize: 13, color: 'var(--wb-text)' }}>
      <Num>{birthdayLabel(birthday)}</Num>
      {age !== null && (
        <>
          {' · turns '}
          <Num>{age}</Num>
          {n === 0 ? (
            ' today'
          ) : (
            <>
              {' in '}
              <Num>{n}</Num>
              {n === 1 ? ' day' : ' days'}
            </>
          )}
        </>
      )}
    </p>
  )
}

/**
 * A field the owner is typing in, or a button asking "Yes, delete it": Escape there is its own,
 * never Back.
 */
const ownsEscape = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.matches('input, textarea, select, [contenteditable], [data-asking]')

type Mode = 'view' | 'edit' | 'confirm'

/** The card. Another person is a new card: no Edit or question carries over to them. */
export function PersonView(props: PersonViewProps): ReactElement {
  return <OnePerson key={props.id} {...props} />
}

function OnePerson({ id, today, onBack, onGone }: PersonViewProps): ReactElement {
  const card = useQuery(get, { id }, { refreshOn: [updated] })
  const [mode, setMode] = useState<Mode>('view')
  const heading = useRef<HTMLHeadingElement>(null)
  const focused = useRef(false)
  const loaded = card.data !== undefined

  // In the pane the card opens in place of the list: the keyboard lands on its name.
  useEffect(() => {
    if (!loaded || onBack === undefined || focused.current) return
    focused.current = true
    heading.current?.focus()
  }, [loaded, onBack])

  // Escape closes the question or the form first, then goes back. A capture listener, so the
  // focus page's own Escape (which closes the body) sees it handled.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || ownsEscape(e.target)) return
      if (mode !== 'view') {
        e.preventDefault()
        setMode('view')
        return
      }
      if (onBack === undefined) return
      e.preventDefault()
      onBack()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
    }
  }, [mode, onBack])

  const back =
    onBack === undefined ? null : (
      <Button style={quiet} aria-label="Back to everyone" onClick={onBack}>
        ‹ Back
      </Button>
    )

  if (card.data === undefined) {
    const gone = card.error?.status === 404
    return (
      <article data-person={id} style={stack(10)}>
        {back !== null && <div style={row}>{back}</div>}
        {card.error === null ? (
          <p style={muted}>Loading…</p>
        ) : gone ? (
          <p style={muted}>This person isn't here any more.</p>
        ) : (
          <p role="alert" style={failure}>
            {messageOf(card.error)}
          </p>
        )}
      </article>
    )
  }
  return (
    <Loaded
      p={card.data}
      today={today}
      mode={mode}
      setMode={setMode}
      back={back}
      heading={heading}
      onGone={onGone}
    />
  )
}

function Loaded(props: {
  p: PersonCard
  today: string
  mode: Mode
  setMode: (m: Mode) => void
  back: ReactNode
  heading: RefObject<HTMLHeadingElement | null>
  onGone: () => void
}) {
  const { p, today, mode, setMode } = props
  const archiving = useChange(update)
  // Asked on a press only, never on open; nothing is saved.
  const ideas = useAction(giftIdeas)
  const archived = p.archivedAt !== null
  const headingId = useId()
  return (
    <article aria-labelledby={headingId} data-person={p.id} style={stack(12)}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        {props.back}
        {mode === 'view' && (
          <div style={{ ...row, gap: 2, marginLeft: 'auto' }}>
            {p.noteCount > 0 && (
              <Button
                style={quiet}
                disabled={ideas.isPending}
                title="Gift ideas from their notes"
                onClick={() => {
                  ideas.mutate({ personId: p.id })
                }}
              >
                Gift ideas
              </Button>
            )}
            <Button
              style={quiet}
              onClick={() => {
                setMode('edit')
              }}
            >
              Edit
            </Button>
            <Button
              style={quiet}
              disabled={archiving.isPending}
              title={
                archived
                  ? 'Back in the lists and the birthday texts'
                  : 'Kept, but out of the lists and the birthday texts'
              }
              onClick={() => {
                archiving.mutate({ id: p.id, archived: !archived })
              }}
            >
              {archived ? 'Bring back' : 'Archive'}
            </Button>
            <Button
              style={quiet}
              onClick={() => {
                setMode('confirm')
              }}
            >
              Delete
            </Button>
          </div>
        )}
      </div>
      {archiving.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(archiving.error)}
        </p>
      )}
      {mode === 'view' && !ideas.isIdle && (
        <GiftIdeas
          pending={ideas.isPending}
          answer={ideas.data}
          error={ideas.error}
          onHide={() => {
            ideas.reset()
          }}
        />
      )}
      {mode === 'confirm' && (
        <ConfirmDelete
          p={p}
          onCancel={() => {
            setMode('view')
          }}
          onGone={props.onGone}
        />
      )}
      {mode === 'edit' ? (
        <EditPerson
          p={p}
          today={today}
          headingId={headingId}
          onDone={() => {
            setMode('view')
          }}
        />
      ) : (
        <Facts p={p} headingId={headingId} heading={props.heading} />
      )}
      {/* While editing, the form holds the birthday: the card would say it twice. */}
      {mode !== 'edit' && <BirthdayCard p={p} today={today} />}
      <Notes p={p} primary={mode === 'view'} />
    </article>
  )
}

/** The name, the nickname after it, then the circle, the day they met and how you know them. */
function Facts({
  p,
  headingId,
  heading,
}: {
  p: PersonCard
  headingId: string
  heading: RefObject<HTMLHeadingElement | null>
}) {
  const archived = p.archivedAt !== null
  const placed = p.circle !== null || p.metOn !== null
  return (
    <header style={stack(4)}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          style={{ ...ellipsis, margin: 0, fontSize: 15, fontWeight: 700, outline: 'none' }}
          title={p.name}
        >
          {p.name}
        </h2>
        {p.nickname !== null && (
          <span style={{ ...muted, ...ellipsis, fontSize: 13 }}>{p.nickname}</span>
        )}
      </div>
      {placed && (
        <p data-placed="" style={secondary}>
          {p.circle !== null && <span>{p.circle}</span>}
          {p.circle !== null && p.metOn !== null && ' · '}
          {p.metOn !== null && (
            <span>
              Met <Num>{fullDay(p.metOn)}</Num>
            </span>
          )}
        </p>
      )}
      {p.howMet !== null && <p style={{ ...secondary, overflowWrap: 'anywhere' }}>{p.howMet}</p>}
      {archived && (
        <p style={muted}>Archived: kept here, but out of the lists and the birthday texts.</p>
      )}
    </header>
  )
}

/** The birthday and its "Birthday text" switch, or a quiet line when there is none yet. */
function BirthdayCard({ p, today }: { p: PersonCard; today: string }) {
  const switching = useChange(update)
  // While the switch saves, it shows where it is going.
  const remind = switching.isPending ? (switching.variables.remind ?? p.remind) : p.remind
  return (
    <Card
      title="Birthday"
      aside={
        p.birthday === null ? undefined : (
          <label style={{ ...row, gap: 6, cursor: 'pointer' }}>
            <span>Birthday text</span>
            <Toggle
              label="Birthday text"
              checked={remind}
              disabled={switching.isPending}
              onChange={(on) => {
                switching.mutate({ id: p.id, remind: on })
              }}
            />
          </label>
        )
      }
    >
      <div style={stack(6)}>
        {p.birthday === null ? (
          <p style={muted}>No birthday yet. Edit adds one, the year only if you know it.</p>
        ) : (
          <BirthdayLine birthday={p.birthday} today={today} />
        )}
        {switching.error !== null && (
          <p role="alert" style={failure}>
            {messageOf(switching.error)}
          </p>
        )}
      </div>
    </Card>
  )
}

/** Edit: the name and every other field in place, saved with people.update (null clears one). */
function EditPerson({
  p,
  today,
  headingId,
  onDone,
}: {
  p: PersonCard
  today: string
  headingId: string
  onDone: () => void
}) {
  const saving = useChange(update)
  const owned = useQuery(circles, {}, { refreshOn: [updated] })
  const [was] = useState<PersonDraft>(() => draftOf(p))
  const [draft, setDraft] = useState<PersonDraft>(was)
  const [name, setName] = useState(p.name)
  const trimmed = name.replace(/\s+/g, ' ').trim()
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (trimmed === '') return
    const patch = draftPatch(draft, was)
    const renamed = trimmed !== p.name
    if (!renamed && Object.keys(patch).length === 0) {
      onDone()
      return
    }
    saving
      .mutateAsync({ id: p.id, ...(renamed ? { name: trimmed } : {}), ...patch })
      .then(onDone)
      .catch(() => {
        // The error shows under the form; the draft stays as typed.
      })
  }
  return (
    <form
      aria-label={`Edit ${p.name}`}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        onDone()
      }}
      style={stack(12)}
    >
      <label style={stack(4)}>
        <span id={headingId} style={cap}>
          Name
        </span>
        <input
          autoComplete="off"
          maxLength={MAX_NAME_CHARS}
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
          style={{ ...field, fontSize: 15, fontWeight: 600 }}
        />
      </label>
      <PersonFields
        value={draft}
        onChange={setDraft}
        circles={owned.data?.circles ?? []}
        today={today}
      />
      <div style={row}>
        <Button type="submit" variant="primary" disabled={trimmed === '' || saving.isPending}>
          {saving.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
      {trimmed === '' && <p style={muted}>A person needs a name.</p>}
      {saving.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(saving.error)}
        </p>
      )}
    </form>
  )
}

/** Delete asks first, in plain words, with how many notes go with the person. */
function ConfirmDelete({
  p,
  onCancel,
  onGone,
}: {
  p: PersonCard
  onCancel: () => void
  onGone: () => void
}) {
  // No get to read again: the person is gone, and the card closes.
  const removing = useAction(remove, { invalidates: [list, upcoming, circles, find] })
  // The keyboard lands on Cancel, so Enter never deletes by accident.
  const box = useRef<HTMLElement>(null)
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('[data-cancel]')?.focus()
  }, [])
  const question = deleteQuestion(p.name, p.noteCount)
  return (
    <section
      ref={box}
      role="group"
      aria-label={question}
      data-confirm-delete=""
      style={{
        ...stack(10),
        padding: '10px 12px 12px',
        borderRadius: 8,
        border: '1px solid var(--wb-card-border)',
        background: 'var(--wb-card-bg)',
      }}
    >
      <p style={{ margin: 0, fontSize: 13, color: 'var(--wb-text)' }}>{question}</p>
      <div style={row}>
        <Button
          variant="primary"
          disabled={removing.isPending}
          onClick={() => {
            removing
              .mutateAsync({ id: p.id })
              .then(onGone)
              .catch(() => {
                // Said under the buttons.
              })
          }}
        >
          Delete
        </Button>
        <Button data-cancel="" disabled={removing.isPending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {removing.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(removing.error)}
        </p>
      )}
    </section>
  )
}

/** What people.giftIdeas answers the body: the ideas, how many notes they came from, or why none. */
interface GiftAnswer {
  ideas: readonly string[]
  from: number
  reason?: string | undefined
}

/**
 * Gift ideas under the buttons, from the notes: the ideas and "From 3 notes", or the answer's
 * reason when there are none. Nothing is saved; Hide puts it away.
 */
function GiftIdeas(props: {
  pending: boolean
  answer: GiftAnswer | undefined
  error: unknown
  onHide: () => void
}) {
  const { answer } = props
  return (
    <Card
      title="Gift ideas"
      aside={
        props.pending ? undefined : (
          <Button style={quiet} onClick={props.onHide}>
            Hide
          </Button>
        )
      }
    >
      <div data-gift-ideas="" style={stack(8)}>
        {props.pending ? (
          <p style={muted}>Reading the notes…</p>
        ) : props.error !== null ? (
          <p role="alert" style={failure}>
            {messageOf(props.error)}
          </p>
        ) : answer === undefined ? null : answer.ideas.length === 0 ? (
          <p style={muted}>{answer.reason ?? 'No gift ideas from these notes.'}</p>
        ) : (
          <>
            <ul style={{ ...plainList, ...stack(4) }}>
              {answer.ideas.map((idea, i) => (
                <li
                  // Ideas may repeat word for word; the place keeps each row its own.
                  key={`${String(i)}:${idea}`}
                  style={{ fontSize: 13, color: 'var(--wb-text)', overflowWrap: 'anywhere' }}
                >
                  {idea}
                </li>
              ))}
            </ul>
            <p style={muted}>
              From <Num>{answer.from}</Num> {answer.from === 1 ? 'note' : 'notes'}
            </p>
          </>
        )}
      </div>
    </Card>
  )
}

/** The notes, newest first, each with its day, and the add-note row. */
function Notes({ p, primary }: { p: PersonCard; primary: boolean }) {
  return (
    <Card title="Notes" aside={p.noteCount > 0 ? <Num>{p.noteCount}</Num> : undefined}>
      <div style={stack(10)}>
        <AddNote personId={p.id} primary={primary} />
        {p.notes.length === 0 ? (
          <p style={muted}>No notes yet. What they like, what they said, what they want.</p>
        ) : (
          <ul style={{ ...plainList, ...stack(0) }}>
            {p.notes.map((n) => (
              <NoteRow key={n.id} n={n} />
            ))}
          </ul>
        )}
        {p.noteCount > p.notes.length && (
          <p style={muted}>
            The newest <Num>{p.notes.length}</Num> of <Num>{p.noteCount}</Num> notes.
          </p>
        )}
      </div>
    </Card>
  )
}

/** One line for a note and Add; Enter adds it. A note is plain: gift ideas come from it later. */
function AddNote({ personId, primary }: { personId: string; primary: boolean }) {
  const noting = useAction(note, { invalidates: [get, find] })
  const [text, setText] = useState('')
  const body = text.trim()
  // The field clears at once; a note that fails comes back, unless something new is typed.
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (body === '') return
    const line = text
    setText('')
    noting.mutateAsync({ personId, text: body }).catch(() => {
      setText((now) => (now === '' ? line : now))
    })
  }
  return (
    <form aria-label="Add a note" onSubmit={submit} style={stack(6)}>
      <div style={row}>
        <input
          aria-label="Note"
          placeholder="Something they said or like"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={MAX_NOTE_CHARS}
          value={text}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || text === '') return
            e.preventDefault()
            setText('')
          }}
          style={{ ...field, flex: '1 1 200px' }}
        />
        <Button type="submit" variant={primary ? 'primary' : 'default'} disabled={body === ''}>
          Add
        </Button>
      </div>
      {noting.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(noting.error)}
        </p>
      )}
    </form>
  )
}

/** A note: its words, its day, and Delete, which asks once on itself. */
function NoteRow({ n }: { n: Note }) {
  const dropping = useAction(removeNote, { invalidates: [get, find] })
  const [sure, setSure] = useState(false)
  const short = n.text.length > 40 ? `${n.text.slice(0, 39).trimEnd()}…` : n.text
  return (
    <li
      data-note={n.id}
      style={{ ...stack(4), padding: '8px 0', borderTop: '1px solid var(--wb-card-border)' }}
    >
      <p
        style={{
          margin: 0,
          fontSize: 13,
          color: 'var(--wb-text)',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {n.text}
      </p>
      <div style={{ ...row, gap: 8 }}>
        <span style={{ ...muted, ...number }}>{fullDay(n.day)}</span>
        <Button
          style={{ ...quiet, marginLeft: 'auto' }}
          aria-label={sure ? 'Yes, delete the note' : `Delete the note "${short}"`}
          data-asking={sure ? '' : undefined}
          disabled={dropping.isPending}
          onClick={() => {
            if (sure) dropping.mutate({ noteId: n.id })
            else setSure(true)
          }}
          onBlur={() => {
            setSure(false)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !sure) return
            e.preventDefault()
            setSure(false)
          }}
        >
          {sure ? 'Yes, delete it' : 'Delete'}
        </Button>
      </div>
      {dropping.error !== null && (
        <p role="alert" style={failure}>
          {messageOf(dropping.error)}
        </p>
      )}
    </li>
  )
}
