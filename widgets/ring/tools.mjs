// Ring widget, hub side: talks to the Ring server (server.mjs on 127.0.0.1:8765). The /ring command, the AI tools, and the doorbell alerts in hub\bot.mjs use it.
import { esc, strip, hooks, tool } from '../../hub/lib.mjs'
export const RING = 'http://127.0.0.1:8765'
export async function ringJson(p) { const r = await fetch(RING + p, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('Ring server HTTP ' + r.status); return r.json() }
export async function hRingSnap(force) {
  const cams = await ringJson('/api/cameras'); if (!cams.length) return { text: 'No Ring cameras' }
  const c = cams[0]; const r = await fetch(`${RING}/api/snapshot/${c.id}${force ? '?force=1' : ''}`, { signal: AbortSignal.timeout(30000) })
  if (!r.ok) return { text: 'Snapshot unavailable (HTTP ' + r.status + ')' }
  const t = r.headers.get('x-snapshot-time'); return { photo: Buffer.from(await r.arrayBuffer()), text: `📷 ${esc(c.name)} — ${t ? new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' }) : ''} · battery ${c.battery ?? '?'}%`, buttons: [[{ text: '🔄 Fresh snapshot', callback_data: 'ring:snapf' }, { text: '📋 Events', callback_data: 'ring:events' }]] }
}
export async function hRingEvents() {
  const cams = await ringJson('/api/cameras'); const out = []
  for (const c of cams) { const ev = await ringJson(`/api/history/${c.id}?limit=8`); out.push(`<b>${esc(c.name)}</b>`, ...ev.map(e => `• ${e.local || e.time} — ${e.kind}${e.cv ? ' (' + e.cv + ')' : ''}`)) }
  return { text: out.join('\n') || 'No events', buttons: [[{ text: '📷 Snapshot', callback_data: 'ring:snap' }]] }
}
export const tools = [
  tool('ring_events', 'Ring widget (doorbell camera): recent doorbell rings and motion events with times. Use for "did anyone come by", "any motion at the door".', {}, async () => ({ ok: true, result: strip((await hRingEvents()).text) })),
  tool('ring_snapshot', 'Ring widget: take a fresh doorbell camera snapshot and send the photo to this chat ("show me the front door").', {}, async (a, chat) => { const s = await hRingSnap(true); if (!s.photo) return { ok: false, error: strip(s.text) }; await hooks.send(s, chat); return { ok: true, result: 'Photo sent to chat: ' + strip(s.text) } }),
]
export const labels = { ring_events: 'Read doorbell events', ring_snapshot: 'Take a snapshot' }
