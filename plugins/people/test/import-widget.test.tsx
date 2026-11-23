// @vitest-environment jsdom
// Import contacts in People's body (#1008, #1129), against a mock core: the preview's ticks,
// labels and detail counts, the "Bring their details" switch (on: the ticked cards' details go
// too; off: only the name, nickname and birthday; never a note or a photo), the result line, more
// than one call's worth, a file with no cards, and the empty home's way in. The card file is
// invented here, never an export.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  circles,
  find,
  importPeople,
  list,
  MAX_IMPORT_PEOPLE,
  upcoming,
  type Person,
} from '../contract.ts'
import Widget, { EMPTY_HOME_IMPORT } from '../ui/index.tsx'

const TODAY = '2026-11-23'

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

/** Already here: Person Charlie with the file's birthday, Person Delta without one. */
const HERE: Person[] = [
  person('p-charlie', 'Person Charlie', { birthday: { month: 1, day: 1, year: null } }),
  person('p-delta', 'Person Delta'),
]

/** Everything a card holds besides a name, a nickname and a birthday: none of it may leave. */
const PRIVATE = ['555 0100', 'alpha@example.com', 'Example Street', 'Secret note', 'QUJDREVG']

const FILE = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:Person Alpha',
  'NICKNAME:Al',
  'TEL;TYPE=CELL:+1 555 0100',
  'EMAIL;TYPE=HOME:alpha@example.com',
  'ADR;TYPE=HOME:;;1 Example Street;Example Town;;00000;',
  'NOTE:Secret note about Person Alpha',
  'BDAY:1990-04-15',
  'PHOTO;ENCODING=b;TYPE=JPEG:QUJDREVGR0hJSktM',
  'END:VCARD',
  'BEGIN:VCARD',
  'FN:Person Bravo',
  'BDAY:--0612',
  'END:VCARD',
  'BEGIN:VCARD',
  'FN:Person Charlie',
  'BDAY:--0101',
  'END:VCARD',
  'BEGIN:VCARD',
  'FN:Person Delta',
  'BDAY:19850302',
  'END:VCARD',
  'BEGIN:VCARD',
  'FN:Person Echo',
  'TEL:+1 555 0100',
  'END:VCARD',
  'BEGIN:VCARD',
  'TEL:+1 555 0100',
  'END:VCARD',
  'BEGIN:VCARD',
  'FN:Person Foxtrot',
  'BDAY:2026-02-30',
  'END:VCARD',
].join('\r\n')

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  client = undefined
})

function coreWith(people: Person[]) {
  return new MockCore()
    .handle(list, () => ({ people, today: TODAY, at: '2026-11-23T15:00:00.000Z' }))
    .handle(upcoming, () => ({
      today: TODAY,
      birthdays: [],
      texts: { at: null, daysAhead: null },
    }))
    .handle(circles, () => ({ circles: [], noCircle: 0 }))
    .handle(find, () => ({ hits: [] }))
    .handle(importPeople, ({ people: rows }) => ({ added: rows.length, filled: 0, skipped: 0 }))
}

function show(core: MockCore) {
  client = core.client({ plugin: 'people' })
  return render(createElement(CoreProvider, { client, children: createElement(Widget) }))
}

const importsOf = (core: MockCore) =>
  core.calls.filter((c) => c.action === 'people.import').map((c) => c.input)

/** Opens the Import contacts fold and picks a file made of `text`. */
async function pick(text: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Import contacts' }))
  const input = screen.getByLabelText('Contacts file')
  fireEvent.change(input, {
    target: { files: [new File([text], 'contacts.vcf', { type: 'text/vcard' })] },
  })
}

/** The preview's rows in order: the name and what adding them would do, and the tick. */
function rowsOf(group: HTMLElement) {
  return within(group)
    .getAllByRole('checkbox')
    .map((box) => {
      const label = box.closest('label')
      const ticked = (box as HTMLInputElement).checked
      return `${ticked ? '[x]' : '[ ]'} ${label?.textContent ?? ''}`
    })
}

describe("People's contacts import", () => {
  it('previews the file: birthdays first and ticked, the rest unticked, each with what it does', async () => {
    show(coreWith(HERE))
    await pick(FILE)
    const birthdays = await screen.findByRole('region', { name: 'With a birthday' })
    // Each row counts its card's details by kind; none, nothing.
    expect(rowsOf(birthdays)).toEqual([
      '[x] Person Alpha Al1 address · 1 phone · 1 email15 Aprnew',
      '[x] Person Bravo12 Junnew',
      '[ ] Person Charlie1 Janalready here',
      '[x] Person Delta2 Marfills a birthday',
    ])
    expect(rowsOf(screen.getByRole('region', { name: 'No birthday in the file' }))).toEqual([
      '[ ] Person Echo1 phonenew',
      '[ ] Person Foxtrotnew',
    ])
    expect(
      screen.getByRole('switch', { name: 'Bring their details' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(document.querySelector('[data-import-counts]')?.textContent).toBe(
      '1 card without a name left out; 1 birthday could not be read, so that person comes in without one.',
    )
    expect(screen.getByRole('button', { name: 'Add 3' })).toBeTruthy()
  })

  it("with Bring their details off, sends only the ticked people's name, nickname and birthday", async () => {
    const core = coreWith(HERE).handle(importPeople, () => ({ added: 3, filled: 1, skipped: 0 }))
    show(core)
    await pick(FILE)
    const none = await screen.findByRole('region', { name: 'No birthday in the file' })
    fireEvent.click(within(none).getByRole('checkbox', { name: /^Person Echo/ }))
    const bring = screen.getByRole('switch', { name: 'Bring their details' })
    fireEvent.click(bring)
    expect(bring.getAttribute('aria-checked')).toBe('false')
    // Off, the rows stop counting what won't come.
    expect(document.querySelector('[data-detail-counts]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add 4' }))
    const result = await screen.findByText(
      (_, el) => el?.hasAttribute('data-import-result') === true,
    )
    expect(result.textContent).toBe('Added 3, filled 1 birthday, skipped 0')

    expect(importsOf(core)).toEqual([
      {
        people: [
          { name: 'Person Alpha', nickname: 'Al', birthday: { month: 4, day: 15, year: 1990 } },
          { name: 'Person Bravo', nickname: null, birthday: { month: 6, day: 12, year: null } },
          { name: 'Person Delta', nickname: null, birthday: { month: 3, day: 2, year: 1985 } },
          { name: 'Person Echo', nickname: null, birthday: null },
        ],
      },
    ])
    const sent = JSON.stringify(importsOf(core))
    for (const words of PRIVATE) expect(sent).not.toContain(words)
    expect(sent).not.toMatch(/TEL|EMAIL|ADR|NOTE|PHOTO/)
    // The preview is gone; the line stays.
    expect(screen.queryByRole('region', { name: 'Found in the file' })).toBeNull()
  })

  it("brings each ticked card's details by default, never a note or a photo, and never calls a detail a birthday", async () => {
    // Person Golf is here with the file's birthday: the file can only bring them a phone.
    const here = [person('p-golf', 'Person Golf', { birthday: { month: 5, day: 9, year: null } })]
    const file = [
      FILE.split('\r\nBEGIN:VCARD\r\nFN:Person Bravo')[0] ?? '',
      'BEGIN:VCARD',
      'FN:Person Golf',
      'BDAY:--0509',
      'TEL;TYPE=WORK:+1 555 0177',
      'END:VCARD',
    ].join('\r\n')
    const core = coreWith(here).handle(importPeople, () => ({ added: 1, filled: 1, skipped: 0 }))
    show(core)
    await pick(file)
    const birthdays = await screen.findByRole('region', { name: 'With a birthday' })
    expect(rowsOf(birthdays)).toEqual([
      '[x] Person Alpha Al1 address · 1 phone · 1 email15 Aprnew',
      '[ ] Person Golf1 phone9 Mayalready here',
    ])
    // The owner ticks the person already here, for their phone.
    fireEvent.click(within(birthdays).getByRole('checkbox', { name: /^Person Golf/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 2' }))
    const result = await screen.findByText(
      (_, el) => el?.hasAttribute('data-import-result') === true,
    )
    // Person Golf gained only a phone: "filled in", never "filled 1 birthday".
    expect(result.textContent).toBe('Added 1, filled in 1, skipped 0')

    expect(importsOf(core)).toEqual([
      {
        people: [
          {
            name: 'Person Alpha',
            nickname: 'Al',
            birthday: { month: 4, day: 15, year: 1990 },
            details: [
              { kind: 'phone', label: 'Cell', value: '+1 555 0100' },
              { kind: 'email', label: 'Home', value: 'alpha@example.com' },
              { kind: 'address', label: 'Home', value: '1 Example Street\nExample Town\n00000' },
            ],
          },
          {
            name: 'Person Golf',
            nickname: null,
            birthday: { month: 5, day: 9, year: null },
            details: [{ kind: 'phone', label: 'Work', value: '+1 555 0177' }],
          },
        ],
      },
    ])
    const sent = JSON.stringify(importsOf(core))
    for (const words of ['Secret note', 'QUJDREVG']) expect(sent).not.toContain(words)
  })

  it('sends more than one call holds in pieces, and adds the answers up', async () => {
    const many = MAX_IMPORT_PEOPLE + 1
    const cards = Array.from(
      { length: many },
      (_, i) => `BEGIN:VCARD\r\nFN:Person ${String(i)}\r\nBDAY:--0315\r\nEND:VCARD`,
    ).join('\r\n')
    const core = coreWith([])
    show(core)
    await pick(cards)
    fireEvent.click(await screen.findByRole('button', { name: `Add ${String(many)}` }))
    await screen.findByText((_, el) => el?.hasAttribute('data-import-result') === true)
    const sizes = importsOf(core).map((input) => (input as { people: unknown[] }).people.length)
    expect(sizes).toEqual([MAX_IMPORT_PEOPLE, 1])
    expect(document.querySelector('[data-import-result]')?.textContent).toBe(
      `Added ${String(many)}, filled 0 birthdays, skipped 0`,
    )
  })

  it('says so in one line when the file has no cards', async () => {
    show(coreWith(HERE))
    await pick('Just some words, no contacts here.')
    expect(await screen.findByText('That file has no contacts in it.')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Found in the file' })).toBeNull()
  })

  it('opens from the empty home, with where each phone exports the file', async () => {
    show(coreWith([]))
    fireEvent.click(await screen.findByRole('button', { name: EMPTY_HOME_IMPORT }))
    expect(
      screen.getByRole('button', { name: 'Import contacts' }).getAttribute('aria-expanded'),
    ).toBe('true')
    expect(screen.getByRole('button', { name: 'Choose a contacts file' })).toBeTruthy()
    const howTo = document.querySelector('[data-import-howto]')?.textContent ?? ''
    for (const where of ['iCloud', 'Google Contacts', 'Android']) expect(howTo).toContain(where)
  })
})
