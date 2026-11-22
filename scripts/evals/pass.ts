// One eval pass: a core on a new eval home, Silas set to one model, every scenario sent through
// core's real Telegram door (the terminal chat's fake client: nothing reaches Telegram), the
// replies, tools and costs read back, and each scenario graded. Spend is read from the home's own
// ledger, whose caps are what the run may still spend (home.ts); the pass also stops itself
// before a scenario that the money left can't carry.
import { readFileSync, statSync } from 'node:fs'
import type { AiEffort, AiModel, PortalStatus } from '../../packages/sdk/src/index.ts'
import type { Config } from '../../apps/core/src/config.ts'
import type { Db } from '../../apps/core/src/db/client.ts'
import { flushLogger } from '../../apps/core/src/log.ts'
import { resolvePaths } from '../../apps/core/src/paths.ts'
import { toolName } from '../../apps/core/src/plugins/tools.ts'
import { TerminalChat } from '../../apps/core/src/telegram/terminal.ts'
import { factsText } from './facts.ts'
import { judge, judgePrompt, type JudgedTurn, type Verdict } from './judge.ts'
import type { Scenario } from './scenarios.ts'

/** The ledger's source for the judge's calls, kept apart from Silas's. */
export const JUDGE_SOURCE = 'core:evals'

/** Don't start a scenario with less than this left: a few turns and a grade on Opus. */
export const SCENARIO_RESERVE_USD = 0.6

/** How much of a portal's state the judge sees. */
const STATE_CHARS = 1500

/** What the judge reads as each scenario's "before": today's state in the data portals. */
const BEFORE: readonly string[] = [
  'weight.dashboard',
  'meal.today',
  'quit-that.dashboard',
  'gratitude.today',
  'todo.board',
  'todo.shopping',
]

export interface TurnRecord extends JudgedTurn {
  model: string | null
  rounds: number | null
  /** Silas's cost for the turn: the assistant's calls and the router's. */
  usd: number
  ms: number
}

export interface ScenarioResult {
  pass: string
  model: AiModel
  repeat: number
  id: string
  feature: string
  turns: TurnRecord[]
  /** What failed the deterministic tool check; empty when it passed. */
  toolProblems: string[]
  /** The portals' state before the turns and after, as the judge read them. */
  before: string
  after: string
  verdict: Verdict | null
  /** Why the scenario has no verdict or didn't run. */
  error: string | null
  judgeUsd: number
  ok: boolean
}

export interface PassOptions {
  config: Config
  today: string
  label: string
  model: AiModel
  repeat: number
  effort: AiEffort
  maxTokens: number
  scenarios: readonly Scenario[]
  /** What the whole run may still spend; the home's caps are this too. */
  capUsd: number
  /** False with the fake AI client, whose replies have nothing to grade. */
  grade: boolean
  /** Hears each finished scenario, to save and print as the pass goes. */
  onResult: (r: ScenarioResult) => void
}

interface Answered {
  model?: string
  rounds?: number
  tools?: string[]
  stop?: string
}

/** The "assistant answered" lines core logged since `from` bytes into its log file. */
function answeredSince(file: string, from: number): Answered[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8').slice(from)
  } catch {
    return []
  }
  return text
    .split('\n')
    .filter((l) => l.includes('"assistant answered"'))
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Answered]
      } catch {
        return []
      }
    })
}

const sizeOf = (file: string) => {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

interface LedgerRow {
  id: number
  source: string
  usd: number
}

function ledgerSince(db: Db, id: number): LedgerRow[] {
  return db.sqlite
    .prepare('SELECT id, source, usd FROM ai_usage WHERE id > ? ORDER BY id')
    .all(id) as unknown as LedgerRow[]
}

const lastLedgerId = (db: Db): number =>
  (db.sqlite.prepare('SELECT coalesce(max(id), 0) AS id FROM ai_usage').get() as { id: number }).id

/** What the home has spent in all, from its ledger. */
export const ledgerTotal = (db: Db): number =>
  (db.sqlite.prepare('SELECT coalesce(sum(usd), 0) AS usd FROM ai_usage').get() as { usd: number })
    .usd

/**
 * The reply as the owner last saw it: core's lines from one turn, where an edit ("✎ (edited)")
 * replaces the message before it, as Telegram shows it.
 */
export function finalReply(lines: readonly string[]): string {
  const out: string[] = []
  for (const line of lines) {
    const body = line.replace(/^◂ /, '')
    if (body.startsWith('✎ (edited) ')) {
      out.pop()
      out.push(body.slice('✎ (edited) '.length))
    } else out.push(body)
  }
  return out.join('\n')
}

/** The data of the last plan Cancel button in a scenario's replies, such as `wc:3:cancel`. */
export function lastCancel(replies: readonly string[]): string | null {
  const found = [...replies.join('\n').matchAll(/\((wc:\d+:cancel)\)/g)]
  return found.at(-1)?.[1] ?? null
}

/**
 * The deterministic part of the grade: a wanted tool ran, and no forbidden one did. `ran` holds
 * the tool names Claude saw (`weight_log`); a scenario names actions (`weight.log`).
 */
export function toolCheck(s: Scenario, ran: readonly string[]): string[] {
  const problems: string[] = []
  const did = (action: string) => ran.includes(toolName(action))
  const want = s.tools?.want ?? []
  if (want.length > 0 && !want.some(did)) {
    problems.push(`none of ${want.join(' / ')} ran (ran: ${ran.join(', ') || 'none'})`)
  }
  for (const t of s.tools?.never ?? []) if (did(t)) problems.push(`${t} ran`)
  return problems
}

const shown = (out: unknown) => {
  const text = JSON.stringify(out)
  return text.length > STATE_CHARS ? `${text.slice(0, STATE_CHARS)}…` : text
}

export async function runPass(opts: PassOptions): Promise<{ spent: number }> {
  const sink: { lines: string[] } = { lines: [] }
  const chat = await TerminalChat.start(opts.config, {
    print: (line) => {
      sink.lines.push(line)
    },
  })
  const core = chat.core
  const logFile = resolvePaths(opts.config.home).logFile
  try {
    // The fixture's weigh-ins are lbs; the dev profile's default would show them as kg.
    await core.profile.update({ units: { weight: 'lb', length: 'in', temperature: 'f' } })
    await core.assistant.store.update({
      model: {
        chat: opts.model,
        escalation: opts.model,
        effort: opts.effort,
        maxTokens: opts.maxTokens,
      },
      limits: { asksPerDay: 500 },
    })
    const names = new Map(
      core.plugins.registry.plugins.map((p) => [p.manifest.id, p.manifest.name]),
    )
    // Read as each scenario begins: a portal's state can change while core runs.
    const factsNow = async () => {
      const statuses: ReadonlyMap<string, PortalStatus> = await core.assistant.portals.all()
      return factsText(opts.today, core.profile.timeZone(), statuses, names)
    }
    const read = async (action: string, input: unknown = {}) => {
      const out = await core.plugins.call(action, input, {
        caller: { kind: 'telegram', id: 'terminal' },
      })
      return `${action}: ${out.ok ? shown(out.output) : `failed (${out.error})`}`
    }
    const judgeAi = core.ai.forPlugin(
      'evals',
      AbortSignal.timeout(6 * 60 * 60_000),
      undefined,
      'judge',
    )
    const grading: Promise<void>[] = []
    for (const s of opts.scenarios) {
      const base = {
        pass: opts.label,
        model: opts.model,
        repeat: opts.repeat,
        id: s.id,
        feature: s.feature,
      }
      const spent = ledgerTotal(core.db)
      if (opts.capUsd - spent < SCENARIO_RESERVE_USD) {
        opts.onResult({
          ...base,
          turns: [],
          toolProblems: [],
          before: '',
          after: '',
          verdict: null,
          error: 'skipped: budget',
          judgeUsd: 0,
          ok: false,
        })
        continue
      }
      const settings = core.assistant.store.get()
      sink.lines = []
      await chat.input('/reset')
      const facts = await factsNow()
      const before = (await Promise.all(BEFORE.map((a) => read(a)))).join('\n')
      const turns: TurnRecord[] = []
      let error: string | null = null
      for (const text of s.turns) {
        sink.lines = []
        const logFrom = sizeOf(logFile)
        const idFrom = lastLedgerId(core.db)
        const t0 = performance.now()
        try {
          await chat.input(text)
        } catch (err) {
          error = `turn failed: ${err instanceof Error ? err.name : String(err)}`
        }
        const ms = Math.round(performance.now() - t0)
        await flushLogger(core.log)
        const answered = answeredSince(logFile, logFrom).at(-1)
        const usd = ledgerSince(core.db, idFrom)
          .filter((r) => r.source !== JUDGE_SOURCE)
          .reduce((sum, r) => sum + r.usd, 0)
        turns.push({
          text,
          reply: finalReply(sink.lines),
          tools: answered?.tools ?? [],
          stop: answered?.stop ?? null,
          model: answered?.model ?? null,
          rounds: answered?.rounds ?? null,
          usd,
          ms,
        })
        if (error !== null) break
      }
      const after = (await Promise.all((s.after ?? []).map((a) => read(a.action, a.input)))).join(
        '\n',
      )
      // A plan left waiting for Save (ADR-0050) outlives /reset and would make every later
      // message a plan turn: cancel it with its own button, as the owner would.
      const cancel = lastCancel(turns.map((t) => t.reply))
      if (cancel !== null) await chat.input(`:p ${cancel}`)
      // A rule the scenario taught goes again, so the next scenario starts from the same Silas.
      await core.assistant.store.replace(settings)
      const toolProblems = toolCheck(
        s,
        turns.flatMap((t) => t.tools),
      )
      const finish = (verdict: Verdict | null, judgeUsd: number, why: string | null) => {
        const failed = error ?? why
        opts.onResult({
          ...base,
          turns,
          toolProblems,
          before,
          after,
          verdict,
          error: failed,
          judgeUsd,
          ok:
            failed === null &&
            toolProblems.length === 0 &&
            (verdict === null ? !opts.grade : verdict.verdict === 'pass'),
        })
      }
      if (!opts.grade) {
        finish(null, 0, null)
        continue
      }
      // Graded beside the next scenario's turns: the AI service runs two calls at a time.
      grading.push(
        judge(judgeAi, judgePrompt(s, facts, before, turns, after)).then(
          (j) => {
            finish(j.verdict, j.usd, null)
          },
          (err: unknown) => {
            finish(null, 0, `judge failed: ${err instanceof Error ? err.message : String(err)}`)
          },
        ),
      )
    }
    await Promise.all(grading)
    return { spent: ledgerTotal(core.db) }
  } finally {
    await chat.stop()
  }
}
