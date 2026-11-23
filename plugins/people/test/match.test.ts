// Finding a person by any words the owner remembers (../match.ts), shared by people.find, the
// /people command and the widget's search box. Invented people only.
import { describe, expect, it } from 'vitest'
import { SNIPPET_CHARS } from '../contract.ts'
import type { Note, Person } from '../contract.ts'
import { fold, matchPeople } from '../match.ts'

let seq = 0
const person = (name: string, over: Partial<Person> = {}): Person => ({
  id: `p${String(++seq)}`,
  name,
  nickname: null,
  circleId: null,
  circle: null,
  howMet: null,
  metOn: null,
  birthday: null,
  remind: true,
  source: 'widget',
  archivedAt: null,
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
  ...over,
})
const note = (p: Person, text: string, createdAt: string): Note => ({
  id: `n${String(++seq)}`,
  personId: p.id,
  text,
  kind: 'note',
  day: createdAt.slice(0, 10),
  createdAt,
})

const barista = person('Person A', {
  howMet: 'Barista at the Café Example on the corner, mornings',
})
const climber = person('Person B', { nickname: 'Sunny', circle: 'Climbing' })
const neighbour = person('Person C')
const cafeName = person('Café Example')
const archived = person('Person D', {
  howMet: 'Regular at the café',
  archivedAt: '2030-06-01T00:00:00.000Z',
})
const people = [neighbour, barista, archived, climber, cafeName]
const notes = [
  note(neighbour, 'Talked about the café by the station', '2030-02-01T09:00:00.000Z'),
  note(neighbour, 'Wants a red kettle; likes the café by the station', '2030-03-01T09:00:00.000Z'),
]

describe('matching people', () => {
  it('finds by a howMet word alone, accents ignored, name hits first and note hits last', () => {
    expect(fold('Café')).toBe('cafe')
    const hits = matchPeople(people, notes, 'cafe')
    expect(hits.map((h) => [h.name, h.matched])).toEqual([
      ['Café Example', 'name'],
      ['Person A', 'howMet'],
      ['Person C', 'note'],
    ])
    expect(hits[1]?.snippet).toBeNull()
    // The newest note that matched.
    expect(hits[2]?.snippet).toBe('Wants a red kettle; likes the café by the station')
  })

  it('finds by a note word, a nickname, and words from different fields in any order', () => {
    expect(matchPeople(people, notes, 'KETTLE')).toMatchObject([
      { id: neighbour.id, matched: 'note' },
    ])
    expect(matchPeople(people, notes, 'sun')).toMatchObject([
      { id: climber.id, matched: 'nickname', snippet: null },
    ])
    expect(matchPeople(people, notes, 'climb sunny')).toMatchObject([
      { id: climber.id, matched: 'nickname' },
    ])
    expect(matchPeople(people, notes, 'mornings barista')).toMatchObject([{ id: barista.id }])
    expect(matchPeople(people, notes, 'kettle climbing')).toEqual([])
    expect(matchPeople(people, notes, ' , ')).toEqual([])
  })

  it('looks among archived people only when asked', () => {
    expect(matchPeople(people, notes, 'regular')).toEqual([])
    expect(matchPeople(people, notes, 'regular', { archived: true })).toMatchObject([
      { id: archived.id, matched: 'howMet' },
    ])
  })

  it('cuts a long note to the snippet length, keeping the word that matched', () => {
    const long = `${'Spoke about the weather and the long winter again. '.repeat(4)}Mentioned a telescope.`
    const hit = matchPeople(
      [neighbour],
      [note(neighbour, long, '2030-04-01T09:00:00.000Z')],
      'telescope',
    )[0]
    expect(hit?.snippet?.length).toBeLessThanOrEqual(SNIPPET_CHARS)
    expect(hit?.snippet).toMatch(/^….*telescope\.$/)
  })
})
