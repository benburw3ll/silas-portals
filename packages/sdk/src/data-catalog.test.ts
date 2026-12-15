import { describe, expect, it } from 'vitest'
import { masterProblems, mostSensitiveClass, type DataEntry } from './index.ts'

const own = {
  actions: [
    { name: 'zorbulon.moods', mutates: false },
    { name: 'zorbulon.log', mutates: true },
  ],
  commands: [],
}

const entry = (more: Partial<DataEntry> = {}): DataEntry => ({
  name: 'zorbulon_moods',
  kind: 'table',
  about: 'Synthetic moods, one per day',
  granularity: 'day',
  class: 'health',
  readBy: ['zorbulon.moods', 'zorbulon.log'],
  ...more,
})

const problems = (data: unknown[]) =>
  masterProblems('zorbulon', { knows: { data: data as DataEntry[] } }, own)

describe('the data catalog (#106)', () => {
  it('passes good entries of each kind, with no cap on how many', () => {
    const tables = Array.from({ length: 30 }, (_, i) =>
      entry({ name: `zorbulon_t${String(i)}`, readBy: [] }),
    )
    const metric = entry({ name: 'zorbulon.mood', kind: 'metric', unit: 'percent' })
    expect(problems([entry(), metric, ...tables])).toEqual([])
  })

  it('refuses a bad name, kind, unit, granularity or class, secret, a repeat and a stranger action', () => {
    const at = (name: string, problem: string) => `master "knows.data" entry "${name}" ${problem}`
    expect(
      problems([
        entry({ name: 'moods' }),
        entry({ name: 'zorbulon_a', kind: 'view' as never }),
        entry({ name: 'zorbulon.mood', kind: 'metric' }),
        entry({ name: 'zorbulon_b', unit: 'lb' as never, granularity: 'hourly' as never }),
        entry({ name: 'zorbulon_c', class: 'secret' }),
        entry({ name: 'zorbulon_d', class: 'private' as never, about: 'Two\nlines' }),
        entry(),
        entry({ readBy: ['blip.read'] }),
      ]),
    ).toEqual([
      at('moods', 'must name one of its tables, which start with "zorbulon_"'),
      at('zorbulon_a', 'has the kind "view"; use table, metric, event'),
      at(
        'zorbulon.mood',
        'needs a unit, as a metric: one of kg, cm, celsius, ms, percent, count, score, minor, millionths',
      ),
      at(
        'zorbulon_b',
        'has the unit "lb"; use kg, cm, celsius, ms, percent, count, score, minor, millionths',
      ),
      at('zorbulon_b', 'has the granularity "hourly"; use day, moment, latest'),
      at('zorbulon_c', 'is secret; a plugin keeps keys only in ctx.secrets, never in its own data'),
      at('zorbulon_d', 'needs "about" of one line, 120 characters at most'),
      at('zorbulon_d', 'has the class "private"; use general, activity, health, finance, media'),
      at('zorbulon_moods', 'is listed twice; give each name one entry'),
      at('zorbulon_moods', 'is read by "blip.read", not one of its actions'),
    ])
  })

  it('takes a notice on a metric or a moment, and names what does not fit (ADR-0095)', () => {
    const metric = (over: Partial<DataEntry> = {}) =>
      entry({ name: 'zorbulon.glow', kind: 'metric', unit: 'count', ...over })
    const whole = metric({ name: 'zorbulon.glow_due' })
    expect(
      problems([
        whole,
        metric({ notice: { label: 'glow', role: 'both', better: 'higher', of: whole.name } }),
        metric({ name: 'zorbulon.blip', kind: 'event', notice: { label: 'blips', rhythm: true } }),
      ]),
    ).toEqual([])
    const found = problems([
      entry({ notice: { label: 'moods', rhythm: true } }),
      metric({ notice: { label: '2 many', role: 'lever' } }),
      metric({ name: 'zorbulon.a', notice: { label: 'a' } }),
      metric({ name: 'zorbulon.b', notice: { label: 'b', role: 'lever', of: 'zorbulon.gone' } }),
      metric({ name: 'zorbulon.c', kind: 'event', notice: { label: 'c', role: 'outcome' } }),
    ])
    const at = (name: string, problem: string) => `master "knows.data" entry "${name}" ${problem}`
    expect(found).toEqual([
      at('zorbulon_moods', 'is a table: only a metric or an event has a "notice"'),
      at(
        'zorbulon.glow',
        'needs a "notice.label" of one line with no digits, 40 characters at most',
      ),
      at('zorbulon.a', 'has a "notice" that says nothing: give it a role, better or rhythm'),
      at(
        'zorbulon.b',
        'is a share ("notice.of") of "zorbulon.gone", not another of its daily metrics',
      ),
      at(
        'zorbulon.c',
        'has a "notice" with a role, better, of or flag, which only a daily metric can have',
      ),
    ])
  })

  it('finds the most sensitive class of a list, in the classes order', () => {
    expect(mostSensitiveClass([])).toBeNull()
    const of = (...cs: DataEntry['class'][]) =>
      mostSensitiveClass(cs.map((c) => entry({ class: c })))
    expect(of('general', 'health', 'activity')).toBe('health')
    expect(of('finance', 'media', 'general')).toBe('media')
  })
})
