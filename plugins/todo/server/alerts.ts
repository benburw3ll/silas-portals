// To-do's alert (ADR-0015): an evening reminder with Snooze and Done. Like every nudge a
// portal ships, it starts off; the owner turns it on in the hub or with `cli alerts on`.
import { defineAlert, type AlertDef } from '@silas/sdk'
import { z } from 'zod'

const ReminderOptions = z.object({
  snoozeMinutes: z
    .int()
    .min(5)
    .max(240)
    .default(60)
    .describe('How long Snooze holds the reminder back, in minutes'),
})

export const reminder: AlertDef<typeof ReminderOptions> = defineAlert({
  name: 'todo.reminder',
  title: 'To-do reminder',
  description: 'Sent by todo.remind each evening, until Done is pressed that day.',
  options: ReminderOptions,
  defaultOn: false,
  onButton: async ({ button }, ctx) => {
    // Done mutes the day's key, so the later evening runs stay quiet; tomorrow is a new key.
    if (button === 'done') return { text: '✅ To-do: done for today.', mute: true }
    const { snoozeMinutes } = await ctx.alerts.options(reminder)
    return { text: `⏰ Snoozed for ${String(snoozeMinutes)} min.`, snoozeMinutes }
  },
})
