// The boards (O38, #1245) against a fake GitHub: two made-up Projects and three repositories.
// Synthetic data only.
import { describe, expect, it } from 'vitest'
import { Boards, BoardView, Moved, Snapshot } from '../contract.ts'
import type { Fetch } from '../server/api.ts'
import { etags } from '../server/schema.ts'
import { BETA, boardFetch, boardHarness, boardWorld, GAMMA } from './fake-board.ts'
import { ALPHA, harness, later, NOW } from './fake-github.ts'

type Harness = ReturnType<typeof boardHarness>
const boards = async (t: Harness, done = false) =>
  Boards.parse(await t.call('github.boards', { done }))
const view = async (t: Harness, input: object) =>
  BoardView.parse(await t.call('github.board', input))

describe('the boards', () => {
  it("reads every repository's board from the Projects, Status standing in for a missing lane field", async () => {
    const t = boardHarness()
    // The first poll learns the token can read boards, and reads them once.
    const emitted = await t.job('github.poll')
    const got = await boards(t)

    expect(got).toMatchObject({ access: 'ready', checkedAt: NOW.toISOString(), error: null })
    expect(got.boards.map((b) => [b.repo, b.waitsOnOwner, b.error])).toEqual([
      [ALPHA, true, null],
      [GAMMA, false, null],
      [BETA, false, null],
    ])
    const [alpha, gamma, beta] = got.boards
    expect(alpha?.lanes).toEqual([
      { id: 'la1', name: 'Everyday', done: false, folded: false },
      { id: 'la2', name: 'Advanced', done: false, folded: false },
      { id: 'la3', name: 'Later', done: false, folded: true },
      { id: 'la4', name: 'Done', done: true, folded: true },
    ])
    // In the Project's order; the Done lane's card only when asked for.
    expect(alpha?.cards.map((c) => [c.code ?? c.title, c.lane])).toEqual([
      ['O1', 'la1'],
      ['Findings', 'la1'],
      ['O2', 'la1'],
      ['O3', 'la2'],
    ])
    expect(alpha?.cards[0]).toEqual({
      number: 1,
      code: 'O1',
      title: 'First made-up outcome',
      milestone: 1,
      lane: 'la1',
      closed: 1,
      total: 3,
      waitsOnOwner: true,
      dueOn: '2026-03-20T07:00:00.000Z',
    })
    expect(alpha?.cards[1]).toMatchObject({ milestone: null, code: null, waitsOnOwner: false })
    expect((await boards(t, true)).boards[0]?.cards.map((c) => c.code ?? c.title)).toContain('O4')
    expect(gamma?.cards).toEqual([])
    expect(beta?.lanes.map((l) => [l.name, l.done])).toEqual([
      ['Todo', false],
      ['In progress', false],
      ['Done', true],
    ])
    expect(beta?.cards.map((c) => [c.code, c.lane])).toEqual([
      ['B1', 'sb1'],
      ['B2', 'sb2'],
    ])

    // Counts only in the event and the logs; boards stay out of the snapshot.
    expect(emitted.find((e) => e.topic === 'github.boardsUpdated')?.payload).toEqual({
      boards: 3,
      at: NOW.toISOString(),
    })
    for (const line of t.lines) {
      expect(line).not.toMatch(/made-up|alpha|beta|gamma|Everyday/)
    }
    expect(Object.keys(Snapshot.parse(await t.call('github.status')))).not.toContain('boards')
    expect(await t.plugin.terms?.(t.make().ctx)).toEqual(['alpha', 'gamma', 'beta'])
  })

  it("answers a second read from 304s, and the pull-request look keeps the board's ETags", async () => {
    const t = boardHarness()
    await t.job('github.poll')
    const boardKeys = async () =>
      (await t.db.select().from(etags)).filter((r) => r.url.startsWith('b1 ')).length
    const kept = await boardKeys()
    expect(kept).toBeGreaterThan(0)
    await t.job('github.poll', later(1))
    expect(await boardKeys()).toBe(kept)

    const mark = t.gh.calls.length
    const left = t.w.left
    await t.call('github.refreshBoards', {}, { now: later(2) })
    const again = t.gh.calls.slice(mark)
    expect(again.length).toBeGreaterThan(0)
    expect(again.filter((c) => c.status !== 304).map((c) => c.path)).toEqual([])
    expect(t.w.left).toBe(left)
  })

  it("gives a milestone's issues only through github.board, open first, 50 at most, titles cut", async () => {
    const w = boardWorld()
    const long = 'A made-up title that runs on '.repeat(10)
    const three = w.issues.find((i) => i.repo === ALPHA && i.number === 3)
    for (let n = 100; n < 160; n++) {
      w.issues.push({
        repo: ALPHA,
        number: n,
        id: 5000 + n,
        title: n === 100 ? long : `A made-up issue ${String(n)}`,
        open: n % 10 !== 0,
        milestone: 3,
        labels: [],
        body: null,
        subs: [],
      })
      three?.subs.push(n)
    }
    const t = boardHarness(w)
    await t.job('github.poll')

    const plain = await view(t, { repo: ALPHA.toUpperCase() })
    expect(plain.repo).toBe(ALPHA)
    expect(plain.issues).toEqual([])
    expect(plain.milestones.map((m) => m.code)).toEqual(['O1', 'O2', 'O3'])
    expect(plain.cards.map((c) => c.number)).toEqual([1, 5, 2, 3])

    const one = await view(t, { repo: ALPHA, milestone: 3 })
    expect(one.cards.map((c) => c.number)).toEqual([3])
    expect(one.issues).toHaveLength(50)
    expect(one.issues.every((i) => i.open)).toBe(true)
    expect(one.issues.map((i) => i.number).slice(0, 3)).toEqual([101, 102, 103])
    expect(one).toMatchObject({ openIssues: 54, closedIssues: 6 })
    const first = await view(t, { repo: ALPHA, milestone: 1 })
    expect(first.issues.map((i) => [i.number, i.open, i.waitsOnOwner])).toEqual([
      [10, true, false],
      [11, true, true],
      [12, false, false],
    ])

    // Opened again, the issue with the long title comes first, cut to 200.
    w.issues.forEach((i) => {
      if (i.number === 100) i.open = true
    })
    const cut = await view(t, { repo: ALPHA, milestone: 3 })
    expect(cut.issues[0]?.title).toHaveLength(200)

    await expect(view(t, { repo: `${ALPHA}-none` })).rejects.toMatchObject({
      code: 'unknown_repo',
      status: 404,
    })
    await expect(view(t, { repo: ALPHA, milestone: 9 })).rejects.toMatchObject({
      code: 'unknown_milestone',
    })
  })

  it("gives the findings card's issues by the card's number, as issues a move may name", async () => {
    const w = boardWorld()
    w.issues.push({
      repo: ALPHA,
      number: 14,
      id: 1014,
      title: 'A made-up finding',
      open: true,
      milestone: null,
      labels: [],
      body: null,
      subs: [],
    })
    w.issues.find((i) => i.repo === ALPHA && i.number === 5)?.subs.push(14)
    const t = boardHarness(w)
    await t.job('github.poll')

    const findings = await view(t, { repo: ALPHA, card: 5 })
    expect(findings.cards.map((c) => [c.number, c.milestone])).toEqual([[5, null]])
    expect(findings.issues.map((i) => [i.number, i.title])).toEqual([[14, 'A made-up finding']])
    await expect(view(t, { repo: ALPHA, card: 5, milestone: 1 })).rejects.toMatchObject({
      code: 'milestone_and_card',
    })
    await expect(view(t, { repo: ALPHA, card: 99 })).rejects.toMatchObject({
      code: 'unknown_card',
    })
    // Read, it is one a move may name.
    const moved = Moved.parse(
      await t.call('github.moveIssue', { repo: ALPHA, issue: 14, milestone: 2 }),
    )
    expect(moved.line).toBe('#14 now sits in O2.')
  })

  it('says which of a milestone’s issues is a bug, and when each last changed (#1307)', async () => {
    const w = boardWorld()
    const alpha = (n: number) => w.issues.find((i) => i.repo === ALPHA && i.number === n)
    const ten = alpha(10)
    const eleven = alpha(11)
    if (ten === undefined || eleven === undefined) throw new Error('fixture')
    ten.labels = ['area: made-up', 'bug']
    eleven.updatedAt = '2026-03-09T08:30:00Z'
    const t = boardHarness(w)
    await t.job('github.poll')

    const got = await view(t, { repo: ALPHA, milestone: 1 })
    expect(got.issues.map((i) => [i.number, i.bug, i.updatedAt])).toEqual([
      [10, true, '2026-03-02T10:00:00.000Z'],
      [11, false, '2026-03-09T08:30:00.000Z'],
      [12, false, '2026-03-02T10:00:00.000Z'],
    ])

    // The label taken off on GitHub, the next read says so.
    ten.labels = ['area: made-up']
    const again = await view(t, { repo: ALPHA, milestone: 1 })
    expect(again.issues.find((i) => i.number === 10)?.bug).toBe(false)
  })

  it('keeps a board word that a settings change leaves out', async () => {
    const t = boardHarness()
    await t.job('github.poll')
    await t.call('github.setSettings', { repos: [], laneField: 'Status' })
    const snap = Snapshot.parse(await t.call('github.setSettings', { repos: [] }))
    expect(snap.settings).toEqual({
      repos: [],
      cardLabel: 'milestone card',
      laneField: 'Status',
      waitingStatus: 'Needs',
    })
    // Read again with Status as the lanes.
    expect((await boards(t)).boards[0]?.lanes.map((l) => l.name)).toEqual([
      'Todo',
      'Needs owner',
      'Done',
    ])
  })

  it('reads the boards again with a board word changed while a read was under way', async () => {
    const w = boardWorld()
    const one = w.issues.find((i) => i.repo === ALPHA && i.number === 1)
    if (one === undefined) throw new Error('fixture')
    one.labels.push('outcome card')
    const gh = boardFetch(w)
    // Holds the next card read with the old word until released.
    let gate: { reached: () => void; open: Promise<void> } | null = null
    const http: Fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const held = gate
      if (held !== null && url.includes(encodeURIComponent('label:"milestone card"'))) {
        gate = null
        held.reached()
        return held.open.then(() => gh.http(input, init))
      }
      return gh.http(input, init)
    }
    const t = harness({ http, calls: gh.calls }, w)
    await t.job('github.poll')
    let release: () => void = () => undefined
    const reached = new Promise<void>((resolve) => {
      gate = { reached: resolve, open: new Promise<void>((open) => (release = open)) }
    })
    const reading = t.call('github.refreshBoards')
    await reached
    const saving = t.call('github.setSettings', { repos: [], cardLabel: 'outcome card' })
    // The settings are saved and the change joins the read under way, which has the old word.
    await new Promise((resolve) => setTimeout(resolve, 0))
    release()
    await reading
    await saving
    expect((await boards(t)).boards[0]?.cards.map((c) => c.code)).toEqual(['O1'])
  })

  it('without a token: needs setup, and the boards job leaves GitHub alone', async () => {
    const t = boardHarness()
    t.secrets.clear()
    await t.job('github.boards')
    expect(t.gh.calls).toEqual([])
    const asks = { code: 'not_set_up' }
    await expect(boards(t)).rejects.toMatchObject(asks)
    await expect(view(t, { repo: ALPHA })).rejects.toMatchObject(asks)
    await expect(t.call('github.refreshBoards')).rejects.toMatchObject(asks)
  })
})
