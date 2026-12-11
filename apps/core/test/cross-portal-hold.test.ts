// A rule across two portals, end to end (ADR-0088, #1417): "a weekly task, and hold a room red when
// it isn't ticked by a time, until it is". The real To-do server and the lights portal on the fake
// bridge, the fake AI client and a fake clock; Silas's own tool makes the rule and the engine runs
// it. Synthetic tasks, rooms and ids only.
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import { testApp } from './helpers.ts'

/** The fake bridge's first room, and its two lights. */
const ROOM = '1'
const KEY_OF_RULE = 'rule.exampleTask'

// A Friday.
let clock = new Date('2026-03-20T12:00:00.000Z')
const now = () => clock
const at = (iso: string) => {
  clock = new Date(iso)
}

/** "Fridays at 20:00, if the task is still due: hold the room red until it is done, 4 hours at most." */
const holdSpec = (task: string) =>
  JSON.stringify({
    trigger: { at: '20:00', days: ['fri'] },
    conditions: [
      {
        check: 'todo.taskDue',
        input: { task: { param: 'task' } },
        path: 'due',
        op: 'eq',
        value: true,
      },
    ],
    actions: [
      {
        call: 'hue.lock',
        input: { room: { param: 'room' }, key: KEY_OF_RULE, colour: '#ff0000', fadeMinutes: 0 },
      },
      {
        wait: {
          minutes: 240,
          until: {
            event: 'todo.taskDone',
            payload: [{ path: 'choreId', op: 'eq', value: { param: 'task' } }],
          },
          onEvent: 'continue',
        },
      },
      { call: 'hue.unlock', input: { key: KEY_OF_RULE } },
    ],
    params: {
      task: { type: 'choice', label: 'Task', from: 'todo.tasks', default: task },
      room: { type: 'choice', label: 'Room', from: 'hue.rooms', default: ROOM },
    },
  })

interface Draft {
  summary: string
  dryRun: string
  problems: string[]
  needs: { action: string; may: string }[]
}

async function setup() {
  at('2026-03-20T12:00:00.000Z')
  const bridge = fakeBridge()
  const hue = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const t = await testApp({
    plugins: [todoPlugin, hue],
    now,
    automations: true,
  })
  if (t.automations === undefined) throw new Error('no engine')
  const engine = t.automations
  await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
  await t.profile.update({ timeZone: 'Etc/UTC' })
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await t.delivery?.idle()
      await engine.idle()
    }
  }
  const call = async <T>(name: string, input: unknown): Promise<T> => {
    const res = await t.host.call(name, input)
    if (!res.ok) throw new Error(`${name}: ${res.error}`)
    await settle()
    return res.output as T
  }
  /** A weekly task for Fridays: on today's list, with the id its copies keep. */
  const weekly = async () =>
    await call<{ id: string; choreId: string; day: string }>('todo.add', {
      title: 'Example task',
      repeatOn: ['fri'],
    })
  const held = async () =>
    (await call<{ choices: { id: string; locked: boolean }[] }>('hue.lights', {})).choices
      .filter((l) => l.locked)
      .map((l) => l.id)
  /** Silas's tool, as a turn would call it. */
  const silas = async <T>(input: unknown) => await call<T>('assistant.automations', input)
  /** Asks to save the rule, presses Confirm, lets its calls run without asking, and turns it on. */
  const save = async (task: string) => {
    const asked = await silas<{ pending: boolean; confirm: { id: number; change: string } }>({
      action: 'save',
      title: 'Example task or the room goes red',
      spec: holdSpec(task),
    })
    const said = await t.confirms.pressFromHub(
      asked.confirm.id,
      'confirm',
      AbortSignal.timeout(5000),
    )
    await t.masters.update(hue, { may: { 'hue.lock': 'auto', 'hue.unlock': 'auto' } })
    const on = await t.call('PATCH', '/v1/automations/core.chat1', {
      token: t.admin,
      body: { on: true },
    })
    expect(on.status).toBe(200)
    return { asked, said }
  }
  const tick = async (iso: string) => {
    at(iso)
    await engine.tick(clock)
    await settle()
  }
  return { t, engine, call, weekly, held, silas, save, tick }
}

describe('a weekly task that holds a room red until it is done (ADR-0088)', () => {
  it('passes the checks, is held for Confirm, and what Silas is told never holds the answer', async () => {
    const s = await setup()
    // Drafted for a task To-do doesn't know, then for one that is due: Silas is told the same.
    const unknown = await s.silas<{ draft: Draft }>({ action: 'draft', spec: holdSpec('none') })
    const task = await s.weekly()
    expect(task.day).toBe('2026-03-20')
    const due = await s.silas<{ draft: Draft }>({ action: 'draft', spec: holdSpec(task.choreId) })
    expect(due.draft.problems).toEqual([])
    expect(due.draft.dryRun).toContain('if what it asks holds then')
    expect(due.draft.dryRun).toBe(unknown.draft.dryRun)
    // The hold reads as one line: what is held, until what, for how long at most, and the action
    // that ends it, so no call rides in the line unseen.
    expect(due.draft.summary).toBe(
      'At 20:00 on fri, if a task today (Task) says due: lock lights in a colour (Room) until a task is marked done and chore id is the set task, at most 4 hours, then end a lock',
    )
    expect(due.draft.needs.map((n) => n.action)).toEqual(['hue.lock', 'hue.unlock'])
    // A setting spelt as the lights don't take it would be dropped unread: named, so it is fixed.
    const misspelt = holdSpec(task.choreId).replace('"colour"', '"color"')
    const stray = await s.silas<{ draft: Draft }>({ action: 'draft', spec: misspelt })
    expect(stray.draft.problems).toEqual([
      expect.stringMatching(/^actions\.0\.input\.color: "hue\.lock" takes no "color" \(it takes /),
    ])

    // Asked to save, it waits for the owner's press: nothing is saved by the asking.
    const { asked, said } = await s.save(task.choreId)
    expect(asked.pending).toBe(true)
    expect(asked.confirm.change).toContain('Only if: ')
    // The lock and its unlock both ask first, and the card says the one step once.
    expect(JSON.stringify(asked.confirm).split('Saved switched off until').length - 1).toBe(1)
    expect(said).toContain('Saved, switched off: Example task or the room goes red.')
    expect(await s.engine.get('core.chat1')).toMatchObject({ source: 'owner', on: true })
  })

  it('holds the room red at the time while the task is due, and lets go when it is ticked', async () => {
    const s = await setup()
    const task = await s.weekly()
    await s.save(task.choreId)
    expect(await s.held()).toEqual([])

    await s.tick('2026-03-20T20:00:00.000Z')
    expect(await s.held()).toEqual(['1', '2'])
    // Ticked an hour on: the wait ends on To-do's own event, and the lock with it.
    at('2026-03-20T21:00:00.000Z')
    const done = await s.call<{ repeat: { day: string; choreId: string } | null }>('todo.done', {
      id: task.id,
    })
    expect(await s.held()).toEqual([])
    expect((await s.engine.runs('core.chat1')).map((r) => r.outcome)).toEqual(['done'])
    // Its next copy is next Friday's, under the same id, so the rule still means this task.
    expect(done.repeat).toMatchObject({ day: '2026-03-27', choreId: task.choreId })

    // The Friday after, ticked before the time: the check says not due, and nothing is held.
    at('2026-03-27T09:00:00.000Z')
    const next = await s.call<{ choices: { id: string }[] }>('todo.tasks', {})
    expect(next.choices.map((c) => c.id)).toEqual([task.choreId])
    await s.call('todo.done', { title: 'Example task' })
    await s.tick('2026-03-27T20:00:00.000Z')
    expect(await s.held()).toEqual([])
    await s.engine.flushSkips()
    expect((await s.engine.get('core.chat1'))?.lastSkipReason).toBe('condition')
    expect(await s.engine.runs('core.chat1')).toHaveLength(1)
    expect(s.t.fakeAi.requests).toEqual([])
  })
})
