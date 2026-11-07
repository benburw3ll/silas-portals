// Hue's default automations (#160), both off until the owner switches them on. Nothing personal
// here: the owner picks the room and changes the time in settings.
import { defineAutomation } from '@silas/sdk'

/** At a set time, every light off, when the bridge was read lately and some light is on. */
export const allOffLate = defineAutomation({
  id: 'hue.allOffLate',
  title: 'All lights off late',
  description: 'At the set time, turns every light off if any is still on.',
  spec: {
    trigger: { at: { param: 'time' } },
    conditions: [{ latest: 'hue.updated', path: 'lightsOn', op: 'gt', value: 0, maxAgeMinutes: 5 }],
    actions: [{ call: 'hue.set', input: { target: 'all', power: 'off' } }],
    params: { time: { type: 'time', label: 'Time', default: '23:30' } },
  },
})

/** Around sunset, a room on, when every light is off. */
export const roomOnAtSunset = defineAutomation({
  id: 'hue.roomOnAtSunset',
  title: 'A room on at sunset',
  description: 'Around sunset, turns the chosen room on if every light is off.',
  spec: {
    trigger: { sun: 'sunset', offsetMinutes: { param: 'offset' } },
    conditions: [{ latest: 'hue.updated', path: 'lightsOn', op: 'eq', value: 0, maxAgeMinutes: 5 }],
    actions: [{ call: 'hue.apply', input: { kind: 'room', id: { param: 'room' }, on: true } }],
    params: {
      room: { type: 'choice', label: 'Room', from: 'hue.rooms' },
      offset: {
        type: 'number',
        label: 'Minutes from sunset (negative is before)',
        min: -180,
        max: 180,
        default: -15,
      },
    },
  },
})

export const automations = [allOffLate, roomOnAtSunset]
