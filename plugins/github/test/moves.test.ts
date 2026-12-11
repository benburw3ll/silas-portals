// The moves on a board (ADR-0067, #1247) against a fake GitHub: the exact writes, what is
// refused before any request, and the record of each. Synthetic data only.
import type { StartedBy } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { Boards, BoardView, Moved } from '../contract.ts'
import { writes } from '../server/schema.ts'
import type { Fetch } from '../server/api.ts'
import { BETA, boardFetch, boardHarness, boardWorld } from './fake-board.ts'
import { ALPHA, harness, NOW } from './fake-github.ts'

type Harness = ReturnType<typeof boardHarness>

/** The plugin with the boards read once, and the issues of alpha's milestone 1 read. */
async function ready(w = boardWorld()) {
  const t = boardHarness(w)
  await t.job('github.poll')
  await t.call('github.board', { repo: ALPHA, milestone: 1 })
  return t
}
const sent = (t: Harness, from: number) =>
  t.gh.calls
    .slice(from)
    .filter((c) => c.method !== 'GET')
    .map((c) => [c.method, c.path, c.body])
const move = async (
  t: Harness,
  name: 'github.moveCard' | 'github.moveIssue',
  input: object,
  opts: { startedBy?: StartedBy; now?: Date } = {},
) => Moved.parse(await t.call(name, { repo: ALPHA, ...input }, opts)).line
const alphaCards = async (t: Harness) =>
  Boards.parse(await t.call('github.boards')).boards[0]?.cards.map((c) => [
    c.code ?? c.title,
    c.lane,
  ])
const records = async (t: Harness) =>
  (await t.db.select().from(writes)).map((r) => [r.door, r.kind, r.number, r.outcome, r.status])

describe('a card move', () => {
  it('changes the lane with one PATCH, then sets the place with one call after the named card', async () => {
    const t = await ready()
    const a = t.action('github.moveCard')
    const input = a.contract.input.parse({ repo: ALPHA, card: 3, lane: 'everyday', after: 1 })
    // The Run line, from the stored board: O1 is followed by the findings card in Everyday.
    expect(await a.describe?.(input, t.make().ctx)).toBe(
      "Move O3 to Everyday, above Findings on alpha's board",
    )
    const line = async (name: string, more: object) => {
      const act = t.action(name)
      return await act.describe?.(act.contract.input.parse({ repo: ALPHA, ...more }), t.make().ctx)
    }
    expect(await line('github.moveCard', { card: 2, after: null })).toBe(
      "Move O2 to the top of Everyday on alpha's board",
    )
    expect(await line('github.moveIssue', { issue: 10, milestone: 2 })).toBe('Move #10 to O2')
    expect(await line('github.moveIssue', { issue: 10, after: 12 })).toBe(
      'Move #10 below #12 in O1',
    )
    expect(await line('github.moveCard', { card: 99, after: null })).toBeNull()
    expect(await line('github.moveIssue', { issue: 13, milestone: 2 })).toBeNull()

    const mark = t.gh.calls.length
    expect(await move(t, 'github.moveCard', { card: 3, lane: 'everyday', after: 1 })).toBe(
      'O3 now sits after O1 in Everyday.',
    )
    expect(sent(t, mark)).toEqual([
      [
        'PATCH',
        '/users/example-account/projectsV2/1/items/1003',
        { fields: [{ id: 102, value: 'la1' }] },
      ],
      [
        'POST',
        '/graphql',
        {
          query: expect.stringContaining('updateProjectV2ItemPosition') as unknown,
          variables: { p: 'PVT_one', i: 'PVTI_1003', a: 'PVTI_1001' },
        },
      ],
    ])
    // No write follows a redirect; the board was read again after them.
    const written = t.gh.calls.slice(mark).filter((c) => c.method !== 'GET')
    expect(written.map((c) => c.redirect)).toEqual(['error', 'error'])
    expect(await alphaCards(t)).toEqual([
      ['O1', 'la1'],
      ['O3', 'la1'],
      ['Findings', 'la1'],
      ['O2', 'la1'],
    ])
    expect(await records(t)).toEqual([
      ['body', 'card-lane', 3, 'done', null],
      ['body', 'card-place', 3, 'done', null],
    ])
  })

  it("goes first in a lane right after the card before the lane's first, or first of all", async () => {
    const t = await ready()
    // Advanced's first card is O3, after O2 in the Project's order.
    let mark = t.gh.calls.length
    expect(
      await move(
        t,
        'github.moveCard',
        { card: 1, lane: 'Advanced', after: null },
        { startedBy: 'silas' },
      ),
    ).toBe('O1 now sits first in Advanced.')
    expect(sent(t, mark).map((s) => s[2])).toEqual([
      { fields: [{ id: 102, value: 'la2' }] },
      expect.objectContaining({ variables: { p: 'PVT_one', i: 'PVTI_1001', a: 'PVTI_1002' } }),
    ])
    // Everyday's first card is now the very first: no afterId at all.
    mark = t.gh.calls.length
    await move(t, 'github.moveCard', { card: 2, after: null })
    expect(sent(t, mark)).toEqual([
      [
        'POST',
        '/graphql',
        expect.objectContaining({ variables: { p: 'PVT_one', i: 'PVTI_1002' } }),
      ],
    ])
    expect((await records(t)).map((r) => r[0])).toEqual(['silas', 'silas', 'body'])
  })
})

describe('an issue move', () => {
  it('sets a milestone with one PATCH, and a place under its card with one priority call', async () => {
    const t = await ready()
    let mark = t.gh.calls.length
    expect(await move(t, 'github.moveIssue', { issue: 12, after: null })).toBe(
      '#12 now sits first in O1.',
    )
    expect(sent(t, mark)).toEqual([
      [
        'PATCH',
        '/repos/example-account/alpha/issues/1/sub_issues/priority',
        { sub_issue_id: 1012, before_id: 1010 },
      ],
    ])
    mark = t.gh.calls.length
    expect(await move(t, 'github.moveIssue', { issue: 10, after: 11 })).toBe(
      '#10 now sits after #11 in O1.',
    )
    expect(sent(t, mark)).toEqual([
      [
        'PATCH',
        '/repos/example-account/alpha/issues/1/sub_issues/priority',
        { sub_issue_id: 1010, after_id: 1011 },
      ],
    ])
    mark = t.gh.calls.length
    expect(await move(t, 'github.moveIssue', { issue: 11, milestone: 2 })).toBe(
      '#11 now sits in O2.',
    )
    expect(sent(t, mark)).toEqual([
      ['PATCH', '/repos/example-account/alpha/issues/11', { milestone: 2 }],
    ])
    expect((await records(t)).map((r) => r[1])).toEqual([
      'issue-place',
      'issue-place',
      'issue-milestone',
    ])
  })
})

describe('the moves refuse', () => {
  it('anything unread, Done and any other caller, before any request, recording each', async () => {
    const t = await ready()
    const mark = t.gh.calls.length
    const refused = async (
      name: 'github.moveCard' | 'github.moveIssue',
      input: object,
      code: string,
      startedBy: StartedBy = 'owner',
    ) => {
      await expect(move(t, name, input, { startedBy })).rejects.toMatchObject({ code })
    }
    await refused('github.moveCard', { card: 3, lane: 'Everyday' }, 'not_allowed', 'other')
    await refused('github.moveIssue', { issue: 10, after: 11 }, 'not_allowed', 'other')
    await refused('github.moveCard', { card: 99, lane: 'Everyday' }, 'unknown_card')
    await refused(
      'github.moveCard',
      { repo: `${ALPHA}-none`, card: 1, after: null },
      'unknown_repo',
    )
    await refused('github.moveCard', { card: 3, lane: 'Someday' }, 'unknown_lane')
    await refused('github.moveCard', { card: 3, lane: 'Done' }, 'done_lane')
    await refused('github.moveCard', { card: 4, lane: 'Everyday' }, 'done_lane')
    await refused('github.moveCard', { card: 1, after: 3 }, 'bad_after')
    await refused('github.moveCard', { card: 1, after: null }, 'nothing_to_change')
    await refused('github.moveIssue', { issue: 13, milestone: 1 }, 'unknown_issue')
    await refused('github.moveIssue', { issue: 10, milestone: 4 }, 'unknown_milestone')
    await refused('github.moveIssue', { issue: 10, milestone: 2, after: 11 }, 'one_at_a_time')
    await refused('github.moveIssue', { issue: 10, after: 99 }, 'bad_after')
    await refused('github.moveIssue', { issue: 10, after: null }, 'nothing_to_change')

    expect(t.gh.calls.length).toBe(mark)
    const rows = await records(t)
    expect(rows).toHaveLength(14)
    expect(rows.every((r) => r[3] === 'refused')).toBe(true)
    expect(rows.slice(0, 3).map((r) => r[0])).toEqual(['other', 'other', 'body'])
  })

  it("another repository's sub-issue: not listed, and no write to this repository's issue with its number", async () => {
    const w = boardWorld()
    const one = w.issues.find((i) => i.repo === ALPHA && i.number === 1)
    if (one === undefined) throw new Error('fixture')
    // Beta's #20 under alpha's card 1, and alpha's own #20 on no card.
    one.elsewhere = [{ repo: BETA, number: 20 }]
    w.issues.push({
      repo: ALPHA,
      number: 20,
      id: 1020,
      title: 'An unrelated made-up issue',
      open: true,
      milestone: null,
      labels: [],
      body: null,
      subs: [],
    })
    const t = await ready(w)
    const listed = BoardView.parse(await t.call('github.board', { repo: ALPHA, milestone: 1 }))
    expect(listed.issues.map((i) => i.number)).toEqual([10, 11, 12])
    const mark = t.gh.calls.length
    await expect(move(t, 'github.moveIssue', { issue: 20, milestone: 2 })).rejects.toMatchObject({
      code: 'unknown_issue',
    })
    expect(sent(t, mark)).toEqual([])
    expect(w.issues.find((i) => i.repo === ALPHA && i.number === 20)?.milestone).toBeNull()
  })

  it('a token without the project scope, in plain words', async () => {
    const w = boardWorld()
    w.scopes = 'repo'
    const t = boardHarness(w)
    await t.job('github.poll')
    await expect(move(t, 'github.moveCard', { card: 3, lane: 'Everyday' })).rejects.toMatchObject({
      code: 'needs_scope',
      message: "The token can't make this move: it needs the project scope.",
    })
  })
})

describe('a failed write', () => {
  it('says what GitHub answered, and records the write that failed after the one that worked', async () => {
    const w = boardWorld()
    const t = await ready(w)
    w.graphqlErrors = true
    await expect(
      move(t, 'github.moveCard', { card: 3, lane: 'Everyday', after: 1 }),
    ).rejects.toMatchObject({
      code: 'github_failed',
      message: "The move didn't go through: GitHub didn't let the token make this change.",
    })
    expect(await records(t)).toEqual([
      ['body', 'card-lane', 3, 'done', null],
      ['body', 'card-place', 3, 'failed', 403],
    ])
  })

  it('records the write that landed and the one under way when the call is cut off', async () => {
    const w = boardWorld()
    const base = boardFetch(w)
    const cut = new AbortController()
    // The lane's PATCH lands; the place call is cut off, as by the action's time limit.
    const http: Fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!url.endsWith('/graphql')) return base.http(input, init)
      cut.abort()
      return Promise.reject(new Error('cut off'))
    }
    const t = harness({ http, calls: base.calls }, w)
    await t.job('github.poll')
    const a = t.action('github.moveCard')
    const input = a.contract.input.parse({ repo: ALPHA, card: 3, lane: 'Everyday', after: 1 })
    const { ctx } = fakeContext({
      now: NOW,
      db: t.db,
      secrets: t.secrets,
      startedBy: 'owner',
      signal: cut.signal,
    })
    await expect(a.run(input, ctx)).rejects.toThrow('cut off')
    expect(await t.db.select().from(writes)).toMatchObject([
      { door: 'body', kind: 'card-lane', number: 3, outcome: 'done', status: null },
      { door: 'body', kind: 'card-place', number: 3, outcome: 'failed', status: 0 },
    ])
  })

  it('reads the board again when a write landed but its answer never came (SQ-9)', async () => {
    const w = boardWorld()
    const base = boardFetch(w)
    // The milestone PATCH lands at GitHub, and its answer is lost, as by the call's time limit.
    const http: Fetch = async (input, init) => {
      const answer = await base.http(input, init)
      if (init?.method === 'PATCH') throw new Error('timed out')
      return answer
    }
    const t = harness({ http, calls: base.calls }, w)
    await t.job('github.poll')
    await t.call('github.board', { repo: ALPHA, milestone: 1 })
    const mark = t.gh.calls.length
    await expect(move(t, 'github.moveIssue', { issue: 10, milestone: 2 })).rejects.toMatchObject({
      code: 'github_failed',
      message:
        "The move may not have gone through: Couldn't reach GitHub. The board was read again to show where it stands.",
    })
    const after = t.gh.calls.slice(mark).map((c) => c.method)
    expect(after[0]).toBe('PATCH')
    expect(after.slice(1)).toContain('GET')
  })

  it('drops old records from the board’s job too, with no new move', async () => {
    const t = await ready()
    await move(t, 'github.moveIssue', { issue: 12, after: null })
    expect(await records(t)).toHaveLength(1)
    await t.job('github.boards', new Date(NOW.getTime() + 31 * 24 * 60 * 60_000))
    expect(await records(t)).toEqual([])
  })

  it('keeps the record 30 days', async () => {
    const t = await ready()
    await move(t, 'github.moveIssue', { issue: 12, after: null })
    const later = new Date(NOW.getTime() + 31 * 24 * 60 * 60_000)
    await expect(
      move(t, 'github.moveCard', { card: 3, lane: 'Everyday' }, { startedBy: 'other', now: later }),
    ).rejects.toMatchObject({ code: 'not_allowed' })
    expect(await records(t)).toEqual([['other', 'card-lane', 3, 'refused', null]])
  })
})
