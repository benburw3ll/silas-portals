// Everyone: one switch with three views. Circles (the default): a heading per circle with its
// count, its people by name, "No circle" last. A–Z: one list. Recent: by the day they met, else
// when they were added, newest first, for "who did I meet last week". Archived people sit in a
// closed fold at the foot. A circle is a text label, never a colour.
import { useOwner } from '@silas/sdk/react'
import { useState } from 'react'
import type { Circle, Person } from '../contract.ts'
import { fullDay } from '../dates.ts'
import { compareNames } from '../match.ts'
import { Fold, Part, PersonRow, plainList, stack, Tabs } from './pieces.tsx'

export const VIEWS = [
  { value: 'circles', label: 'Circles' },
  { value: 'az', label: 'A–Z' },
  { value: 'recent', label: 'Recent' },
] as const
export type View = (typeof VIEWS)[number]['value']

export const NO_CIRCLE = 'No circle'

const byName = (a: Person, b: Person) => compareNames(a.name, b.name) || compareNames(a.id, b.id)

/**
 * Newest first: the day met, else the owner's day they were added (`day` gives a moment's day key
 * in the owner's zone, as metOn is), then the moment added, then the name.
 */
const byRecent = (day: Intl.DateTimeFormat) => {
  const recentKey = (p: Person) => p.metOn ?? day.format(new Date(p.createdAt))
  return (a: Person, b: Person) => {
    const ka = recentKey(a)
    const kb = recentKey(b)
    if (ka !== kb) return ka < kb ? 1 : -1
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1
    return byName(a, b)
  }
}

interface Group {
  key: string
  name: string
  people: Person[]
}

/** The circles in the owner's order (as people.circles has them), each with its people; "No circle" last. */
export function circleGroups(people: readonly Person[], circles: readonly Circle[]): Group[] {
  const order = new Map(circles.map((c) => [c.id, c.sort]))
  const groups = new Map<string, Group>()
  const none: Person[] = []
  for (const p of [...people].sort(byName)) {
    if (p.circleId === null || p.circle === null) {
      none.push(p)
      continue
    }
    const g = groups.get(p.circleId)
    if (g === undefined) groups.set(p.circleId, { key: p.circleId, name: p.circle, people: [p] })
    else g.people.push(p)
  }
  const rank = (g: Group) => order.get(g.key) ?? Number.MAX_SAFE_INTEGER
  const named = [...groups.values()].sort(
    (a, b) => rank(a) - rank(b) || compareNames(a.name, b.name),
  )
  return none.length === 0 ? named : [...named, { key: '', name: NO_CIRCLE, people: none }]
}

function Rows(props: {
  people: readonly Person[]
  onOpen: (id: string) => void
  recent?: boolean
}) {
  return (
    <ul style={plainList}>
      {props.people.map((p) => {
        // Recent says when they met, before how the owner knows them.
        const met = props.recent === true && p.metOn !== null ? `Met ${fullDay(p.metOn)}` : null
        const line = [met, p.howMet].filter((s) => s !== null && s !== '').join(' · ')
        return <PersonRow key={p.id} p={p} line={line} onOpen={props.onOpen} />
      })}
    </ul>
  )
}

export function Everyone(props: {
  people: readonly Person[]
  circles: readonly Circle[]
  onOpen: (id: string) => void
  /**
   * The view, held by the body when given, so the one picked is still there after a card is
   * opened in place of the list and closed again; Everyone's own otherwise.
   */
  view?: View
  onView?: (view: View) => void
}) {
  const [own, setOwn] = useState<View>('circles')
  // The owner's day key, "2026-03-10"; the screen's zone until the profile has loaded.
  const timeZone = useOwner()?.timeZone
  const day = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  })
  const view = props.view ?? own
  const setView = props.onView ?? setOwn
  const active = props.people.filter((p) => p.archivedAt === null)
  const archived = props.people.filter((p) => p.archivedAt !== null).sort(byName)
  return (
    <Part title="Everyone" count={active.length}>
      <Tabs label="Show" value={view} options={VIEWS} onChange={setView} />
      <div data-view={view} style={stack(12)}>
        {view === 'circles' &&
          circleGroups(active, props.circles).map((g) => (
            <Part key={g.key} title={g.name} count={g.people.length} level={3}>
              <Rows people={g.people} onOpen={props.onOpen} />
            </Part>
          ))}
        {view === 'az' && <Rows people={[...active].sort(byName)} onOpen={props.onOpen} />}
        {view === 'recent' && (
          <Rows people={[...active].sort(byRecent(day))} onOpen={props.onOpen} recent />
        )}
      </div>
      {archived.length > 0 && (
        <Fold label="Archived" count={archived.length}>
          {() => <Rows people={archived} onOpen={props.onOpen} />}
        </Fold>
      )}
    </Part>
  )
}
