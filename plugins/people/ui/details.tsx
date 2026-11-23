// A person's details (#1128): addresses, phones, emails, dates, links and the rest, grouped by kind
// in that order, each with the owner's label. An address shows on its lines; an address, a phone,
// an email or a link has Copy, which writes it to the clipboard on the press: nothing here opens
// another app. Edit's part, DetailFields, adds, changes and removes them (a kind, a label and the
// value), and detailChanges says what Save sends to people.setDetail and people.removeDetail.
// A detail is never a state: no colour, the console's muted words only.
import { Button, Card } from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import {
  DETAIL_KINDS,
  MAX_DETAIL_CHARS,
  MAX_DETAIL_LABEL_CHARS,
  MAX_DETAILS,
  type Detail,
  type DetailKind,
} from '../contract.ts'
import { birthdayLabel, fullDay } from '../dates.ts'
import { bareSet, cap, field, muted, number, plainList, quiet, select, stack } from './card-look.ts'

/** Each kind's group heading on the card, in DETAIL_KINDS' order. */
export const DETAIL_GROUPS: Record<DetailKind, string> = {
  address: 'Addresses',
  phone: 'Phones',
  email: 'Emails',
  date: 'Dates',
  link: 'Links',
  other: 'Other',
}

/** Each kind as the form's picker says it. */
const KIND_WORDS: Record<DetailKind, string> = {
  address: 'Address',
  phone: 'Phone',
  email: 'Email',
  date: 'Date',
  link: 'Link',
  other: 'Other',
}

/** What Copy calls each kind it copies; a kind not here has no Copy. */
const COPY_WORDS: Partial<Record<DetailKind, string>> = {
  address: 'address',
  phone: 'phone number',
  email: 'email',
  link: 'link',
}

const PLACEHOLDERS: Record<DetailKind, string> = {
  address: 'Street, town and postcode, each on its line',
  phone: 'Their number',
  email: 'name@example.com',
  date: '2026-04-15, or --04-15 without a year',
  link: 'https://example.com',
  other: 'Anything else to keep',
}

/** How long Copy says "Copied". */
const COPIED_MS = 1500

/** The details by kind, in DETAIL_KINDS' order and then the owner's; kinds with none left out. */
export function detailGroups(
  details: readonly Detail[],
): { kind: DetailKind; details: Detail[] }[] {
  return DETAIL_KINDS.map((kind) => ({
    kind,
    details: details.filter((d) => d.kind === kind).sort((a, b) => a.sort - b.sort),
  })).filter((g) => g.details.length > 0)
}

/** A date detail in words: "15 Apr 2026", "15 Apr" without a year; anything else as it is. */
export function dateWords(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return fullDay(value)
  const short = /^--(\d{2})-(\d{2})$/.exec(value)
  if (short !== null) return birthdayLabel({ month: Number(short[1]), day: Number(short[2]) })
  return value
}

/** Copy: the value to the clipboard in the press; "Copied" for a moment once it is there. */
function CopyButton({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => {
      setCopied(false)
    }, COPIED_MS)
    return () => {
      clearTimeout(t)
    }
  }, [copied])
  return (
    <Button
      style={quiet}
      aria-label={`${copied ? 'Copied' : 'Copy'} ${what}`}
      onClick={() => {
        try {
          navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true)
            },
            () => undefined,
          )
        } catch {
          // No clipboard in this window: the value is on screen to select.
        }
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </Button>
  )
}

const detailRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '76px minmax(0, 1fr) auto',
  columnGap: 10,
  alignItems: 'baseline',
  padding: '6px 0',
  borderTop: '1px solid var(--wb-card-border)',
  minWidth: 0,
}

/** One detail: its label at the left (muted), the value, and Copy where it has one. */
function DetailRow({ d }: { d: Detail }) {
  const copyWord = COPY_WORDS[d.kind]
  const numeric = d.kind === 'phone' || d.kind === 'date'
  return (
    <li data-detail={d.id} style={detailRow}>
      <span style={{ ...muted, overflowWrap: 'anywhere' }}>{d.label ?? ''}</span>
      <span
        data-value=""
        style={{
          fontSize: 13,
          color: 'var(--wb-text)',
          overflowWrap: 'anywhere',
          whiteSpace: d.kind === 'address' ? 'pre-line' : undefined,
          ...(numeric ? number : {}),
        }}
      >
        {d.kind === 'date' ? dateWords(d.value) : d.value}
      </span>
      {copyWord === undefined ? (
        <span />
      ) : (
        <CopyButton
          text={d.value}
          what={d.label === null ? `the ${copyWord}` : `${d.label} ${copyWord}`}
        />
      )}
    </li>
  )
}

/** The card's Details: a group per kind with its rows. Nothing at all when there are none. */
export function DetailsCard({ details }: { details: readonly Detail[] }): ReactElement | null {
  const groups = detailGroups(details)
  if (groups.length === 0) return null
  return (
    <Card title="Details">
      <div style={stack(12)}>
        {groups.map((g) => (
          <section key={g.kind} aria-label={DETAIL_GROUPS[g.kind]} style={stack(2)}>
            <h3 style={cap}>{DETAIL_GROUPS[g.kind]}</h3>
            <ul style={plainList}>
              {g.details.map((d) => (
                <DetailRow key={d.id} d={d} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------
// Edit

/** One detail as the form holds it while the owner types. */
export interface DetailDraft {
  /** The stored detail's id; null for one being added. */
  id: string | null
  /** React's key: the id, or a made-up one until it is saved. */
  key: string
  kind: DetailKind
  label: string
  value: string
}

export const detailDraftOf = (d: Detail): DetailDraft => ({
  id: d.id,
  key: d.id,
  kind: d.kind,
  label: d.label ?? '',
  value: d.value,
})

/** What Save sends people.setDetail for one detail: an id to change one, none to add one. */
export interface DetailInput {
  personId: string
  id?: string
  kind: DetailKind
  label: string | null
  value: string
}

/**
 * The value as it will be saved: an address keeps its lines (each trimmed, empty ones dropped);
 * anything else is one line.
 */
export function settledValue(kind: DetailKind, value: string): string {
  if (kind !== 'address') return value.replace(/\s+/g, ' ').trim()
  return value
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l !== '')
    .join('\n')
}

/**
 * What Save sends, from the form's details and the stored ones: a stored detail that is gone
 * from the form, or whose value was emptied, is removed; one that changed, or a new one with a
 * value, is set. A new row left empty sends nothing.
 */
export function detailChanges(
  personId: string,
  drafts: readonly DetailDraft[],
  stored: readonly Detail[],
): { remove: string[]; set: (DetailInput & { key: string })[] } {
  const remove: string[] = []
  const set: (DetailInput & { key: string })[] = []
  const kept = new Map<string, DetailDraft>()
  for (const d of drafts) if (d.id !== null) kept.set(d.id, d)
  for (const s of stored) {
    const d = kept.get(s.id)
    if (d === undefined || settledValue(d.kind, d.value) === '') remove.push(s.id)
  }
  for (const d of drafts) {
    const value = settledValue(d.kind, d.value)
    if (value === '') continue
    const label = d.label.replace(/\s+/g, ' ').trim() || null
    const was = d.id === null ? undefined : stored.find((s) => s.id === d.id)
    if (was?.kind === d.kind && was.label === label && was.value === value) continue
    set.push({
      key: d.key,
      personId,
      ...(d.id === null ? {} : { id: d.id }),
      kind: d.kind,
      label,
      value,
    })
  }
  return { remove, set }
}

const draftRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '112px minmax(0, 1fr) auto',
  gap: 6,
  alignItems: 'center',
  paddingTop: 8,
  borderTop: '1px solid var(--wb-card-border)',
  minWidth: 0,
}

/**
 * Edit's Details: each detail as a kind picker, a label box and its value (an address on several
 * lines), with Remove; "Add a detail" adds an empty one. Saved with the rest of the form.
 */
export function DetailFields(props: {
  value: readonly DetailDraft[]
  onChange: (next: DetailDraft[]) => void
}): ReactElement {
  const made = useRef(0)
  const change = (key: string, patch: Partial<DetailDraft>) => {
    props.onChange(props.value.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  }
  return (
    <fieldset data-detail-fields="" style={{ ...bareSet, ...stack(8) }}>
      <legend style={{ ...cap, padding: 0, marginBottom: 4 }}>Details</legend>
      {props.value.map((d) => {
        const name = d.label.trim() === '' ? KIND_WORDS[d.kind] : `${d.label.trim()} ${d.kind}`
        return (
          <div key={d.key} role="group" aria-label={name} data-detail-draft="" style={draftRow}>
            <select
              aria-label="Kind"
              value={d.kind}
              onChange={(e) => {
                const kind = DETAIL_KINDS.find((k) => k === e.currentTarget.value)
                if (kind !== undefined) change(d.key, { kind })
              }}
              style={select}
            >
              {DETAIL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_WORDS[k]}
                </option>
              ))}
            </select>
            <input
              aria-label="Label"
              placeholder="Label, such as Home"
              autoComplete="off"
              maxLength={MAX_DETAIL_LABEL_CHARS}
              value={d.label}
              onChange={(e) => {
                change(d.key, { label: e.currentTarget.value })
              }}
              style={field}
            />
            <Button
              style={quiet}
              onClick={() => {
                props.onChange(props.value.filter((x) => x.key !== d.key))
              }}
            >
              Remove
            </Button>
            {d.kind === 'address' ? (
              <textarea
                aria-label="Value"
                placeholder={PLACEHOLDERS.address}
                autoComplete="off"
                rows={3}
                maxLength={MAX_DETAIL_CHARS}
                value={d.value}
                onChange={(e) => {
                  change(d.key, { value: e.currentTarget.value })
                }}
                style={{ ...field, gridColumn: '1 / -1', resize: 'vertical' }}
              />
            ) : (
              <input
                aria-label="Value"
                placeholder={PLACEHOLDERS[d.kind]}
                autoComplete="off"
                maxLength={MAX_DETAIL_CHARS}
                value={d.value}
                onChange={(e) => {
                  change(d.key, { value: e.currentTarget.value })
                }}
                style={{
                  ...field,
                  gridColumn: '1 / -1',
                  ...(d.kind === 'phone' || d.kind === 'date' ? number : {}),
                }}
              />
            )}
          </div>
        )
      })}
      {props.value.length < MAX_DETAILS && (
        <Button
          style={{ ...quiet, justifySelf: 'start' }}
          onClick={() => {
            made.current += 1
            props.onChange([
              ...props.value,
              { id: null, key: `new-${String(made.current)}`, kind: 'phone', label: '', value: '' },
            ])
          }}
        >
          Add a detail
        </Button>
      )}
    </fieldset>
  )
}
