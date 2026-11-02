// WHOOP widget, hub side: the snapshot the widget fetches into data\whoop\latest.json (the hub never calls the WHOOP API itself).
import * as P from '../../shared/paths.mjs'
import { readJson, tool } from '../../hub/lib.mjs'
export const tools = [
  tool('whoop_data', 'WHOOP widget: latest recovery %, HRV, resting heart rate, day strain, sleep (hours, performance, efficiency) and the last 7 days. Use for recovery, strain, sleep or HRV questions.', {}, async () => ({ ok: true, ...readJson(`${P.DATA}\\whoop\\latest.json`) })),
]
export const labels = { whoop_data: 'Read recovery, strain, sleep' }
