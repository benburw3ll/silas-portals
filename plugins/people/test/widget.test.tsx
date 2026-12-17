// @vitest-environment jsdom
// People's body against a mock core, the list side: the subtitle and Coming up, Everyone's three
// views and the Archived fold, the search (the loaded list, then people.find for notes), adding a
// person with only a name, the empty home, the portal's page and the console tile. The card is
// person.test.tsx's: here it is a stand-in that says whose card is open. Invented people only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { SlotCardContext, WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  add,
  circles,
  find,
  list,
  upcoming,
  type BirthdayTexts,
  type Circle,
  type Person,
  type PersonHit,
  type UpcomingBirthday,
} from '../contract.ts'
import type { PersonViewProps } from '../ui/person.tsx'
import Widget, { cards, EMPTY_HOME, EMPTY_HOME_IMPORT } from '../ui/index.tsx'

// The card says whose it is, with Back when it has one.
vi.mock('../ui/person.tsx', async () => {
  const { createElement: h } = await import('react')
  return {
    PersonView: (p: PersonViewProps) =>
      h(
        'section',
        { 'aria-label': 'Card' },
        `Card of ${p.id}`,
        p.onBack === undefined ? null : h('button', { type: 'button', onClick: p.onBack }, 'Back'),
      ),
  }
})

const TODAY = '2026-11-23'
const AT = '2026-11-23T15:00:00.000Z'

function person(id: string, name: string, over: Partial<Person> = {}): Person {
  return {
    id,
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
    createdAt: '2026-01-05T10:00:00.000Z',
    updatedAt: '2026-01-05T10:00:00.000Z',
    ...over,
  }
}

const FAMILY = { circleId: 'c-fam', circle: 'Family' }
const PEOPLE: Person[] = [
  person('p-a', 'Person A', { ...FAMILY, birthday: { month: 4, day: 15, year: null } }),
  person('p-b', 'Person B', {
    nickname: 'Bee',
    circleId: 'c-fr',
    circle: 'Friends',
    howMet: 'Climbing gym, Tuesdays',
    metOn: '2026-11-20',
    birthday: { month: 11, day: 29, year: 1986 },
  }),
  person('p-c', 'Person C', {
    howMet: 'Barista at Café Example, mornings',
    metOn: '2026-11-10',
    birthday: { month: 11, day: 23, year: null },
  }),
  person('p-d', 'Person D', { ...FAMILY, archivedAt: '2026-06-01T10:00:00.000Z' }),
  person('p-e', 'Person E', { ...FAMILY, howMet: 'Neighbour', createdAt: '2026-08-01T10:00:00Z' }),
]
const CIRCLES: Circle[] = [
  { id: 'c-fam', name: 'Family', sort: 0, count: 2 },
  { id: 'c-fr', name: 'Friends', sort: 1, count: 1 },
]
const COMING: UpcomingBirthday[] = [
  { personId: 'p-c', name: 'Person C', on: '2026-11-23', inDays: 0, turns: null },
  { personId: 'p-b', name: 'Person B', on: '2026-11-29', inDays: 6, turns: 40 },
]
const YEAR: UpcomingBirthday[] = [
  ...COMING,
  { personId: 'p-a', name: 'Person A', on: '2027-04-15', inDays: 143, turns: null },
]
const TEXTS: BirthdayTexts = { at: '09:00', daysAhead: 7 }

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  client = undefined
})

function coreWith(people: Person[] = PEOPLE, texts: BirthdayTexts = TEXTS) {
  return new MockCore()
    .handle(list, ({ archived }) => ({
      people: archived ? people : people.filter((p) => p.archivedAt === null),
      today: TODAY,
      at: AT,
    }))
    .handle(upcoming, ({ days }) => ({
      today: TODAY,
      birthdays: days > 30 ? YEAR : COMING,
      texts,
    }))
    .handle(circles, () => ({ circles: CIRCLES, noCircle: 1 }))
    .handle(find, () => ({ hits: [] }))
}

function show(core: MockCore, ui: ReactElement = createElement(Widget), page = false) {
  client = core.client({ plugin: 'people' })
  const inner = page
    ? createElement(
        WidgetPageContext.Provider,
        { value: { page: true, popIn: () => undefined } },
        ui,
      )
    : ui
  return render(createElement(CoreProvider, { client, children: inner }))
}

const callsOf = (core: MockCore, action: string) =>
  core.calls.filter((c) => c.action === action).map((c) => c.input)
const region = (name: string) => screen.getByRole('region', { name })
/** Everyone's rows in the view the switch shows. */
function viewOf(everyone: HTMLElement): HTMLElement {
  const view = everyone.querySelector<HTMLElement>('[data-view]')
  if (view === null) throw new Error('no view')
  return view
}
const rowNames = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-person]')].map((li) => li.getAttribute('data-person'))

describe("People's body", () => {
  it('says how many people and whose birthday is today, lists Coming up and when the texts go out', async () => {
    show(coreWith())
    // The `line` view's sentence: four kept (Person D is archived), one birthday today.
    expect(await screen.findByText("4 people · Person C's birthday today")).toBeTruthy()
    const coming = await screen.findByRole('region', { name: 'Coming up' })
    const rows = within(coming).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual([
      'TodayPerson C',
      'Sun 29 NovPerson B turns 406d',
    ])
    expect(coming.querySelector('[data-texts]')?.textContent).toBe(
      // A time set says nothing of the nudge's switch, which ships off and the portal can't read.
      'Texts at 09:00, and 7 days before, while the Birthdays nudge is on',
    )
    // Nothing in Coming up is red or amber: no tone at all.
    expect(coming.innerHTML).not.toMatch(/tone-(bad|warn)/)
  })

  it('puts Everyone above Coming up, and Coming up shows at most three rows', async () => {
    const soon: UpcomingBirthday[] = [
      ...COMING,
      { personId: 'p-a', name: 'Person A', on: '2026-12-01', inDays: 8, turns: null },
      { personId: 'p-e', name: 'Person E', on: '2026-12-10', inDays: 17, turns: null },
    ]
    show(coreWith().handle(upcoming, () => ({ today: TODAY, birthdays: soon, texts: TEXTS })))
    const coming = await screen.findByRole('region', { name: 'Coming up' })
    const everyone = screen.getByRole('region', { name: 'Everyone' })
    expect(everyone.compareDocumentPosition(coming) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(coming).getAllByRole('button')).toHaveLength(3)
    expect(within(coming).getByText(/more in the next/).textContent).toBe(
      '+1 more in the next 30 days',
    )
  })

  it('says how to switch the texts on when no time is set', async () => {
    show(coreWith(PEOPLE, { at: null, daysAhead: null }))
    const coming = await screen.findByRole('region', { name: 'Coming up' })
    expect(coming.querySelector('[data-texts]')?.textContent).toBe(
      'Birthday texts are off: set a time and switch them on in the hub’s People page.',
    )
  })

  it('shows Everyone by circle, A–Z and by who was met last, archived people folded away', async () => {
    show(coreWith())
    const everyone = await screen.findByRole('region', { name: 'Everyone' })
    // Circles, the default: the owner's order, "No circle" last; the birthday never has a year.
    const groups = within(everyone)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent)
    expect(groups).toEqual(['Family2', 'Friends1', 'No circle1', 'Archived (1)▸'])
    expect(rowNames(region('Family'))).toEqual(['p-a', 'p-e'])
    expect(within(region('Family')).getByText('15 Apr')).toBeTruthy()
    expect(within(region('Friends')).getByText('Bee')).toBeTruthy()

    fireEvent.click(within(everyone).getByRole('button', { name: 'A–Z' }))
    expect(rowNames(viewOf(everyone))).toEqual(['p-a', 'p-b', 'p-c', 'p-e'])
    fireEvent.click(within(everyone).getByRole('button', { name: 'Recent' }))
    const recent = viewOf(everyone)
    expect(rowNames(recent)).toEqual(['p-b', 'p-c', 'p-e', 'p-a'])
    expect(within(recent).getByText('Met 20 Nov 2026 · Climbing gym, Tuesdays')).toBeTruthy()

    // The archived person is only in the fold, and only once it is opened.
    expect(screen.queryByText('Person D')).toBeNull()
    fireEvent.click(within(everyone).getByRole('button', { name: 'Archived (1)' }))
    expect(within(region('Archived')).getByText('Person D')).toBeTruthy()
  })

  it("orders Recent by the owner's day a person was added, not the UTC date", async () => {
    // Added at 18:00 on 10 March in the owner's zone (UTC-8), already 11 March in UTC.
    const added = person('p-f', 'Person F', { createdAt: '2026-03-11T02:00:00.000Z' })
    const met = person('p-g', 'Person G', { metOn: '2026-03-11' })
    const core = coreWith([added, met])
    core.owner = { ...core.owner, timeZone: 'Etc/GMT+8' }
    show(core)
    const everyone = await screen.findByRole('region', { name: 'Everyone' })
    fireEvent.click(within(everyone).getByRole('button', { name: 'Recent' }))
    await waitFor(() => {
      expect(rowNames(viewOf(everyone))).toEqual(['p-g', 'p-f'])
    })
  })

  it('finds a person by where the owner knows them from; Enter opens them, Back returns', async () => {
    show(coreWith())
    const box = await screen.findByRole('searchbox', { name: 'Search people' })
    fireEvent.change(box, { target: { value: 'café' } })
    const results = await screen.findByRole('region', { name: 'Search results' })
    expect(rowNames(results)).toEqual(['p-c'])
    expect(within(results).getByText('Barista at Café Example, mornings')).toBeTruthy()
    // The rest of the list makes way while searching.
    expect(screen.queryByRole('region', { name: 'Everyone' })).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(await screen.findByText('Card of p-c')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    // Escape clears the search, and everyone is back.
    const again = await screen.findByRole('searchbox', { name: 'Search people' })
    fireEvent.keyDown(again, { key: 'Escape' })
    expect((again as HTMLInputElement).value).toBe('')
    expect(await screen.findByRole('region', { name: 'Everyone' })).toBeTruthy()
  })

  it("asks people.find for what only a note holds, and shows the note's words", async () => {
    const hit: PersonHit = {
      id: 'p-e',
      name: 'Person E',
      nickname: null,
      circle: 'Family',
      howMet: 'Neighbour',
      birthday: null,
      matched: 'note',
      snippet: 'Took a pottery class together',
    }
    const core = coreWith().handle(find, ({ query }) => ({
      hits: query === 'pottery' ? [hit] : [],
    }))
    show(core)
    const box = await screen.findByRole('searchbox', { name: 'Search people' })
    fireEvent.change(box, { target: { value: 'pottery' } })
    // The notes answer after a short pause; the row says what the note said.
    expect(await screen.findByText('Took a pottery class together')).toBeTruthy()
    expect(rowNames(region('Search results'))).toEqual(['p-e'])
    expect(callsOf(core, 'people.find')).toEqual([{ query: 'pottery', archived: false }])
  })

  it('offers the words as a new person when no one matches, and opens their card', async () => {
    const core = coreWith().handle(add, ({ name }) => person('p-new', name))
    show(core)
    const box = await screen.findByRole('searchbox', { name: 'Search people' })
    fireEvent.change(box, { target: { value: 'Person Q' } })
    expect(await screen.findByText('No one matches.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add Person Q as a person' }))
    expect(await screen.findByText('Card of p-new')).toBeTruthy()
    expect(callsOf(core, 'people.add')).toEqual([{ name: 'Person Q' }])
  })

  it('adds a person with only a name on Enter, and a first note from More', async () => {
    const core = coreWith().handle(add, ({ name }) => person('p-new', name))
    show(core)
    const form = await screen.findByRole('form', { name: 'Add a person' })
    const name = within(form).getByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: '  Person   F ' } })
    fireEvent.submit(form)
    await waitFor(() => {
      expect(callsOf(core, 'people.add')).toEqual([{ name: 'Person F' }])
    })
    expect((name as HTMLInputElement).value).toBe('')

    fireEvent.click(within(form).getByRole('button', { name: 'More' }))
    fireEvent.change(name, { target: { value: 'Person G' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'First note' }), {
      target: { value: 'Likes green tea' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(callsOf(core, 'people.add')[1]).toEqual({ name: 'Person G', note: 'Likes green tea' })
    })
  })

  it('gives the next name none of the details More held while the last one saves', async () => {
    let saved: () => void = () => undefined
    const first = new Promise<void>((done) => {
      saved = done
    })
    const core = coreWith().handle(add, async ({ name }) => {
      if (name === 'Person A') await first
      return person(`p-${name}`, name)
    })
    show(core)
    const form = await screen.findByRole('form', { name: 'Add a person' })
    const name = within(form).getByRole('textbox', { name: 'Name' })
    fireEvent.click(within(form).getByRole('button', { name: 'More' }))
    fireEvent.change(within(form).getByRole('combobox', { name: 'Birthday month' }), {
      target: { value: '3' },
    })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Birthday day' }), {
      target: { value: '14' },
    })
    fireEvent.change(within(form).getByRole('textbox', { name: 'First note' }), {
      target: { value: 'Likes tea' },
    })
    fireEvent.change(name, { target: { value: 'Person A' } })
    fireEvent.submit(form)
    // While Person A saves, the next name goes in on its own.
    fireEvent.change(name, { target: { value: 'Person B' } })
    fireEvent.submit(form)
    await waitFor(() => {
      expect(callsOf(core, 'people.add')).toHaveLength(2)
    })
    saved()
    expect(callsOf(core, 'people.add')).toEqual([
      { name: 'Person A', birthday: { month: 3, day: 14 }, note: 'Likes tea' },
      { name: 'Person B' },
    ])
  })

  it('says who was added, a press from their card, and keeps the view picked when it closes', async () => {
    const core = coreWith().handle(add, ({ name }) => person('p-new', name))
    show(core)
    const everyone = await screen.findByRole('region', { name: 'Everyone' })
    fireEvent.click(within(everyone).getByRole('button', { name: 'Recent' }))
    const form = screen.getByRole('form', { name: 'Add a person' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Person F' },
    })
    fireEvent.submit(form)
    const added = await within(form).findByText(/Added Person F\./)
    fireEvent.click(within(added).getByRole('button', { name: 'Open their card' }))
    expect(await screen.findByText('Card of p-new')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    const again = await screen.findByRole('region', { name: 'Everyone' })
    expect(within(again).getByRole('button', { name: 'Recent' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it('says why the first read failed, with no Loading… left (#1496)', async () => {
    show(
      coreWith([]).handle(list, () => {
        throw new MockActionError('example_refused', 'The people could not be read.', 409)
      }),
    )
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe('The people could not be read.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('says the empty home in one line, with the add row and no search', async () => {
    const { container } = show(coreWith([]))
    await screen.findByRole('button', { name: EMPTY_HOME_IMPORT })
    expect(container.querySelector('[data-empty-home]')?.textContent).toBe(
      `${EMPTY_HOME} ${EMPTY_HOME_IMPORT}.`,
    )
    expect(screen.getByRole('form', { name: 'Add a person' })).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByText('No one yet')).toBeTruthy()
  })

  it("on the portal's page, shows the next birthday's card beside the list, and the one pressed", async () => {
    const { container } = show(coreWith(), createElement(Widget), true)
    expect(await screen.findByText('Card of p-c')).toBeTruthy()
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    expect(container.querySelector('[data-col="list"]')).not.toBeNull()
    // No Back on the card beside the list: it sits next to it.
    expect(within(region('Card')).queryByRole('button', { name: 'Back' })).toBeNull()
    const family = await screen.findByRole('region', { name: 'Family' })
    fireEvent.click(within(family).getByRole('button', { name: /Person A/ }))
    expect(await screen.findByText('Card of p-a')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Everyone' })).toBeTruthy()
  })
})

describe("People's Coming up tile", () => {
  it('shows the next three birthdays and opens the body when pressed', async () => {
    let expanded = 0
    const tile = createElement(
      SlotCardContext.Provider,
      {
        value: {
          expand: () => {
            expanded++
          },
        },
      },
      createElement(cards.coming),
    )
    const core = coreWith()
    show(core, tile)
    const button = await screen.findByRole('button', { name: /Person A/ })
    const rows = [...button.querySelectorAll('[data-tile-row]')].map((r) => r.textContent)
    expect(rows).toEqual(['TodayPerson C', 'Sun 29 NovPerson B6d', 'Thu 15 AprPerson A143d'])
    expect(callsOf(core, 'people.upcoming')).toEqual([{ days: 366 }])
    fireEvent.click(button)
    expect(expanded).toBe(1)
  })
})
