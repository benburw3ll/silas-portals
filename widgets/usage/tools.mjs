// Usage widget, hub side: AI spend from the gateway's cost log, for /usage and the ai_usage tool.
import * as gw from '../../hub/ai/gateway.mjs'
import { esc, strip, tool } from '../../hub/lib.mjs'
export async function hUsage() {
  const out = ['<b>Usage</b>']
  try { const s = gw.spend(), k = s.caps, usd = v => '$' + v.toFixed(v < 1 ? 4 : 2)
    out.push(`Claude API (${esc(s.model)}): today ${usd(s.today)} of $${k.daily_usd} · month ${usd(s.month)} of $${k.monthly_usd} · total ${usd(s.total)} of $${k.total_usd}`)
    if (Object.keys(s.byCaller).length) out.push('Today by widget: ' + Object.entries(s.byCaller).map(([n, v]) => `${n} ${usd(v)}`).join(', '))
  } catch (e) { out.push('AI spend: no data') }
  return { text: out.join('\n') }
}
export const tools = [
  tool('ai_usage', 'Usage widget: AI spend today, this month and in total against the caps.', {}, async () => ({ ok: true, result: strip((await hUsage()).text) })),
]
export const labels = { ai_usage: 'Read AI spend' }
