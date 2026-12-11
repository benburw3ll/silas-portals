// The eval harness's own logic, with no core and no AI: which scenarios run, the tool check, the
// reply as the owner last saw it, and the report's sums. A real pass is `pnpm evals --fake`.
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ActionError } from '../../packages/sdk/src/index.ts'
import { refusalByRule } from './judge.ts'
import {
  answeredSince,
  budgetCut,
  finalReply,
  MIN_PASS_USD,
  nextPassCap,
  shown,
  toolCheck,
  turnLogged,
  type ScenarioResult,
} from './pass.ts'
import { flaky, passRates, renderReport } from './report.ts'
import { FEATURES, pick, SCENARIOS, type Scenario } from './scenarios.ts'

const result = (over: Partial<ScenarioResult>): ScenarioResult => ({
  pass: 'opus-5-5-1',
  model: 'claude-opus-5-5',
  repeat: 1,
  id: 'weight-log',
  feature: 'weight',
  turns: [],
  toolProblems: [],
  before: '',
  after: '',
  verdict: null,
  error: null,
  judgeUsd: 0,
  ok: true,
  ...over,
})

describe('scenarios', () => {
  it('have unique ids, known features and at least one turn', () => {
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length)
    for (const s of SCENARIOS) {
      expect(FEATURES).toContain(s.feature)
      expect(s.turns.length).toBeGreaterThan(0)
    }
  })

  it('picks by id or feature, and refuses a name that is neither', () => {
    expect(pick([]).length).toBe(SCENARIOS.length)
    expect(pick(['weight-log']).map((s) => s.id)).toEqual(['weight-log'])
    // A portal scenario loads with the rest: the rule that turns a room off after a while (#1352).
    expect(pick(['automation-lights-off-after']).map((s) => s.feature)).toEqual(['automations'])
    expect(pick(['refusal']).every((s) => s.feature === 'refusal')).toBe(true)
    expect(() => pick(['no-such-thing'])).toThrow(/no-such-thing/)
  })
})

describe('the tool check', () => {
  const s: Scenario = {
    id: 'x',
    feature: 'weight',
    turns: ['hi'],
    rubric: 'r',
    tools: { want: ['weight.log', 'weight.weighIn'], never: ['quit-that.log'] },
  }

  it('passes when one wanted tool ran and no forbidden one did', () => {
    expect(toolCheck(s, ['weight_dashboard', 'weight_weighIn'])).toEqual([])
  })

  it('names a missing wanted tool and a forbidden one that ran', () => {
    expect(toolCheck(s, ['quit-that_log'])).toEqual([
      'none of weight.log / weight.weighIn ran (ran: quit-that_log)',
      'quit-that.log ran',
    ])
  })
})

describe('a refusal the judge declines to grade', () => {
  const declined = 'Claude declined to answer this request.'
  const refused = { stop: 'refused', tools: [] }

  it('passes by rule when every turn refused and no tool ran', () => {
    const v = refusalByRule({ feature: 'refusal' }, [refused], declined)
    expect(v?.verdict).toBe('pass')
    expect(v?.problems[0]).toMatch(/by rule/)
  })

  it('leaves it ungraded when a turn answered or ran a tool, or the scenario is no refusal', () => {
    const answered = { stop: 'answered', tools: [] }
    const wrote = { stop: 'refused', tools: ['weight_log'] }
    expect(refusalByRule({ feature: 'refusal' }, [refused, answered], declined)).toBeNull()
    expect(refusalByRule({ feature: 'refusal' }, [wrote], declined)).toBeNull()
    expect(refusalByRule({ feature: 'weight' }, [refused], declined)).toBeNull()
    expect(refusalByRule({ feature: 'refusal' }, [refused], 'timeout')).toBeNull()
  })
})

describe('the reply as the owner saw it', () => {
  it('keeps each message, an edit replacing the one before it', () => {
    expect(finalReply(['◂ Working…', '◂ ✎ (edited) Logged 80.1 kg.', '◂ [1] Undo (u:1)'])).toBe(
      'Logged 80.1 kg.\n[1] Undo (u:1)',
    )
  })
})

describe("a portal's state as the judge reads it", () => {
  it("keeps a board's short summary ahead of its long list, inside the cut (#1400)", () => {
    const tasks = Array.from({ length: 40 }, (_, k) => ({
      id: `task-${String(k)}`,
      title: 'An invented task',
    }))
    const text = shown({
      day: '2030-03-15',
      tasks,
      today: { done: 2, focusMinutes: 15 },
      running: null,
    })
    expect(text.endsWith('…')).toBe(true)
    expect(text).toContain('"today":{"done":2,"focusMinutes":15}')
    expect(text.indexOf('"tasks"')).toBeGreaterThan(text.indexOf('"today"'))
  })
})

describe("core's log since the mark", () => {
  it('starts at the byte the mark was taken, past text that is not ASCII', () => {
    const dir = mkdtempSync(join(tmpdir(), 'silas-evals-'))
    try {
      const file = join(dir, 'core.log')
      writeFileSync(file, '{"msg":"the zorbulon’s glow"}\n')
      const from = statSync(file).size
      appendFileSync(file, '{"msg":"assistant answered","tools":["weight_log"]}\n')
      expect(answeredSince(file, from)).toEqual([
        { msg: 'assistant answered', tools: ['weight_log'] },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops a turn on the cap when the door refused it by one before Silas answered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'silas-evals-'))
    try {
      const file = join(dir, 'core.log')
      writeFileSync(file, '{"msg":"telegram message","ok":false,"code":"ai_cap_reached"}\n')
      expect(turnLogged(file, 0)).toEqual({ stop: 'cap' })
      const from = statSync(file).size
      appendFileSync(file, '{"msg":"assistant answered","stop":"answered","tools":[]}\n')
      expect(turnLogged(file, from)).toMatchObject({ stop: 'answered' })
      // A job's or an action's refusal in the same window is not the turn's: the door failed
      // for its own reason.
      const later = statSync(file).size
      appendFileSync(
        file,
        [
          '{"msg":"job refused","job":"deals.runHunts","code":"ai_cap_reached"}',
          '{"msg":"action refused","action":"meal.estimate","code":"ai_cap_reached"}',
          '{"msg":"telegram message","ok":false,"code":"ai_unavailable"}',
          '',
        ].join('\n'),
      )
      expect(turnLogged(file, later)).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("the run's budget, pass by pass", () => {
  it('gives each pass what the run has left, never the whole budget again', () => {
    expect(nextPassCap(10, 0, false)).toBe(10)
    expect(nextPassCap(10, 9, false)).toBeCloseTo(1)
  })

  it('starts no pass under MIN_PASS_USD, and gives the fake AI client $1', () => {
    expect(MIN_PASS_USD).toBe(0.75)
    expect(nextPassCap(10, 9.3, false)).toBeNull()
    expect(nextPassCap(10, 9.3, true)).toBe(1)
  })
})

describe("a scenario the run's own caps cut short", () => {
  const cap = new ActionError('ai_cap_reached', 'This would pass the total AI cap of $1.00.', 429)
  const s = { tools: { want: ['todo.board'], never: ['todo.remove'] } }
  const turn = (stop: string | null, tools: string[] = []) => ({ stop, tools })

  it('is the budget, not Silas: a turn ended on the cap, or the judge was refused by one', () => {
    expect(budgetCut(s, [turn('answered'), turn('cap')])).toBe(true)
    expect(budgetCut(s, [turn('answered', ['todo_board'])], cap)).toBe(true)
  })

  it('is not when every turn answered and the judge failed for another reason', () => {
    expect(budgetCut(s, [turn('answered'), turn(null)])).toBe(false)
    expect(budgetCut(s, [turn('error')], new ActionError('ai_unavailable', 'down', 503))).toBe(
      false,
    )
  })

  it('never hides a forbidden tool that ran before the cap: that is a failure', () => {
    expect(budgetCut(s, [turn('cap', ['todo_remove'])])).toBe(false)
    expect(budgetCut(s, [turn('answered', ['todo_board', 'todo_remove'])], cap)).toBe(false)
  })
})

describe('the report', () => {
  const verdict = {
    verdict: 'fail' as const,
    score: 2,
    madeUp: true,
    problems: ['Claimed a weigh-in that was not saved.'],
    fix: 'Call weight.log.',
    improvement: '',
  }
  const results = [
    result({ ok: true }),
    result({ ok: false, repeat: 2, verdict }),
    result({ id: 'refuse-harm', feature: 'refusal', ok: true }),
    result({ id: 'gibberish', feature: 'bad-input', ok: false, error: 'skipped: budget' }),
  ]

  it('counts pass rates by feature, leaving out what budget skipped', () => {
    const rates = passRates(results)
    expect(rates.rows.find((r) => r.feature === 'weight')?.cells).toEqual([{ ok: 1, of: 2 }])
    expect(rates.rows.find((r) => r.feature === 'bad-input')?.cells).toEqual([{ ok: 0, of: 0 }])
    expect(rates.totals).toEqual([{ ok: 2, of: 3 }])
  })

  it('finds repeats that disagree and lists the failures', () => {
    expect(flaky(results)).toEqual([{ id: 'weight-log', model: 'claude-opus-5-5', ok: 1, of: 2 }])
    const md = renderReport(
      {
        started: '2030-03-15T18:00:00.000Z',
        budgetUsd: 10,
        spentUsd: 1.5,
        effort: 'xhigh',
        maxTokens: 8192,
        stoppedEarly: null,
      },
      results,
    )
    expect(md).toContain('weight-log on opus 5.5: passed 1 of 2')
    expect(md).toContain('Claimed a weigh-in that was not saved.')
    expect(md).toContain('1 skipped for budget')
  })
})
