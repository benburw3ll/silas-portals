// Physique widget, hub side: read-only access to the check-ins in Documents\Physique (photos are counted, never sent).
import * as P from '../../shared/paths.mjs'
import { readJson, tool } from '../../hub/lib.mjs'
function physiqueCheckins({ limit } = {}) {
  const c = readJson(`${P.DOCS}\\Physique\\checkins.json`); const n = Math.max(1, Math.min(20, Number(limit) || 5))
  return { ok: true, total: c.length, checkins: [...c].sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-n).map(({ photos, ...x }) => ({ ...x, photos: photos?.length || 0 })) }
}
export const tools = [
  tool('physique_checkins', 'Physique widget: progress check-ins (date, weight, notes, status, scores). Use for physique, body composition or check-in questions.', { limit: { type: 'number', description: 'How many recent check-ins, default 5' } }, physiqueCheckins),
]
export const labels = { physique_checkins: 'Read check-ins' }
