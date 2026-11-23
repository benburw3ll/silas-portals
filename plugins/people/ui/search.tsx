// The search: filters everything as the owner types, with ../match.ts over the loaded list (names,
// nicknames, circles and how the owner knows them). Notes aren't in the list, so once the query
// has two letters people.find is asked too (after a short pause) and the people it found in a
// note are added under the rest, the note's words under the name. Enter opens the first hit;
// Escape clears. No hit: "No one matches", and the words offered as a new person.
import { useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useEffect, useState } from 'react'
import {
  add,
  find,
  MAX_NAME_CHARS,
  MAX_QUERY_CHARS,
  updated,
  type Person,
  type PersonHit,
} from '../contract.ts'
import { fold, matchPeople } from '../match.ts'
import { alertLine, field, muted, Part, PersonRow, plainList, stack, useChange } from './pieces.tsx'

/** How long the owner pauses before the notes are searched too. */
export const FIND_PAUSE_MS = 250
/** The notes are searched from this many letters (or digits) up. */
export const FIND_FROM_LETTERS = 2

const letters = (q: string) => fold(q).replace(/[^\p{L}\p{N}]+/gu, '').length
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The search's hits: the loaded list's, then the people only a note found, and whether more may come. */
export function useSearch(people: readonly Person[], query: string) {
  const q = oneLine(query)
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const t = setTimeout(() => {
      setAsked(q)
    }, FIND_PAUSE_MS)
    return () => {
      clearTimeout(t)
    }
  }, [q])
  const wanted = letters(q) >= FIND_FROM_LETTERS
  const ask = letters(asked) >= FIND_FROM_LETTERS
  const found = useQuery(
    find,
    { query: asked.slice(0, MAX_QUERY_CHARS), archived: false },
    { enabled: ask, refreshOn: [updated] },
  )
  const local = q === '' ? [] : matchPeople(people, [], q, { limit: Infinity })
  const seen = new Set(local.map((h) => h.id))
  const fresh = ask && asked === q ? found.data : undefined
  const more = (fresh?.hits ?? []).filter((h) => !seen.has(h.id))
  // Still to hear from the notes: the pause hasn't ended, or people.find hasn't answered.
  const waiting = wanted && fresh === undefined && !(asked === q && found.isError)
  return { hits: [...local, ...more], waiting }
}

export function SearchBox(props: {
  value: string
  onChange: (q: string) => void
  /** Enter: open the first hit. */
  onEnter: () => void
}) {
  return (
    <input
      type="search"
      aria-label="Search people"
      placeholder="Search: a name, a place, anything you remember"
      autoComplete="off"
      enterKeyHint="search"
      maxLength={MAX_QUERY_CHARS}
      value={props.value}
      onChange={(e) => {
        props.onChange(e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          props.onEnter()
        } else if (e.key === 'Escape' && props.value !== '') {
          // The field's own: the body stays open.
          e.preventDefault()
          props.onChange('')
        }
      }}
      style={{ ...field, width: '100%', boxSizing: 'border-box', fontSize: 14 }}
    />
  )
}

/** What a hit's muted line says: the note that matched, else how the owner knows them. */
const lineOf = (h: PersonHit) => (h.matched === 'note' && h.snippet !== null ? h.snippet : h.howMet)

export function SearchResults(props: {
  query: string
  hits: readonly PersonHit[]
  waiting: boolean
  onOpen: (id: string) => void
  /** A person added from the words: the search clears and their card opens. */
  onAdded: (id: string) => void
}) {
  const adding = useChange(add)
  const words = oneLine(props.query).slice(0, MAX_NAME_CHARS)
  if (props.hits.length === 0) {
    return (
      <section aria-label="Search results" style={stack(8)}>
        {props.waiting ? (
          <p style={muted}>Looking through the notes…</p>
        ) : (
          <>
            <p style={muted}>No one matches.</p>
            {words !== '' && (
              <Button
                style={{ justifySelf: 'start' }}
                disabled={adding.isPending}
                onClick={() => {
                  adding.mutate(
                    { name: words },
                    {
                      onSuccess: (p) => {
                        props.onAdded(p.id)
                      },
                    },
                  )
                }}
              >
                Add {words} as a person
              </Button>
            )}
            {adding.error !== null && (
              <p role="alert" style={alertLine}>
                {adding.error.message}
              </p>
            )}
          </>
        )}
      </section>
    )
  }
  return (
    <Part title="Search results" count={props.hits.length}>
      <ul style={plainList}>
        {props.hits.map((h) => (
          <PersonRow key={h.id} p={h} line={lineOf(h)} onOpen={props.onOpen} />
        ))}
      </ul>
      {props.waiting && <p style={muted}>Looking through the notes…</p>}
    </Part>
  )
}
