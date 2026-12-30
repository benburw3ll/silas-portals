import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'red-light',
  name: 'Red Light',
  version: '0.1.0',
  description: 'Keeps the score of red lights dodged, late and failed, and holds the lock rules.',
  apiVersion: SDK_API_VERSION,
  // A tab under the lights portal (ADR-0068 decision 7): one console row, a tab each.
  tabOf: 'hue',
  sizes: { compact: { width: 380 }, wide: { width: 656, height: 760 }, tile: 1 },
  keywords: ['red light', 'red lights', 'dodged'],
  // Core's lock nudge events and the lights portal's lock event (#491): it listens to them, and
  // to the pause of the lock rules (ADR-0097), so its body shows a pause Silas made at once.
  listens: [
    'core.nudgeStarted',
    'core.nudgeEnded',
    'core.nudgeDodged',
    'core.lockPauseChanged',
    'hue.lockChanged',
  ],
  // ADR-0037 decision 5: the lights portal's rooms (a read, for an old room rule's name) and
  // bulbs (a read, for the list and a rule's bulb), and core's owner actions on lock rules,
  // which only its widget calls, on the owner's click. It never locks, unlocks or starts a nudge.
  uses: [
    'hue.rooms',
    'hue.lights',
    'nudges.setTime',
    'nudges.switchOff',
    'nudges.clearLight',
    'nudges.setLight',
    'nudges.allowLock',
    'nudges.setBack',
    // The pause of every lock rule (ADR-0097): the switch at the top of its body, on a click.
    'nudges.pause',
    // A read its server makes for the due view's next deadline (#740).
    'nudges.list',
    // The bulb box's Daily items (ADR-0094): a rule there can name one, keyed by its id.
    'todo.dailyItems',
  ],
  noNamedEvents:
    'It keeps the score of other portals’ nudges, so nothing happens in it that another portal would wait for.',
  // The due view (#701): what is red and since when, for the console's strip and pane.
  scene: {
    glyph: 'bulb',
    glance: [
      { id: 'line', label: 'Red lights', shape: 'line' },
      { id: 'next', label: 'Red since', shape: 'due' },
    ],
  },
  // The portal master (ADR-0025): a daily line from its own table; no wants. The owner's `may`
  // for core's actions lives here too (core ships them at auto; Never stops them), set in
  // the hub: a manifest can't ship a `may` for another's action.
  // Its draft is its own widget's alone: shipped at Never, so another portal that names it in
  // `uses` is refused, while its own widget's call (its own scope) never meets `may`.
  master: defineMaster({
    // The data catalog (#106): each run says whether a goal the owner set (a weigh-in, the
    // meals, a habit) was done before its light went red, so the runs are habits: health.
    knows: {
      data: [
        {
          name: 'red_light_runs',
          kind: 'table',
          about:
            'One run per lock nudge (or owner goal) and day: when its light went red, when it ended and how',
          granularity: 'day',
          class: 'health',
          readBy: ['red-light.score'],
        },
      ],
    },
    may: { 'red-light.draftRule': 'never' },
  }),
})
