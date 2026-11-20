// To-do's default automations (#943): their shape against the portal's own events. Core's checks
// against Hue's real actions, and a run, are in apps/core/test/todo-automations.test.ts, since a
// portal never imports another's files. Synthetic ids only.
import { AutomationSpec, specNames } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { timerStarted } from '../contract.ts'
import { automations, breakLights, focusLights } from '../server/automations.ts'

/** What the manifest's `uses` must list for them. */
const USES = ['hue.apply', 'hue.rooms']

describe("To-do's default automations", () => {
  it('cue a work block and a break on the timer, reach Hue only through uses, and ship with no room picked', () => {
    expect(automations).toEqual([focusLights, breakLights])
    for (const [def, kind] of [
      [focusLights, 'work'],
      [breakLights, 'break'],
    ] as const) {
      const spec = AutomationSpec.parse(def.spec)
      expect(spec.trigger).toEqual({ event: timerStarted.topic })
      expect(spec.conditions).toEqual([{ payload: 'kind', op: 'eq', value: kind }])
      // The condition's value is one the event can carry.
      const payload = { sessionId: 's-1', kind, minutes: 25, endsAt: '2030-01-01T10:25:00.000Z' }
      expect(timerStarted.payload.safeParse(payload).success).toBe(true)
      const names = specNames(spec)
      expect(names.topics.map((t) => t.name)).toEqual([timerStarted.topic])
      expect([...new Set(names.actions.map((a) => a.name))].sort()).toEqual(USES)
      // No room ships: until the owner picks one it can't be switched on.
      expect(spec.params.room).toEqual({
        type: 'choice',
        label: 'Room',
        from: 'hue.rooms',
        required: true,
      })
    }
  })
})
