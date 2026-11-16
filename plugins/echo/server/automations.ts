// The Echo portal's example automation (#109), off until the owner switches it on and picks a
// switch. Its alert text is fixed: it never carries a label.
import { defineAutomation } from '@silas/sdk'

/** When the chosen switch turns on (the Echo heard it), an alert. */
export const switchAlert = defineAutomation({
  id: 'echo.switchAlert',
  title: 'When a switch turns on, send an alert',
  description: 'When the Echo turns the chosen switch on, sends a fixed alert.',
  spec: {
    trigger: { event: 'echo.switched' },
    conditions: [
      { payload: 'switchId', op: 'eq', value: { param: 'switch' } },
      { payload: 'on', op: 'eq', value: true },
    ],
    actions: [{ alert: { text: 'An Echo switch turned on.' } }],
    params: { switch: { type: 'choice', label: 'Switch', from: 'echo.switches' } },
  },
})

export const automations = [switchAlert]
