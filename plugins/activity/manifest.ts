import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'activity',
  name: 'PC activity',
  version: '0.1.0',
  description:
    "What the PC is used for: time in the owner's own app groups, lock and idle, as events.",
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 360 }, wide: { width: 656, height: 760 }, tile: 1 },
  keywords: [],
  scene: { glyph: 'generic' },
  master: defineMaster({
    knows: {
      catalog: [
        "Today's minutes by the owner's app groups, the other minutes and the total, read with activity.summary: no apps.",
      ],
    },
    // A sense (ADR-0036): its view, its app list, its switches and its delete are the owner's
    // alone, in the widget. No portal, automation, nudge or Silas reaches them; the shell's
    // samples come through core's internal call. Silas's one read is the day's summary (#1083).
    may: {
      'activity.summary': 'auto',
      'activity.today': 'never',
      'activity.apps': 'never',
      'activity.saveApp': 'never',
      'activity.deleteApp': 'never',
      'activity.saveGroup': 'never',
      'activity.deleteGroup': 'never',
      'activity.setPaused': 'never',
      'activity.setSettings': 'never',
      'activity.forget': 'never',
    },
  }),
  // Off in every home, dev ones included, until the owner switches it on (decision 1).
  offByDefault: true,
})
