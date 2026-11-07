// Ring's default automation (#160), off until the owner switches it on and picks the room. It
// reaches Hue only through core: `uses` in the manifest, never an import.
import { defineAutomation } from '@silas/sdk'

/** A ring after dark turns a room on for a few minutes; Hue leaves a room that's already on. */
export const porchLightAfterDark = defineAutomation({
  id: 'ring.porchLightAfterDark',
  title: 'Doorbell after dark lights a room',
  description:
    'When the doorbell rings while the sun is down, turns the chosen room on for a few minutes, unless a light there is already on.',
  spec: {
    trigger: { event: 'ring.ding' },
    conditions: [{ sun: 'down' }],
    actions: [
      {
        call: 'hue.lightFor',
        input: { roomId: { param: 'room' }, minutes: { param: 'minutes' } },
      },
    ],
    params: {
      room: { type: 'choice', label: 'Room', from: 'hue.rooms' },
      minutes: { type: 'number', label: 'Minutes on', min: 1, max: 60, default: 5 },
    },
  },
})

export const automations = [porchLightAfterDark]
