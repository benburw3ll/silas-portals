// `node scripts/evals/run.ts` (or `pnpm evals`): Silas's real-model eval (docs/testing/evals.md).
// Each pass makes a new dev home with the brain fixture's synthetic fortnight, sets Silas to one
// model, sends every scenario through core's real Telegram door and has Opus grade the replies.
// It writes results.json and report.md to the run folder as it goes.
//
// The budget is a hard stop in two places: each pass's home has AI caps equal to what the run may
// still spend, so core itself refuses a call past it, and a pass stops before a scenario the money
// left can't carry. Spend is read from the homes' own ledgers.
//
//   --budget <usd>      the most the run may spend (default 10, at most 200)
//   --models <list>     haiku, sonnet, opus, comma separated (default opus)
//   --effort <e>        low, medium, high, xhigh, max (default xhigh)
//   --max-tokens <n>    Silas's answer limit (default 8192)
//   --repeat <n>        passes per model, to see what is flaky (default 1)
//   --only <list>       scenario ids or features, comma separated (default all)
//   --rerun <file>      only the scenarios that failed in that results.json
//   --key-home <dir>    a dev home holding anthropic.dev-api-key (default <repo>/.dev-home)
//   --out <dir>         the run folder (default <repo>/.evals/<time>)
//   --fake              the fake AI client: no key, no grading, no spend (checks the harness)
//   --report <file>     score a finished run's results.json again and rewrite its report.md
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { AI_EFFORTS, type AiEffort, type AiModel } from '../../packages/sdk/src/index.ts'
import { assertDevHome } from '../../apps/core/src/ops/dev-door.ts'
import { dropDevKey, makeEvalHome, readDevKey } from './home.ts'
import { nextPassCap, runPass, toolCheck, type ScenarioResult } from './pass.ts'
import { renderReport, type RunInfo } from './report.ts'
import { pick, SCENARIOS } from './scenarios.ts'

const repo = fileURLToPath(new URL('../..', import.meta.url))

export const MODELS: Readonly<Record<string, AiModel>> = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
}

/** A typo guard: one month of the plan's API credit. */
export const MAX_BUDGET_USD = 200

const { values } = parseArgs({
  options: {
    budget: { type: 'string', default: '10' },
    models: { type: 'string', default: 'opus' },
    effort: { type: 'string', default: 'xhigh' },
    'max-tokens': { type: 'string', default: '8192' },
    repeat: { type: 'string', default: '1' },
    only: { type: 'string', default: '' },
    rerun: { type: 'string' },
    'key-home': { type: 'string', default: join(repo, '.dev-home') },
    out: { type: 'string' },
    fake: { type: 'boolean', default: false },
    report: { type: 'string' },
  },
})

const fail = (msg: string): never => {
  console.error(`evals: ${msg}`)
  process.exit(1)
}

// --report <results.json>: scores a finished run again with this checkout's tool checks and
// writes its report.md anew. No core, no AI, no spend.
if (values.report !== undefined) {
  const file = resolve(values.report)
  const saved = JSON.parse(readFileSync(file, 'utf8')) as RunInfo & { results: ScenarioResult[] }
  const byId = new Map(SCENARIOS.map((s) => [s.id, s]))
  const results = saved.results.map((r) => {
    const s = byId.get(r.id)
    if (s === undefined || r.error === 'skipped: budget') return r
    const toolProblems = toolCheck(
      s,
      r.turns.flatMap((t) => t.tools),
    )
    const graded = r.verdict === null ? r.error === null : r.verdict.verdict === 'pass'
    return { ...r, toolProblems, ok: r.error === null && toolProblems.length === 0 && graded }
  })
  writeFileSync(file, `${JSON.stringify({ ...saved, results }, null, 2)}\n`)
  writeFileSync(join(dirname(file), 'report.md'), renderReport(saved, results))
  console.log(
    `Scored again: ${String(results.filter((r) => r.ok).length)}/${String(results.length)} passed.`,
  )
  process.exit(0)
}

const budget = Number(values.budget)
if (!(budget > 0 && budget <= MAX_BUDGET_USD)) {
  fail(`--budget must be above 0 and at most ${String(MAX_BUDGET_USD)}.`)
}
const models = values.models.split(',').map((m) => {
  const model = MODELS[m.trim()]
  return model ?? fail(`unknown model "${m}": use ${Object.keys(MODELS).join(', ')}.`)
})
const effort = values.effort as AiEffort
if (!AI_EFFORTS.includes(effort)) fail(`--effort must be one of ${AI_EFFORTS.join(', ')}.`)
const maxTokens = Number(values['max-tokens'])
if (!(Number.isInteger(maxTokens) && maxTokens >= 1024 && maxTokens <= 16_000)) {
  fail('--max-tokens must be a whole number from 1024 to 16000.')
}
const repeat = Number(values.repeat)
if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 10)) fail('--repeat must be 1 to 10.')

let only = values.only === '' ? [] : values.only.split(',').map((s) => s.trim())
if (values.rerun !== undefined) {
  const earlier = JSON.parse(readFileSync(values.rerun, 'utf8')) as { results: ScenarioResult[] }
  only = [...new Set(earlier.results.filter((r) => !r.ok).map((r) => r.id))]
  if (only.length === 0) fail(`${values.rerun} has no failures to run again.`)
}
const scenarios = pick(only)

const started = new Date().toISOString()
const out = resolve(values.out ?? join(repo, '.evals', started.replace(/[:.]/g, '-')))
// Before the folder is made: not even an empty one lands in the real data home.
try {
  assertDevHome(out, process.env.LOCALAPPDATA ?? null)
} catch {
  fail(`--out ${out} is the real data home or inside it: give a folder outside it.`)
}
mkdirSync(out, { recursive: true })
const devKey = values.fake ? null : await readDevKey(resolve(values['key-home']))

const results: ScenarioResult[] = []
let spent = 0
let stoppedEarly: string | null = null
let halfway = false

const save = () => {
  const info = { started, budgetUsd: budget, spentUsd: spent, effort, maxTokens, stoppedEarly }
  writeFileSync(join(out, 'results.json'), `${JSON.stringify({ ...info, results }, null, 2)}\n`)
  writeFileSync(join(out, 'report.md'), renderReport(info, results))
}

console.log(
  `Silas eval: ${String(scenarios.length)} scenarios × ${models.join(', ')} × ${String(repeat)}, budget $${budget.toFixed(2)}${values.fake ? ' (fake AI)' : ''}\n  → ${out}`,
)

passes: for (let r = 1; r <= repeat; r++) {
  for (const model of models) {
    const cap = nextPassCap(budget, spent, values.fake)
    if (cap === null) {
      stoppedEarly = `budget: $${(budget - spent).toFixed(2)} left before ${model} run ${String(r)}`
      break passes
    }
    const label = `${model.replace(/^claude-/, '')}-${String(r)}`
    const home = await makeEvalHome(join(out, `home-${label}`), { capUsd: cap, devKey })
    let passSpend = 0
    const pass = await runPass({
      config: home.config,
      today: home.today,
      label,
      model,
      repeat: r,
      effort,
      maxTokens,
      scenarios,
      capUsd: cap,
      grade: !values.fake,
      onResult: (res) => {
        results.push(res)
        passSpend += res.turns.reduce((s, t) => s + t.usd, 0) + res.judgeUsd
        const now = spent + passSpend
        const mark = res.error === 'skipped: budget' ? 'skip' : res.ok ? 'pass' : 'FAIL'
        const score = res.verdict === null ? '' : ` ${String(res.verdict.score)}/5`
        const ms = res.turns.reduce((s, t) => s + t.ms, 0)
        console.log(
          `[${label}] ${mark.padEnd(4)} ${res.id.padEnd(24)}${score.padEnd(5)} $${now.toFixed(2)} ${(ms / 1000).toFixed(0)}s`,
        )
        if (!halfway && now >= budget / 2) {
          halfway = true
          console.log(
            `HALFWAY: $${now.toFixed(2)} of $${budget.toFixed(2)}. Re-check the Console balance.`,
          )
        }
        save()
      },
      // The home stays for reading; the dev key copied into it doesn't, whatever ended the pass.
    }).finally(() => dropDevKey(home.config.home))
    // The ledger's total is the truth: it also holds any background job's call.
    spent += pass.spent
    save()
  }
}

save()
const okCount = results.filter((r) => r.ok).length
console.log(
  `Done: ${String(okCount)}/${String(results.length)} passed, $${spent.toFixed(2)} of $${budget.toFixed(2)} spent.\n  ${join(out, 'report.md')}`,
)
