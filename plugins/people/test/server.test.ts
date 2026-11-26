import type { ActionContract, PluginContext, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  add,
  circles,
  get,
  list,
  note,
  remove,
  removeCircle,
  removeNote,
  setCircle,
  update,
} from '../contract.ts'
import plugin from '../server/index.ts'
import { loadNotes } from '../server/store.ts'

// Invented people and places only.
const T0 = Date.parse('2026-03-02T09:00:00.000Z')
let db: PluginDb
/** A context `min` minutes after T0, on the same database. */
const at = (min = 0) => fakeContext({ now: new Date(T0 + min * 60_000), db })

const impl = (contract: ActionContract) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return found
}

/** Runs an action as core does: the input parsed (defaults filled), the output checked. */
async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> {
  const out = await impl(contract).run(contract.input.parse(input), ctx)
  return contract.output.parse(out)
}

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('People on the server', () => {
  it('is ready on an empty home, with nobody, no circles and no daily line (#206)', async () => {
    const { ctx } = at()
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
    expect((await run(list, {}, ctx)).people).toEqual([])
    expect(await run(circles, {}, ctx)).toEqual({ circles: [], noCircle: 0 })
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
  })

  it('answers a blank or all-spaces name with a sentence, as core runs it (#1207)', async () => {
    const { ctx } = at()
    const refused = { code: 'blank_name', message: 'A person needs a name.' }
    for (const name of ['', '   ']) {
      await expect(run(add, { name }, ctx)).rejects.toMatchObject(refused)
    }
    const a = await run(add, { name: 'Person A' }, ctx)
    await expect(run(update, { id: a.id, name: '  ' }, ctx)).rejects.toMatchObject(refused)
    expect((await run(get, { id: a.id }, ctx)).name).toBe('Person A')
  })

  it('adds a person with a new circle, a birthday without a year and a first note; events carry no words', async () => {
    const { ctx, emitted } = at()
    const a = await run(
      add,
      {
        name: '  Person   A ',
        circle: 'Climbing',
        howMet: 'Barista at Café Example, mornings',
        birthday: { month: 2, day: 29 },
        note: 'Likes oat milk',
      },
      ctx,
    )
    expect(a).toMatchObject({
      name: 'Person A',
      circle: 'Climbing',
      howMet: 'Barista at Café Example, mornings',
      birthday: { month: 2, day: 29, year: null },
      remind: true,
      source: 'widget',
      archivedAt: null,
    })
    const b = await run(add, { name: 'Person B', circle: ' CLIMBING ' }, ctx)
    expect(b.circleId).toBe(a.circleId)
    expect(b.birthday).toBeNull()

    const all = await run(circles, {}, ctx)
    expect(all.circles.map((c) => [c.name, c.count])).toEqual([['Climbing', 2]])
    const card = await run(get, { id: a.id }, ctx)
    expect(card.notes.map((n) => [n.text, n.kind, n.day])).toEqual([
      ['Likes oat milk', 'note', '2026-03-02'],
    ])
    expect(card.noteCount).toBe(1)

    expect(emitted.find((e) => e.topic === 'people.added')?.payload).toEqual({
      personId: a.id,
      hasBirthday: true,
      source: 'widget',
      at: '2026-03-02T09:00:00.000Z',
    })
    expect(emitted.find((e) => e.topic === 'people.noted')?.payload).toEqual({
      personId: a.id,
      noteId: card.notes[0]?.id,
      kind: 'note',
      at: '2026-03-02T09:00:00.000Z',
    })
    expect(emitted.map((e) => e.topic)).toContain('people.updated')
    const sent = JSON.stringify(emitted)
    for (const word of ['Person', 'Climbing', 'Café', 'oat']) expect(sent).not.toContain(word)
  })

  it('changes and clears fields, archives and brings back, and refuses an unknown id', async () => {
    const { ctx } = at()
    const a = await run(add, { name: 'Person A', nickname: 'A' }, ctx)
    const later = at(5).ctx
    const changed = await run(
      update,
      { id: a.id, circle: 'Work', birthday: { month: 7, day: 4, year: 1990 }, remind: false },
      later,
    )
    expect(changed).toMatchObject({
      nickname: 'A',
      circle: 'Work',
      birthday: { month: 7, day: 4, year: 1990 },
      remind: false,
      updatedAt: '2026-03-02T09:05:00.000Z',
    })

    const cleared = await run(
      update,
      { id: a.id, nickname: null, circle: null, birthday: null, archived: true },
      later,
    )
    expect(cleared).toMatchObject({ nickname: null, circle: null, circleId: null, birthday: null })
    expect(cleared.archivedAt).toBe('2026-03-02T09:05:00.000Z')
    expect((await run(list, {}, later)).people).toEqual([])
    expect((await run(list, { archived: true }, later)).people.map((p) => p.id)).toEqual([a.id])
    const back = await run(update, { id: a.id, archived: false }, later)
    expect(back.archivedAt).toBeNull()

    await expect(run(update, { id: 'nobody', name: 'Person C' }, later)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(run(get, { id: 'nobody' }, later)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('removing a person removes every note of theirs and no one else’s', async () => {
    const { ctx } = at()
    const a = await run(add, { name: 'Person A', note: 'Moved to a new flat' }, ctx)
    const b = await run(add, { name: 'Person B' }, ctx)
    // An older caller's `gift: true` is ignored: every note is plain (#1125).
    await run(note, { personId: a.id, text: 'A book on birds', gift: true }, at(1).ctx)
    const kept = await run(note, { personId: b.id, text: 'Plays chess' }, ctx)

    const card = await run(get, { id: a.id }, ctx)
    expect(card.notes.map((n) => n.kind)).toEqual(['note', 'note'])
    expect(await impl(remove).describe?.({ id: a.id }, ctx)).toBe('Person A, with 2 notes')

    expect(await run(remove, { id: a.id }, ctx)).toEqual({ removed: true, notes: 2 })
    await expect(run(get, { id: a.id }, ctx)).rejects.toMatchObject({ code: 'not_found' })
    expect(await run(remove, { id: a.id }, ctx)).toEqual({ removed: false, notes: 0 })
    expect((await run(get, { id: b.id }, ctx)).notes.map((n) => n.id)).toEqual([kept.id])

    expect(await run(removeNote, { noteId: kept.id }, ctx)).toEqual({ removed: true })
    expect(await run(removeNote, { noteId: kept.id }, ctx)).toEqual({ removed: false })
    await expect(run(note, { personId: a.id, text: 'Too late' }, ctx)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('saves no note for a person who is not there, and answers not found', async () => {
    const { ctx, emitted } = at()
    await expect(
      run(note, { personId: '01900000-0000-7000-8000-000000000001', text: 'Orphan' }, ctx),
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await loadNotes(ctx)).toEqual([])
    expect(emitted).toEqual([])
  })

  it('makes and renames circles by words in any case, and removing one keeps its people', async () => {
    const { ctx } = at()
    const family = await run(setCircle, { name: 'Family' }, ctx)
    expect((await run(setCircle, { name: ' family ' }, ctx)).id).toBe(family.id)
    const friends = await run(setCircle, { name: 'Friends' }, ctx)
    expect(friends.sort).toBeGreaterThan(family.sort)
    await expect(run(setCircle, { id: friends.id, name: 'FAMILY' }, ctx)).rejects.toMatchObject({
      code: 'circle_exists',
    })
    expect((await run(setCircle, { id: friends.id, name: 'Book club' }, ctx)).name).toBe(
      'Book club',
    )

    const a = await run(add, { name: 'Person A', circle: 'family' }, ctx)
    expect(a.circleId).toBe(family.id)
    expect((await run(list, { circle: 'Family' }, ctx)).people.map((p) => p.id)).toEqual([a.id])
    await expect(run(list, { circle: 'Nobody here' }, ctx)).rejects.toMatchObject({
      code: 'unknown_circle',
    })

    expect(await impl(removeCircle).describe?.({ id: family.id }, ctx)).toBe('Family')
    expect(await impl(setCircle).describe?.({ id: family.id, name: 'Kin' }, ctx)).toBe(
      'Rename the Family circle to Kin',
    )
    expect(await impl(setCircle).describe?.({ name: 'Work' }, ctx)).toBe('New circle Work')
    expect(await run(removeCircle, { id: family.id }, ctx)).toEqual({ removed: true })
    expect(await run(removeCircle, { id: family.id }, ctx)).toEqual({ removed: false })
    expect((await run(get, { id: a.id }, ctx)).circle).toBeNull()
    expect(await run(circles, {}, ctx)).toMatchObject({
      circles: [{ name: 'Book club', count: 0 }],
      noCircle: 1,
    })
  })
})
