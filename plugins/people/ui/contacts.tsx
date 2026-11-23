// Import contacts (#1008, #1129): the owner picks a contacts file (vCard, .vcf) and it is read
// here, in the body, with ../vcard.ts: the file's text never goes to core. The preview shows who
// was found, those with a birthday first and ticked, those without one unticked under "No
// birthday in the file", each with what adding them would do ("new", "fills a birthday", "already
// here", from the same plan the server runs) and how many details the card has ("2 phones ·
// 1 address"). One switch for the whole file, "Bring their details", on by default. "Add <n>"
// sends only the ticked people's name, nickname and birthday, and their details while the switch
// is on, to people.import, MAX_IMPORT_PEOPLE at a time; the result line adds the answers up.
// The year a birthday may not pass is the server's `today`, never this window's clock.
import { Button, Num, Toggle } from '@silas/ui'
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  DETAIL_KINDS,
  importPeople,
  MAX_IMPORT_PEOPLE,
  type DetailKind,
  type ImportDetail,
  type ImportPerson,
  type Person,
} from '../contract.ts'
import { birthdayLabel } from '../dates.ts'
import { parseVcards, planImport, stepLabel, type ImportStep, type VcardPerson } from '../vcard.ts'
import {
  alertLine,
  ellipsis,
  heading,
  muted,
  number,
  plainList,
  quiet,
  stack,
  useChange,
} from './pieces.tsx'

/** One person the file had, and what adding them would do. */
interface Row {
  person: VcardPerson
  step: ImportStep
}

interface Preview {
  rows: Row[]
  /** How many of `rows` have a birthday: they come first. */
  dated: number
  ticked: boolean[]
  noName: number
  badBirthdays: number
}

type Note =
  | { kind: 'reading' }
  | { kind: 'empty'; text: string }
  | { kind: 'sending'; text: string }
  | { kind: 'done'; added: number; filled: number; skipped: number; birthdays: boolean }
  | { kind: 'error'; text: string }

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`

/** The counts only, of what the file had that can't come in: "2 cards without a name left out". */
function countsLine(noName: number, badBirthdays: number): string | null {
  const parts = [
    noName > 0 ? `${plural(noName, 'card', 'cards')} without a name left out` : null,
    badBirthdays > 0
      ? `${plural(badBirthdays, 'birthday', 'birthdays')} could not be read, so ${badBirthdays === 1 ? 'that person comes' : 'those people come'} in without one`
      : null,
  ].filter((p) => p !== null)
  return parts.length === 0 ? null : `${parts.join('; ')}.`
}

/**
 * The preview of a parsed file against the people already here (archived too): the birthdays
 * first, each group in the file's order, planned in that order so a name the file has twice is
 * spoken for by its row with a birthday. Rows with a birthday start ticked, unless already here.
 */
export function previewOf(
  people: readonly VcardPerson[],
  known: readonly Person[],
): Pick<Preview, 'rows' | 'dated' | 'ticked'> {
  const ordered = [
    ...people.filter((p) => p.birthday !== null),
    ...people.filter((p) => p.birthday === null),
  ]
  const steps = planImport(known, ordered)
  const rows = ordered.map((person, i): Row => ({
    person,
    step: steps[i] ?? { kind: 'skip', personId: null, details: [] },
  }))
  return {
    rows,
    dated: people.filter((p) => p.birthday !== null).length,
    ticked: rows.map((r) => r.person.birthday !== null && r.step.kind !== 'skip'),
  }
}

/**
 * What reaches people.import of a row: the name, the nickname and the birthday, and the card's
 * details only when the owner brings them. Nothing else of a card.
 */
export const importInput = (p: VcardPerson, bringDetails: boolean): ImportPerson => ({
  name: p.name,
  nickname: p.nickname,
  birthday: p.birthday,
  ...(bringDetails && p.details.length > 0 ? { details: p.details } : {}),
})

/** Each kind counted in a row: "1 address", "2 phones". */
const KIND_COUNT: Record<DetailKind, readonly [string, string]> = {
  address: ['address', 'addresses'],
  phone: ['phone', 'phones'],
  email: ['email', 'emails'],
  date: ['date', 'dates'],
  link: ['link', 'links'],
  other: ['other', 'others'],
}

/** A card's details by kind, in the card's order of kinds: "2 phones · 1 address"; '' for none. */
export function detailCounts(details: readonly ImportDetail[]): string {
  return DETAIL_KINDS.map((kind) => {
    const n = details.filter((d) => d.kind === kind).length
    return n === 0 ? null : plural(n, ...KIND_COUNT[kind])
  })
    .filter((part) => part !== null)
    .join(' · ')
}

const scroller: CSSProperties = {
  ...stack(12),
  maxHeight: 320,
  overflowY: 'auto',
  padding: '8px 10px',
  borderRadius: 8,
  border: '1px solid var(--wb-card-border)',
}
const rowGrid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) auto auto',
  columnGap: 10,
  alignItems: 'center',
  minHeight: 30,
  fontSize: 13,
  cursor: 'pointer',
}

function Group(props: {
  title: string
  rows: readonly { row: Row; at: number }[]
  ticked: readonly boolean[]
  onTick: (at: number[], on: boolean) => void
  /** Whether the details come too: their counts show only then. */
  details: boolean
}) {
  if (props.rows.length === 0) return null
  // "Tick all" leaves the people already here as they are.
  const open = props.rows.filter(({ row }) => row.step.kind !== 'skip').map(({ at }) => at)
  const all = open.length > 0 && open.every((at) => props.ticked[at] === true)
  return (
    <section aria-label={props.title} style={stack(4)}>
      <h4 style={heading}>
        <span style={ellipsis}>{props.title}</span>
        <Num>{props.rows.length}</Num>
        {open.length > 0 && (
          <Button
            style={{ ...quiet, marginLeft: 'auto', textTransform: 'none', letterSpacing: 0 }}
            onClick={() => {
              props.onTick(open, !all)
            }}
          >
            {all ? 'Untick all' : 'Tick all'}
          </Button>
        )}
      </h4>
      <ul style={plainList}>
        {props.rows.map(({ row, at }) => {
          const counts = props.details ? detailCounts(row.person.details) : ''
          return (
            <li key={at} data-import-row={at}>
              <label style={rowGrid}>
                <input
                  type="checkbox"
                  checked={props.ticked[at] === true}
                  onChange={(e) => {
                    props.onTick([at], e.currentTarget.checked)
                  }}
                  style={{ margin: 0, accentColor: 'var(--wb-tone-info)' }}
                />
                <span style={{ display: 'grid', minWidth: 0 }}>
                  <span style={{ ...ellipsis, color: 'var(--wb-text)' }}>
                    {row.person.name}
                    {row.person.nickname !== null && (
                      <span style={{ color: 'var(--wb-text-muted)' }}> {row.person.nickname}</span>
                    )}
                  </span>
                  {counts !== '' && (
                    <span data-detail-counts="" style={{ ...muted, ...ellipsis }}>
                      {counts}
                    </span>
                  )}
                </span>
                <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-secondary)' }}>
                  {row.person.birthday === null ? '' : birthdayLabel(row.person.birthday)}
                </span>
                <span style={{ ...muted, minWidth: 96, textAlign: 'right' }}>
                  {stepLabel(row.step)}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Where each phone's contacts come out as a .vcf file, in plain words. */
function HowTo() {
  return (
    <div style={stack(4)} data-import-howto="">
      <p style={muted}>Where to get the file:</p>
      <ul style={{ ...muted, margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
        <li>
          iPhone (iCloud): on icloud.com, open Contacts, select everyone, then choose Export vCard.
        </li>
        <li>Google Contacts: on contacts.google.com, choose Export, then vCard.</li>
        <li>
          Android: in the Contacts app, find Export (often under Manage contacts) and save a .vcf
          file.
        </li>
      </ul>
      <p style={muted}>
        The file is read here. Only the people you tick come in: their names, nicknames and
        birthdays, and their addresses, phones, emails, links and dates unless you switch Bring
        their details off. Notes, photos and anything else on a card stay out.
      </p>
    </div>
  )
}

export function ImportContacts(props: { known: readonly Person[]; today: string }) {
  const run = useChange(importPeople)
  const picker = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  // One switch for the whole file, on by default: the card's details come with the ticked people.
  const [bring, setBring] = useState(true)

  async function read(file: File) {
    setPreview(null)
    setNote({ kind: 'reading' })
    try {
      const parsed = parseVcards(await file.text(), Number(props.today.slice(0, 4)))
      if (parsed.people.length === 0) {
        const text =
          parsed.noName > 0
            ? 'None of the contacts in that file has a name.'
            : 'That file has no contacts in it.'
        setNote({ kind: 'empty', text })
        return
      }
      setPreview({
        ...previewOf(parsed.people, props.known),
        noName: parsed.noName,
        badBirthdays: parsed.badBirthdays,
      })
      setBring(true)
      setNote(null)
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  async function send(p: Preview, details: boolean) {
    const chosen = p.rows.filter((_, i) => p.ticked[i] === true)
    const people = chosen.map((r) => importInput(r.person, details))
    const pieces = Math.ceil(people.length / MAX_IMPORT_PEOPLE)
    const sum = { added: 0, filled: 0, skipped: 0 }
    try {
      for (let i = 0; i < pieces; i++) {
        const part = pieces > 1 ? `, part ${String(i + 1)} of ${String(pieces)}` : ''
        setNote({ kind: 'sending', text: `Adding${part}…` })
        const out = await run.mutateAsync({
          people: people.slice(i * MAX_IMPORT_PEOPLE, (i + 1) * MAX_IMPORT_PEOPLE),
        })
        sum.added += out.added
        sum.filled += out.filled
        sum.skipped += out.skipped
      }
      // "filled 6 birthdays" only when every person who can be filled is filled a birthday. A
      // person here who would gain only a nickname or a detail counts as filled too, so with
      // any of those the line says "filled in 6": a detail is never called a birthday.
      const gainsDetail = (r: Row) =>
        details && r.step.kind !== 'add' && r.step.personId !== null && r.step.details.length > 0
      const birthdays = chosen.every((r) =>
        r.step.kind === 'fill' ? r.step.birthday !== null : !gainsDetail(r),
      )
      setPreview(null)
      setNote({ kind: 'done', ...sum, birthdays })
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const busy = note?.kind === 'reading' || note?.kind === 'sending'
  const n = preview === null ? 0 : preview.ticked.filter(Boolean).length
  const indexed = preview?.rows.map((row, at) => ({ row, at })) ?? []
  const counts = preview === null ? null : countsLine(preview.noName, preview.badBirthdays)
  // The switch shows only when a card in the file has a detail to bring.
  const anyDetails = preview?.rows.some((r) => r.person.details.length > 0) ?? false
  const tick = (at: number[], on: boolean) => {
    setPreview((p) => {
      if (p === null) return p
      const ticked = [...p.ticked]
      for (const i of at) ticked[i] = on
      return { ...p, ticked }
    })
  }

  let line: ReactNode = null
  if (note?.kind === 'reading') line = <p style={muted}>Reading the file…</p>
  else if (note?.kind === 'sending') line = <p style={muted}>{note.text}</p>
  else if (note?.kind === 'empty') line = <p style={muted}>{note.text}</p>
  else if (note?.kind === 'done') {
    line = (
      <p data-import-result="" style={muted}>
        Added <Num>{note.added}</Num>,{' '}
        {note.birthdays ? (
          <>
            filled <Num>{note.filled}</Num> {note.filled === 1 ? 'birthday' : 'birthdays'}
          </>
        ) : (
          <>
            filled in <Num>{note.filled}</Num>
          </>
        )}
        , skipped <Num>{note.skipped}</Num>
      </p>
    )
  } else if (note?.kind === 'error') {
    line = (
      <p role="alert" style={alertLine}>
        {note.text}
      </p>
    )
  }

  return (
    <div style={stack(12)} data-import="">
      <div style={stack(8)}>
        <input
          ref={picker}
          type="file"
          accept=".vcf,.vcard,text/vcard,text/x-vcard"
          aria-label="Contacts file"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            // Cleared so picking the same file again reads it again.
            e.currentTarget.value = ''
            if (file !== undefined) void read(file)
          }}
        />
        <Button
          style={{ justifySelf: 'start' }}
          disabled={busy}
          onClick={() => {
            picker.current?.click()
          }}
        >
          Choose a contacts file
        </Button>
        {preview === null && <HowTo />}
      </div>
      {preview !== null && (
        <section aria-label="Found in the file" style={stack(8)} data-import-preview="">
          <p style={muted}>
            Found <Num>{preview.rows.length}</Num> {preview.rows.length === 1 ? 'person' : 'people'}
            , <Num>{preview.dated}</Num> with a birthday.
          </p>
          {counts !== null && (
            <p data-import-counts="" style={muted}>
              {counts}
            </p>
          )}
          {anyDetails && (
            <label
              data-bring-details=""
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                color: 'var(--wb-text-secondary)',
                cursor: 'pointer',
                justifySelf: 'start',
              }}
            >
              <Toggle label="Bring their details" checked={bring} onChange={setBring} />
              <span>Bring their details</span>
              <span style={muted}>addresses, phones, emails, links and dates</span>
            </label>
          )}
          <div style={scroller}>
            <Group
              title="With a birthday"
              rows={indexed.slice(0, preview.dated)}
              ticked={preview.ticked}
              onTick={tick}
              details={bring}
            />
            <Group
              title="No birthday in the file"
              rows={indexed.slice(preview.dated)}
              ticked={preview.ticked}
              onTick={tick}
              details={bring}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button
              variant="primary"
              disabled={n === 0 || busy}
              onClick={() => {
                void send(preview, bring && anyDetails)
              }}
            >
              Add <Num>{n}</Num>
            </Button>
            <Button
              style={quiet}
              disabled={busy}
              onClick={() => {
                setPreview(null)
                setNote(null)
              }}
            >
              Cancel
            </Button>
          </div>
        </section>
      )}
      {line !== null && (
        <div aria-live="polite" style={stack(4)}>
          {line}
        </div>
      )}
    </div>
  )
}
