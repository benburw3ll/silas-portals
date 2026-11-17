// Quit That's shipped automation (#512, #109), off until the owner switches it on and picks the
// switch, its button and the habit: with none picked it can't be switched on, so nothing runs.
import { defineAutomation } from '@silas/sdk'

/** A press of the chosen button on a Hue switch sends the chosen habit's check-in. */
export const buttonCheckIn = defineAutomation({
  id: 'quit-that.buttonCheckIn',
  title: 'A button starts a check-in',
  description:
    'When the chosen button of a Hue switch is pressed, sends the chosen habit’s check-in to Telegram.',
  spec: {
    trigger: { event: 'hue.buttonPressed' },
    conditions: [
      { payload: 'sensorId', op: 'eq', value: { param: 'sensor' } },
      { payload: 'button', op: 'eq', value: { param: 'button' } },
    ],
    actions: [{ call: 'quit-that.startCheckIn', input: { habit: { param: 'habit' } } }],
    params: {
      // Every sensor: a choice's action takes no input, so hue.sensors' `kind` can't narrow it.
      sensor: { type: 'choice', label: 'Switch', from: 'hue.sensors' },
      button: { type: 'number', label: 'Button (1 to 4)', min: 1, max: 4, default: 1 },
      habit: { type: 'choice', label: 'Habit', from: 'quit-that.habitChoices' },
    },
  },
})

export const automations = [buttonCheckIn]
