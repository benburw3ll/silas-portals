import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'whoop',
  name: 'WHOOP',
  version: '0.1.0',
  description:
    "Recovery, strain and sleep from WHOOP's developer API (v2), with HRV, resting heart rate, a 7-day chart and the bedtime's trend.",
  apiVersion: SDK_API_VERSION,
  // Its whole view fits the pane (ui/index.tsx, ROOMY), so `wide` asks for no more than the
  // pane's own 656 by 632: the console grows nothing and offers no Expand for it.
  sizes: { compact: { width: 380 }, wide: { width: 656, height: 632 }, tile: 1 },
  // The console tile's rings (ADR-0048): sleep, recovery and strain from the stored snapshot.
  scene: {
    glyph: 'band',
    glance: [{ id: 'rings', label: 'Sleep, recovery and strain', shape: 'rings' }],
  },
  keywords: ['recovery', 'strain', 'sleep', 'slept', 'bedtime', 'hrv', 'heart rate', 'workout'],
  // WHOOP's registered redirect URI, http://localhost:8767/callback (ADR-0016).
  callbackPorts: [8767],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({
    // The data catalog (#106): recovery, strain and sleep are the body: health.
    knows: {
      data: [
        {
          name: 'whoop_snapshot',
          kind: 'table',
          about:
            "WHOOP's latest data: recovery, HRV, resting heart rate, strain, sleep, average bedtime and 7 days",
          granularity: 'latest',
          class: 'health',
          readBy: ['whoop.data', 'whoop.dashboard'],
        },
        {
          name: 'whoop_days',
          kind: 'table',
          about:
            'One row per day woken into: recovery, day strain, hours slept, sleep performance and bedtime',
          granularity: 'day',
          class: 'health',
          readBy: ['whoop.days', 'whoop.bedtimes', 'whoop.dashboard'],
        },
        // The shared timeline (#105, ADR-0086): whoop_days' numbers, one value per day woken into.
        {
          name: 'whoop.recovery',
          kind: 'metric',
          about: 'Recovery score per day woken into, 0 to 100',
          unit: 'percent',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'recovery', role: 'outcome', part: 'morning', better: 'higher' },
        },
        {
          name: 'whoop.strain',
          kind: 'metric',
          about: "Day strain on WHOOP's own 0 to 21 scale, per day woken into",
          unit: 'score',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'strain', role: 'lever' },
        },
        {
          name: 'whoop.sleep',
          kind: 'metric',
          about: 'Time asleep in the main sleep of the night that opens the day',
          unit: 'ms',
          granularity: 'day',
          class: 'health',
          readBy: [],
          notice: { label: 'sleep', role: 'both', part: 'morning', better: 'higher' },
        },
        {
          name: 'whoop.sleep_performance',
          kind: 'metric',
          about: 'Sleep performance per day woken into, 0 to 100',
          unit: 'percent',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        // No `notice`: its words read a ms value as a length of time, never as a clock time.
        {
          name: 'whoop.bedtime',
          kind: 'metric',
          about: 'When the owner fell asleep, as time past noon the day before: 12 h is midnight',
          unit: 'ms',
          granularity: 'day',
          class: 'health',
          readBy: ['whoop.bedtimes'],
        },
      ],
    },
  }),
})
