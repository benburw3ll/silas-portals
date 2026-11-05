// The example alert (ADR-0015): a reminder with Snooze and Done buttons, raised by example.nudge.
import { defineAlert, type AlertDef } from '@widgetbutler/sdk'
import { z } from 'zod'

const ReminderOptions = z.object({
  snoozeMinutes: z.number().int().min(1).max(120).default(10).describe('Snooze, in minutes'),
})

export const reminder: AlertDef<typeof ReminderOptions> = defineAlert({
  name: 'example.reminder',
  title: 'Example reminder',
  description: 'A test alert, sent when example.nudge is called.',
  options: ReminderOptions,
  onButton: async ({ key, button }, ctx) => {
    if (button === 'done') return { text: `✅ Reminder "${key}" done.`, resolve: true }
    const { snoozeMinutes } = await ctx.alerts.options(reminder)
    return { text: `⏰ Snoozed for ${String(snoozeMinutes)} min.`, snoozeMinutes }
  },
})
