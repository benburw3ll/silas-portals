// The eval harness's own logic, with no core and no AI: which scenarios run, the tool check, the
// reply as the owner last saw it, and the report's sums. A real pass is `pnpm evals --fake`.
import { describe, expect, it } from 'vitest'
import { finalReply, lastCancel, toolCheck, type ScenarioResult } from './pass.ts'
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
    tools: { want: ['weight.log', 'weight.weighIn'], never: ['gratitude.add'] },
  }

  it('passes when one wanted tool ran and no forbidden one did', () => {
    expect(toolCheck(s, ['weight_dashboard', 'weight_weighIn'])).toEqual([])
  })

  it('names a missing wanted tool and a forbidden one that ran', () => {
    expect(toolCheck(s, ['gratitude_add'])).toEqual([
      'none of weight.log / weight.weighIn ran (ran: gratitude_add)',
      'gratitude.add ran',
    ])
  })
})

describe('a plan left waiting', () => {
  it('is found by its last Cancel button', () => {
    expect(
      lastCancel(['[1] 💾 Save (wc:1:save)   [2] ✖ Cancel (wc:1:cancel)', 'ok', '(wc:4:cancel)']),
    ).toBe('wc:4:cancel')
    expect(lastCancel(['Logged 80.1 kg.'])).toBeNull()
  })
})

describe('the reply as the owner saw it', () => {
  it('keeps each message, an edit replacing the one before it', () => {
    expect(finalReply(['◂ Working…', '◂ ✎ (edited) Logged 80.1 kg.', '◂ [1] Undo (u:1)'])).toBe(
      'Logged 80.1 kg.\n[1] Undo (u:1)',
    )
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
