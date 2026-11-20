// To-do's default automations (#943, #109): the lights as cues for focus and time. Each ships off
// until the owner switches it on and picks the room, and reaches Hue only through core (`uses` in
// the manifest, never an import). The room has no default, so nothing personal ships here.
//
// There's no "time's up" breath of light: the master's nudge `todo.timeUpCue` does that with
// core's cue step (the owner's cue room, quiet hours and the daily budget), and an automation on
// the same event would make the room breathe twice.
import { defineAutomation } from '@silas/sdk'

/** The room a cue changes: one of Hue's rooms or zones, which the owner picks. */
const room = { type: 'choice', label: 'Room', from: 'hue.rooms' } as const

/** Brightness and white as `hue.apply` takes them: the bridge's 1–254, and mireds. */
const brightness = (fallback: number) =>
  ({
    type: 'number',
    label: 'Brightness, 1 dim to 254 full',
    min: 1,
    max: 254,
    default: fallback,
  }) as const
const white = (fallback: number) =>
  ({
    type: 'number',
    label: 'White, 153 cool to 500 warm',
    min: 153,
    max: 500,
    default: fallback,
  }) as const

/** A work block starts: the room turns a clear, steady white. */
export const focusLights = defineAutomation({
  id: 'todo.focusLights',
  title: 'Focus light for a work block',
  description: 'When a work block starts, sets the chosen room to a clear, steady white.',
  spec: {
    trigger: { event: 'todo.timerStarted' },
    conditions: [{ payload: 'kind', op: 'eq', value: 'work' }],
    actions: [
      {
        call: 'hue.apply',
        input: {
          kind: 'room',
          id: { param: 'room' },
          on: true,
          bri: { param: 'brightness' },
          ct: { param: 'white' },
        },
      },
    ],
    params: { room, brightness: brightness(220), white: white(300) },
  },
})

/** A break starts: the chosen room goes warm and low, so the break reads as one. */
export const breakLights = defineAutomation({
  id: 'todo.breakLights',
  title: 'Soft light for a break',
  description: 'When a break starts, sets the chosen room to a warm, low white.',
  spec: {
    trigger: { event: 'todo.timerStarted' },
    conditions: [{ payload: 'kind', op: 'eq', value: 'break' }],
    actions: [
      {
        call: 'hue.apply',
        input: {
          kind: 'room',
          id: { param: 'room' },
          on: true,
          bri: { param: 'brightness' },
          ct: { param: 'white' },
        },
      },
    ],
    params: { room, brightness: brightness(90), white: white(450) },
  },
})

export const automations = [focusLights, breakLights]
