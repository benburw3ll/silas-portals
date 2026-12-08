// Synthetic portals for the lock rules (ADR-0037): one goal with a lock nudge and one without, a
// stand-in for the lights portal's rooms, and a portal on the allow-list. Invented names only.
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'

const manifest = (id: string, extra: object = {}) =>
  defineManifest({
    id,
    name: id === 'zorbgoal' ? 'Example Goal' : id,
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    ...extra,
  })

export const LOCK_NUDGE = 'zorbgoal.doneBy'
export const PLAIN_NUDGE = 'zorbgoal.plain'
/** A lock nudge only its portal's code starts: it has no time to change. */
export const CODE_NUDGE = 'zorbgoal.fromCode'

/**
 * "Example Goal": a time want its lock nudge starts at, with old quiet hours of its own at noon,
 * accepted and ignored (ADR-0066).
 */
export const goal: PluginDef = definePlugin({
  manifest: manifest('zorbgoal', {
    master: defineMaster({
      wants: z.object({
        doneBy: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Done by'),
      }),
      nudges: [
        {
          name: LOCK_NUDGE,
          title: 'Example Goal',
          description: 'test',
          text: 'Example Goal time.',
          startAt: { want: 'doneBy' },
          ladder: [{ kind: 'lock', afterMinutes: 0 }],
          window: 'untilDayEnd',
          quietHours: { from: '12:00', to: '13:00' },
        },
        {
          name: CODE_NUDGE,
          title: 'Example From Code',
          description: 'test',
          text: 'Example From Code time.',
          ladder: [{ kind: 'lock', afterMinutes: 0 }],
        },
        {
          name: PLAIN_NUDGE,
          title: 'Example Plain',
          description: 'test',
          text: 'Example Plain time.',
          startAt: { want: 'doneBy' },
        },
      ],
    }),
  }),
})

export const OTHER_NUDGE = 'zorbother.lockMe'

/** "Example Other": a second portal with a timed lock nudge, for "one light, one rule". */
export const otherGoal: PluginDef = definePlugin({
  manifest: manifest('zorbother', {
    master: defineMaster({
      wants: z.object({
        by: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('By'),
      }),
      nudges: [
        {
          name: OTHER_NUDGE,
          title: 'Example Other',
          description: 'test',
          text: 'Example Other time.',
          startAt: { want: 'by' },
          ladder: [{ kind: 'lock', afterMinutes: 0 }],
          window: 'untilDayEnd',
        },
      ],
    }),
  }),
})

/** The lights portal's stand-in: "Example Room" is room "7". */
export const lights: PluginDef = definePlugin({
  manifest: manifest('hue'),
  actions: [
    implement(
      defineAction({
        name: 'hue.rooms',
        description: 'test',
        input: z.object({}),
        output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
        tool: false,
      }),
      () => ({ choices: [{ id: '7', label: 'Example Room' }] }),
    ),
  ],
})

/**
 * A portal with the allow-listed id, naming the six actions and the read (#740); `uses` can be
 * swapped for a test.
 */
export const scorePortal = (
  uses: string[] = [
    'nudges.setTime',
    'nudges.switchOff',
    'nudges.clearLight',
    'nudges.setLight',
    'nudges.allowLock',
    'nudges.setBack',
    'nudges.list',
  ],
): PluginDef =>
  definePlugin({ manifest: manifest('red-light', { uses, master: defineMaster({}) }) })
