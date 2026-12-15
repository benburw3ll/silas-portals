// What Silas notices (ADR-0095), the pure rules: what is planted is found, and noise is not. Every
// series is invented, from a seeded generator, so a run is the same each time.
import type { DataNotice } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { find, linkPairs, nearest, type FindInput, type Signal } from '../src/notices/find.ts'
import { wordsOf } from '../src/notices/words.ts'
import type { DayValue } from '../src/stats/basics.ts'
import { holm, pOfT } from '../src/stats/chance.ts'
import { link } from '../src/stats/link.ts'
import { addDays } from '../src/time.ts'

/** The last whole day, a Saturday. */
const TO = '2030-06-01'

/** mulberry32: uniform numbers from a seed. */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** A normal number, mean 0, spread 1. */
const normal = (next: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())

/** `values`, the last on TO. */
const series = (values: readonly number[]): DayValue[] =>
  values.map((value, i) => ({ day: addDays(TO, i + 1 - values.length), value }))
const days = <T>(n: number, of: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => of(i))

const signal = (portal: string, name: string, points: DayValue[], over: Partial<Signal> = {}) => ({
  portal,
  entry: `${portal}.${name}`,
  subject: '',
  role: 'both' as const,
  part: 'day' as const,
  better: 'higher' as const,
  points,
  ...over,
})
const ask = (over: Partial<FindInput> = {}): FindInput => ({
  to: TO,
  signals: [],
  goals: [],
  rhythms: [],
  reminders: [],
  ...over,
})

describe('the chance behind a result', () => {
  it('matches the printed t table, and Holm stops at the first that fails', () => {
    expect(pOfT(2.228, 10)).toBeCloseTo(0.05, 3)
    expect(pOfT(4.587, 10)).toBeCloseTo(0.001, 4)
    expect(holm([0.01, 0.04, 0.001, 0.03], 0.05)).toEqual([true, false, true, false])
  })
})

describe('a link', () => {
  it('is found when planted, and is the only one found', () => {
    const next = random(7)
    const glow = days(120, () => normal(next))
    // The next morning's hum follows the day's glow; everything else is noise.
    const hum = days(120, (i) => 60 + 6 * (i === 0 ? 0 : (glow[i - 1] ?? 0)) + 4 * normal(next))
    const found = find(
      ask({
        signals: [
          signal('zorbulon', 'glow', series(glow.map((v) => 10 + v)), { role: 'lever' }),
          signal('blip', 'hum', series(hum), { role: 'outcome', part: 'morning' }),
          signal('blip', 'buzz', series(days(120, () => normal(next)))),
          signal('wobble', 'spin', series(days(120, () => normal(next)))),
        ],
      }),
    )
    expect(found.map((f) => f.key)).toEqual(['link:zorbulon.glow>blip.hum'])
    const [facts] = found.map((f) => f.facts)
    if (facts?.kind !== 'link') throw new Error('not a link')
    expect(facts).toMatchObject({ lag: 1, n: 119 })
    expect(facts.high.mean).toBeGreaterThan(facts.low.mean + 4)
  })

  it('is never told when it would tempt the owner to more of what they are cutting down', () => {
    const next = random(7)
    const fizz = days(120, () => normal(next))
    const hum = days(120, (i) => 6 * (i === 0 ? 0 : (fizz[i - 1] ?? 0)) + 4 * normal(next))
    const of = (sign: 1 | -1) =>
      find(
        ask({
          signals: [
            signal('zorb', 'fizz', series(fizz), { role: 'lever', better: 'lower' }),
            signal('blip', 'hum', series(hum.map((v) => sign * v)), {
              role: 'outcome',
              part: 'morning',
            }),
          ],
        }),
      ).map((f) => f.kind)
    expect([of(1), of(-1)]).toEqual([[], ['link']])
    // The same day, where either could be the lever: whichever portal comes first.
    const same = days(120, (i) => 6 * (fizz[i] ?? 0) + 4 * normal(next))
    const both = [
      signal('blip', 'hum', series(same), { role: 'both' }),
      signal('zorb', 'fizz', series(fizz), { role: 'both', better: 'lower' }),
    ]
    expect(find(ask({ signals: both }))).toEqual([])
    expect(find(ask({ signals: both.toReversed() }))).toEqual([])
    // Were it good for the owner, it would be told.
    const good = both.map((s) => ({ ...s, better: 'higher' as const }))
    expect(find(ask({ signals: good })).map((f) => f.kind)).toEqual(['link'])
  })

  it('is not two things that only drift together, or that both change at weekends', () => {
    const next = random(11)
    const up = (by: number) => series(days(100, (i) => i * by + normal(next)))
    expect(link(up(0.2), up(0.5))?.p).toBeGreaterThan(0.01)
    const saturdays = () =>
      series(days(98, () => 0)).map((p) => ({
        day: p.day,
        value: ([0, 6].includes(new Date(p.day).getUTCDay()) ? 8 : 0) + normal(next),
      }))
    expect(link(saturdays(), saturdays())?.p).toBeGreaterThan(0.01)
  })

  it('comes out of pure noise in at most one home in twenty, drifting series among them', () => {
    const homes = 200
    const false_ = { link: 0, change: 0, weekday: 0 }
    for (let home = 0; home < homes; home++) {
      const next = random(1000 + home)
      /** Noise that carries over from day to day by `r`: 0 is fresh each day, 1 a random walk. */
      const noise = (r: number): DayValue[] => {
        let v = normal(next)
        return series(
          days(150, () => (v = r * v + Math.sqrt(1 - Math.min(r, 0.9) ** 2) * normal(next))),
        )
      }
      const part = { part: 'morning' as const }
      const found = find(
        ask({
          signals: [
            signal('a', 'one', noise(0)),
            signal('a', 'two', noise(0.5), part),
            signal('b', 'one', noise(0.8)),
            signal('b', 'two', noise(1)),
            signal('c', 'one', noise(1), part),
            signal('c', 'two', noise(0.3)),
            signal('d', 'one', noise(0)),
          ],
        }),
      )
      for (const kind of ['link', 'change', 'weekday'] as const) {
        if (found.some((f) => f.kind === kind)) false_[kind]++
      }
    }
    expect(false_.link).toBeLessThanOrEqual(homes / 20)
    expect(false_.change).toBeLessThanOrEqual(homes / 10)
    expect(false_.weekday).toBeLessThanOrEqual(homes / 10)
  }, 30_000)

  it('asks each pair of two portals once, a lever before what follows it', () => {
    const pts = series([1])
    const pairs = linkPairs([
      signal('a', 'sleep', pts, { part: 'morning' }),
      signal('a', 'strain', pts, { role: 'lever' }),
      signal('b', 'uses', pts),
    ]).map(([l, o]) => `${l.entry}>${o.entry}`)
    expect(pairs).toEqual(['a.strain>b.uses', 'a.sleep>b.uses', 'b.uses>a.sleep'])
  })
})

describe('what changed', () => {
  it('finds a week that fell away, weekends that differ and a goal that slipped', () => {
    const next = random(3)
    const steady = days(90, (i) => (i >= 83 ? 40 : 80) + 5 * normal(next))
    const weekend = series(days(84, () => 0)).map((p) => ({
      day: p.day,
      value: ([0, 6].includes(new Date(p.day).getUTCDay()) ? 50 : 90) + 5 * normal(next),
    }))
    const met = series(days(50, (i) => (i < 36 ? (i % 6 === 5 ? 0 : 1) : i % 7 === 0 ? 1 : 0)))
    const found = find(
      ask({
        signals: [signal('zorbulon', 'glow', series(steady)), signal('blip', 'hum', weekend)],
        goals: [
          {
            portal: 'blip',
            want: 'hums',
            days: met.map((m) => ({ day: m.day, met: m.value === 1 })),
          },
        ],
      }),
    )
    expect(found.map((f) => f.key)).toEqual([
      'weekday:blip.hum:down',
      'goal:blip.hums:down',
      'change:zorbulon.glow:down',
    ])
  })

  it('says nothing of a metric with no better way, or one no longer recorded', () => {
    const fell = days(60, (i) => (i >= 53 ? 10 : 80) + (i % 3))
    const old = series(fell).map((p) => ({ ...p, day: addDays(p.day, -20) }))
    expect(
      find(
        ask({ signals: [signal('a', 'x', series(fell), { better: null }), signal('b', 'y', old)] }),
      ),
    ).toEqual([])
  })
})

describe('a rhythm', () => {
  const every = (gaps: readonly number[], last: string) => {
    const out = [last]
    for (const g of [...gaps].reverse()) out.unshift(addDays(out[0] ?? last, -g))
    return { portal: 'zorbulon', entry: 'zorbulon.polish', subject: '', days: out }
  }
  it('that stopped is found by its own gaps, and an irregular one is not', () => {
    const weekly = every([7, 7, 8, 7, 6, 7], addDays(TO, -19))
    const found = find(ask({ rhythms: [weekly] }))
    expect(found.map((f) => f.facts)).toEqual([
      {
        kind: 'rhythm',
        of: { entry: 'zorbulon.polish', subject: '' },
        last: addDays(TO, -19),
        every: 7,
        times: 7,
      },
    ])
    for (const quiet of [
      // Only a little late; as long as it has been before; no rhythm at all; given up long ago.
      every([7, 7, 8, 7, 6, 7], addDays(TO, -12)),
      every([7, 7, 20, 7, 7, 7], addDays(TO, -19)),
      every([1, 12, 3, 20, 2, 9], addDays(TO, -25)),
      every([7, 7, 7, 7, 7, 7], addDays(TO, -90)),
    ]) {
      expect(find(ask({ rhythms: [quiet] }))).toEqual([])
    }
  })
})

describe('a reminder (#154)', () => {
  const run = (outcome: string, seconds: number | null = null, minute = 600) => ({
    sent: outcome !== 'dodged',
    outcome,
    minute: outcome === 'dodged' ? null : minute,
    seconds,
  })
  const reminder = (runs: ReturnType<typeof run>[]) => ({
    portal: 'zorbulon',
    nudge: 'zorbulon.polish',
    at: { want: 'polishBy', time: '10:00' },
    runs,
  })
  const facts = (runs: ReturnType<typeof run>[]) =>
    find(ask({ reminders: [reminder(runs)] })).map((f) => f.facts)

  it('ignored on nearly every send is found, with its counts', () => {
    expect(facts([...days(19, () => run('ignored')), run('acted', 60), run('dodged')])).toEqual([
      { kind: 'reminder-ignored', nudge: 'zorbulon.polish', sent: 20, acted: 1 },
    ])
  })

  it('always met hours late is found, with the half hour it is usually done at', () => {
    const late = days(18, (i) => run('acted', (250 + (i % 5) * 5) * 60))
    expect(facts([...late, run('ignored')])).toEqual([
      {
        kind: 'reminder-late',
        nudge: 'zorbulon.polish',
        sent: 19,
        acted: 18,
        minutes: 260,
        want: 'polishBy',
        was: '10:00',
        to: '14:30',
      },
    ])
  })

  it('that works, that is new, or whose time was just moved gives nothing', () => {
    expect(facts(days(20, () => run('acted', 900)))).toEqual([])
    expect(facts(days(13, () => run('ignored')))).toEqual([])
    expect(facts(days(20, (i) => run('ignored', null, i < 18 ? 480 : 600)))).toEqual([])
    // Dodged on most days: the time is right, and the reminder is for the others.
    const late = days(15, () => run('acted', 15_000))
    expect(facts([...late, ...days(20, () => run('dodged'))])).toEqual([])
  })
})

describe('the words of a link', () => {
  const ref = (entry: string) => ({ entry, subject: '' })
  const said = (lever: DataNotice, high: number, low: number) =>
    wordsOf(
      {
        kind: 'link',
        lever: ref('zorb.lever'),
        outcome: ref('blip.hum'),
        lag: 1,
        n: 90,
        rho: 0.5,
        high: { n: 40, mean: high },
        low: { n: 50, mean: low },
      },
      {
        series: ({ entry }) =>
          entry === 'blip.hum'
            ? { label: 'hum', unit: 'percent', notice: { label: 'hum', better: 'higher' } }
            : { label: lever.label, unit: 'count', notice: lever },
        goal: () => null,
        nudge: () => null,
        portal: (id) => id,
      },
      TO,
    )?.text ?? ''

  it('suggests only the way that is better for the owner on both sides', () => {
    expect(said({ label: 'polishes', better: 'higher' }, 70, 50)).toBe(
      'On mornings after more polishes than usual, your hum averaged 70%, against 50% on the ' +
        'others. Worth a try: a few days this week with more polishes.',
    )
    expect(said({ label: 'fizzes', better: 'lower' }, 50, 70)).toMatch(/with fewer fizzes\.$/)
    expect(said({ label: 'off days', better: 'lower', flag: true }, 50, 70)).toMatch(
      /Worth a try: a week without off days\.$/,
    )
    // More of a good thing beside a worse morning, or a lever with no better way: the finding alone.
    for (const lever of [{ label: 'polishes', better: 'higher' as const }, { label: 'spins' }]) {
      expect(said(lever, 50, 70)).toMatch(/on the others\.$/)
    }
  })
})

describe('nearest', () => {
  it('names what is closest to enough days for a link, and what it still needs', () => {
    const input = ask({
      signals: [
        signal('a', 'x', series(days(20, (i) => i))),
        signal('b', 'y', series(days(5, (i) => i))),
        signal('c', 'z', series(days(40, (i) => i))),
      ],
    })
    expect(nearest(input)).toEqual({ entry: 'a.x', subject: '', days: 20, more: 8 })
    expect(nearest(ask())).toBeNull()
  })
})
