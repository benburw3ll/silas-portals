// @vitest-environment jsdom
// A person's card against a mock core: a birthday given from the card without a year shows the
// day and no age, Delete asks first with how many notes go, and the form sends only what is set.
// Invented people only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  circles,
  get,
  giftIdeas,
  note,
  remove,
  update,
  type Note,
  type Person,
} from '../contract.ts'
import {
  birthdayProblem,
  draftInput,
  draftOf,
  draftPatch,
  EMPTY_DRAFT,
  type PersonDraft,
} from '../ui/fields.tsx'
import { BirthdayLine, deleteQuestion, PersonView } from '../ui/person.tsx'

const TODAY = '2026-11-22'
const AT = '2026-11-20T12:00:00.000Z'

function person(over: Partial<Person> = {}): Person {
  return {
    id: 'p1',
    name: 'Person A',
    nickname: null,
    circleId: null,
    circle: null,
    howMet: null,
    metOn: null,
    birthday: null,
    remind: true,
    source: 'widget',
    archivedAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  }
}

const noteOf = (id: string, text: string, kind: Note['kind'] = 'note'): Note => ({
  id,
  personId: 'p1',
  text,
  kind,
  day: '2026-11-20',
  createdAt: AT,
})

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show(core: MockCore, onGone = vi.fn()) {
  client = core.client({ plugin: 'people' })
  const ui = createElement(PersonView, { id: 'p1', today: TODAY, onBack: vi.fn(), onGone })
  return render(createElement(CoreProvider, { client, children: ui }))
}

const callsOf = (core: MockCore, action: string) =>
  core.calls.filter((c) => c.action === action).map((c) => c.input)

describe("a person's card", () => {
  it('gives a person only a name a birthday without a year, and shows "15 Apr" and no age', async () => {
    let stored = person()
    const core = new MockCore()
      .handle(get, () => ({ ...stored, details: [], notes: [], noteCount: 0 }))
      .handle(circles, () => ({ circles: [], noCircle: 1 }))
      .handle(update, ({ birthday }) => {
        if (birthday !== undefined) {
          stored = {
            ...stored,
            birthday:
              birthday === null
                ? null
                : { month: birthday.month, day: birthday.day, year: birthday.year ?? null },
          }
        }
        return stored
      })
    const { container } = show(core)
    expect(await screen.findByRole('heading', { name: 'Person A' })).toBeTruthy()
    expect(screen.getByText(/No birthday yet/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Birthday month'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('Birthday day'), { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // Only the birthday changed, and with no year: the server never gets an invented one.
    await waitFor(() => {
      expect(callsOf(core, 'people.update')).toEqual([
        { id: 'p1', birthday: { month: 4, day: 15 } },
      ])
    })
    await waitFor(() => {
      expect(container.querySelector('[data-birthday-line]')?.textContent).toBe('15 Apr')
    })
    expect(container.textContent).not.toMatch(/turns/)
    expect(screen.getByRole('switch', { name: 'Birthday text' })).toBeTruthy()
  })

  it('says the age and the days to it only when the year is known', () => {
    const { container } = render(
      createElement(BirthdayLine, { birthday: { month: 4, day: 15, year: 1996 }, today: TODAY }),
    )
    expect(container.textContent).toBe('15 Apr · turns 31 in 144 days')
  })

  it('asks before Delete, saying how many notes go, then deletes and closes the card', async () => {
    const onGone = vi.fn()
    const core = new MockCore()
      .handle(get, () => ({
        ...person({ birthday: { month: 4, day: 15, year: null } }),
        details: [],
        notes: [
          noteOf('n3', 'Likes the window seat at Café Example'),
          noteOf('n2', 'A climbing chalk bag', 'gift'),
          noteOf('n1', 'Moved here in the spring'),
        ],
        noteCount: 3,
      }))
      .handle(remove, () => ({ removed: true, notes: 3 }))
    show(core, onGone)
    await screen.findByRole('heading', { name: 'Person A' })

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const question = screen.getByRole('group', {
      name: "Delete Person A and their 3 notes? This can't be undone.",
    })
    expect(callsOf(core, 'people.remove')).toEqual([])

    fireEvent.click(within(question).getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(onGone).toHaveBeenCalledOnce()
    })
    expect(callsOf(core, 'people.remove')).toEqual([{ id: 'p1' }])
    expect(deleteQuestion('Person A', 1)).toBe(
      "Delete Person A and their 1 note? This can't be undone.",
    )
    expect(deleteQuestion('Person A', 0)).toBe("Delete Person A? This can't be undone.")
  })

  it('keeps notes plain, and lists gift ideas from them only when Gift ideas is pressed', async () => {
    let answer: { ideas: string[]; from: number; reason?: string } = {
      ideas: ['A climbing chalk bag', 'A pottery class for two'],
      from: 3,
    }
    const core = new MockCore()
      .handle(get, () => ({
        ...person(),
        details: [],
        notes: [
          noteOf('n3', 'Started climbing in the spring'),
          noteOf('n2', 'Wants a chalk bag', 'gift'),
          noteOf('n1', 'Took a pottery class'),
        ],
        noteCount: 3,
      }))
      .handle(giftIdeas, () => answer)
      .handle(note, ({ personId, text }) => ({
        ...noteOf('n4', text),
        personId,
      }))
    const { container } = show(core)
    await screen.findByRole('heading', { name: 'Person A' })
    // No tick on the add-note row, and no mark on an old gift note: a note is a note.
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('Gift idea')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), {
      target: { value: 'Likes green tea' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Add a note' }))
    await waitFor(() => {
      expect(callsOf(core, 'people.note')).toEqual([{ personId: 'p1', text: 'Likes green tea' }])
    })
    // Never asked on open.
    expect(callsOf(core, 'people.giftIdeas')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Gift ideas' }))
    const box = await screen.findByRole('region', { name: 'Gift ideas' })
    await waitFor(() => {
      expect(
        within(box)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['A climbing chalk bag', 'A pottery class for two'])
    })
    expect(within(box).getByText(/From/).textContent).toBe('From 3 notes')
    expect(callsOf(core, 'people.giftIdeas')).toEqual([{ personId: 'p1', count: 3 }])

    // With no ideas, the answer's reason in its own words.
    answer = { ideas: [], from: 3, reason: "Today's AI budget is spent. Try again tomorrow." }
    fireEvent.click(screen.getByRole('button', { name: 'Gift ideas' }))
    expect(
      await within(box).findByText("Today's AI budget is spent. Try again tomorrow."),
    ).toBeTruthy()
    expect(container.querySelector('[data-gift-ideas] li')).toBeNull()
  })
})

describe('the form', () => {
  it('sends only what is set, and a birthday only with a month and a real day', () => {
    expect(draftInput(EMPTY_DRAFT)).toEqual({})
    const half: PersonDraft = {
      nickname: '  ',
      circle: '',
      howMet: ' ',
      birthday: { month: 4, day: null, year: 1990 },
      metOn: null,
    }
    expect(draftInput(half)).toEqual({})
    const impossible: PersonDraft = {
      ...EMPTY_DRAFT,
      birthday: { month: 2, day: 30, year: null },
    }
    expect(draftInput(impossible)).toEqual({})
    expect(birthdayProblem(impossible.birthday)).toBe(
      "There's no 30 Feb, so the birthday won't be saved.",
    )
    expect(
      draftInput({
        nickname: 'Ace',
        circle: 'Friends',
        howMet: 'Barista at Café Example',
        birthday: { month: 4, day: 15, year: null },
        metOn: '2026-11-20',
      }),
    ).toEqual({
      nickname: 'Ace',
      circle: 'Friends',
      howMet: 'Barista at Café Example',
      birthday: { month: 4, day: 15 },
      metOn: '2026-11-20',
    })
    // Edit sends what changed, and null for a field emptied.
    const was = draftOf(person({ nickname: 'Ace', circle: 'Friends' }))
    expect(draftPatch({ ...was, nickname: '' }, was)).toEqual({ nickname: null })
  })
})
