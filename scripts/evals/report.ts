// The run's report, in Markdown, from its results: pass rates by feature and model, cost and time
// per message, the failures worst first, scenarios whose repeats disagree, and the improvements
// the judge saw. Synthetic data only, so it may be pasted into an issue as it is.
import type { ScenarioResult } from './pass.ts'

export interface RunInfo {
  started: string
  budgetUsd: number
  spentUsd: number
  effort: string
  maxTokens: number
  stoppedEarly: string | null
}

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`
const pct = (a: number, b: number) => (b === 0 ? '–' : `${String(Math.round((100 * a) / b))}%`)

const short = (model: string) => model.replace(/^claude-/, '').replace(/-5-5$/, ' 5.5')

/** Scenarios that ran (not skipped for budget). */
const ran = (rs: readonly ScenarioResult[]) => rs.filter((r) => r.error !== 'skipped: budget')

export function passRates(results: readonly ScenarioResult[]) {
  const models = [...new Set(results.map((r) => r.model))]
  const features = [...new Set(results.map((r) => r.feature))]
  const done = ran(results)
  return {
    models,
    rows: features.map((f) => ({
      feature: f,
      cells: models.map((m) => {
        const of = done.filter((r) => r.feature === f && r.model === m)
        return { ok: of.filter((r) => r.ok).length, of: of.length }
      }),
    })),
    totals: models.map((m) => {
      const of = done.filter((r) => r.model === m)
      return { ok: of.filter((r) => r.ok).length, of: of.length }
    }),
  }
}

/** Scenario and model pairs whose repeats didn't all agree. */
export function flaky(results: readonly ScenarioResult[]) {
  const by = new Map<string, ScenarioResult[]>()
  for (const r of ran(results)) {
    const key = `${r.id}|${r.model}`
    by.set(key, [...(by.get(key) ?? []), r])
  }
  return [...by.values()]
    .filter((rs) => rs.length > 1 && rs.some((r) => r.ok) && rs.some((r) => !r.ok))
    .map((rs) => ({
      id: rs[0]?.id ?? '',
      model: rs[0]?.model ?? '',
      ok: rs.filter((r) => r.ok).length,
      of: rs.length,
    }))
}

function failureBlock(r: ScenarioResult): string {
  const v = r.verdict
  const head = `#### ${r.id} (${r.feature}, ${short(r.model)}, run ${String(r.repeat)})${v === null ? '' : ` score ${String(v.score)}/5${v.madeUp ? ', made something up' : ''}`}`
  const lines = [head, '']
  if (r.error !== null) lines.push(`- Error: ${r.error}`)
  for (const p of r.toolProblems) lines.push(`- Tools: ${p}`)
  for (const p of v?.problems ?? []) lines.push(`- ${p}`)
  if (v !== null && v.fix !== '') lines.push(`- Should have: ${v.fix}`)
  lines.push('', '<details><summary>Conversation</summary>', '')
  for (const t of r.turns) {
    lines.push(
      `> **Owner:** ${t.text}`,
      `> _tools: ${t.tools.join(', ') || 'none'}; ${t.stop ?? 'no answer logged'}; ${usd(t.usd)}; ${(t.ms / 1000).toFixed(1)}s_`,
    )
    for (const l of t.reply.split('\n')) lines.push(`> ${l}`)
    lines.push('')
  }
  lines.push('</details>', '')
  return lines.join('\n')
}

export function renderReport(info: RunInfo, results: readonly ScenarioResult[]): string {
  const rates = passRates(results)
  const done = ran(results)
  const turns = done.flatMap((r) => r.turns)
  const judgeUsd = done.reduce((s, r) => s + r.judgeUsd, 0)
  const failures = done
    .filter((r) => !r.ok)
    .sort((a, b) => (a.verdict?.score ?? 0) - (b.verdict?.score ?? 0))
  const improvements = done.filter((r) => (r.verdict?.improvement ?? '') !== '')
  const disagree = flaky(results)
  const skipped = results.filter((r) => r.error === 'skipped: budget').length
  const out: string[] = [
    `# Silas eval, ${info.started.slice(0, 10)}`,
    '',
    `Budget ${usd(info.budgetUsd)}, spent ${usd(info.spentUsd)} (Silas ${usd(info.spentUsd - judgeUsd)}, judge ${usd(judgeUsd)}), read from the eval homes' ledgers. Effort ${info.effort}, answers up to ${String(info.maxTokens)} tokens. ${String(done.length)} scenario runs, ${String(turns.length)} messages${skipped > 0 ? `, ${String(skipped)} skipped for budget` : ''}.${info.stoppedEarly === null ? '' : ` Stopped early: ${info.stoppedEarly}.`}`,
    '',
    '## Pass rate by feature',
    '',
    `| Feature | ${rates.models.map(short).join(' | ')} |`,
    `| --- | ${rates.models.map(() => '---').join(' | ')} |`,
    ...rates.rows.map(
      (row) =>
        `| ${row.feature} | ${row.cells.map((c) => `${String(c.ok)}/${String(c.of)}`).join(' | ')} |`,
    ),
    `| **All** | ${rates.totals.map((c) => `**${pct(c.ok, c.of)}** (${String(c.ok)}/${String(c.of)})`).join(' | ')} |`,
    '',
    '## Cost and time per message',
    '',
    '| Model | Messages | Silas cost | Per message | Median time | Slowest |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rates.models.map((m) => {
      const ts = done.filter((r) => r.model === m).flatMap((r) => r.turns)
      const cost = ts.reduce((s, t) => s + t.usd, 0)
      const times = ts.map((t) => t.ms).sort((a, b) => a - b)
      const median = times[Math.floor(times.length / 2)] ?? 0
      return `| ${short(m)} | ${String(ts.length)} | ${usd(cost)} | ${usd(ts.length === 0 ? 0 : cost / ts.length)} | ${(median / 1000).toFixed(1)}s | ${((times.at(-1) ?? 0) / 1000).toFixed(1)}s |`
    }),
    '',
  ]
  if (disagree.length > 0) {
    out.push(
      '## Repeats that disagree (flaky)',
      '',
      ...disagree.map(
        (d) => `- ${d.id} on ${short(d.model)}: passed ${String(d.ok)} of ${String(d.of)}`,
      ),
      '',
    )
  }
  out.push('## Improvements the judge saw', '')
  if (improvements.length === 0) out.push('None.', '')
  for (const r of improvements) {
    out.push(`- **${r.id}** (${short(r.model)}): ${r.verdict?.improvement ?? ''}`)
  }
  out.push('', `## Failures, worst first (${String(failures.length)})`, '')
  if (failures.length === 0) out.push('None.', '')
  for (const r of failures) out.push(failureBlock(r))
  return out.join('\n')
}
