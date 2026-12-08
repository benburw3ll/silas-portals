// The board's deletes (#1309, ADR-0072) against a fake GitHub: made-up repositories, milestones
// and issues only; nothing reaches a real board (ADR-0067 decision 6).
import { describe, expect, it } from 'vitest'
import {
  Boards,
  BoardView,
  deleteIssue,
  deleteMilestone,
  IssueDeleted,
  MilestoneDeleted,
} from '../contract.ts'
import { summaries, writes } from '../server/schema.ts'
import { BETA, boardHarness, boardWorld } from './fake-board.ts'
import { ALPHA, NOW } from './fake-github.ts'

type Harness = ReturnType<typeof boardHarness>
const NOT_PLANNED = { state: 'closed', state_reason: 'not_planned' }

/** Card 3's milestone (3) with three open issues (100 to 102) and two closed ones (103, 104). */
function milestoneWorld() {
  const w = boardWorld()
  const three = w.issues.find((i) => i.repo === ALPHA && i.number === 3)
  if (three === undefined) throw new Error('fixture')
  for (let n = 100; n <= 104; n++) {
    w.issues.push({
      repo: ALPHA,
      number: n,
      id: 5000 + n,
      title: `A made-up issue ${String(n)}`,
      open: n <= 102,
      milestone: 3,
      labels: [],
      body: null,
      subs: [],
    })
    three.subs.push(n)
  }
  return w
}

/** What reached GitHub after `mark` that wasn't a read, with the status it got. */
const sent = (t: Harness, mark: number) =>
  t.gh.calls
    .slice(mark)
    .filter((c) => c.method !== 'GET')
    .map((c) => [c.method, c.path, c.body, c.status])
const delMilestone = async (t: Harness, card = 3) =>
  MilestoneDeleted.parse(await t.call('github.deleteMilestone', { repo: ALPHA, card }))
const audit = async (t: Harness) =>
  (await t.db.select().from(writes))
    .map((r) => `${r.door} ${r.kind} ${String(r.number)} ${r.outcome}`)
    .sort()

describe("the board's deletes (#1309)", () => {
  it('Delete issue closes it as not planned, clears its milestone and takes it off its card', async () => {
    const t = boardHarness()
    await t.job('github.poll')
    await t.call('github.board', { repo: ALPHA, milestone: 1 })
    const cardOne = async () =>
      Boards.parse(await t.call('github.boards', {})).boards[0]?.cards.find((c) => c.number === 1)
    expect(await cardOne()).toMatchObject({ closed: 1, total: 3 })
    const mark = t.gh.calls.length

    const out = IssueDeleted.parse(await t.call('github.deleteIssue', { repo: ALPHA, issue: 10 }))
    expect(out).toEqual({
      closed: 1,
      onCard: false,
      line: '#10 is closed as not planned, out of O1 and off its card.',
    })
    // The close, then that link alone: card 1 and issue 10's REST id.
    expect(sent(t, mark)).toEqual([
      ['PATCH', `/repos/${ALPHA}/issues/10`, { ...NOT_PLANNED, milestone: null }, 200],
      ['DELETE', `/repos/${ALPHA}/issues/1/sub_issue`, { sub_issue_id: 1010 }, 200],
    ])
    // GitHub's own count of the card no longer holds it, and its list no longer shows it.
    expect(await cardOne()).toMatchObject({ closed: 1, total: 2 })
    const view = BoardView.parse(await t.call('github.board', { repo: ALPHA, milestone: 1 }))
    expect(view.issues.map((i) => i.number)).toEqual([11, 12])
    expect(await audit(t)).toEqual(['body issue-close 10 done', 'body issue-unlink 10 done'])
  })

  it('an issue closed as not planned on github.com counts as a delete does, listed under Dropped (#1317)', async () => {
    const w = boardWorld()
    const alpha = (n: number) => w.issues.find((i) => i.repo === ALPHA && i.number === n)
    const ten = alpha(10)
    if (ten === undefined) throw new Error('fixture')
    // Closed as not planned on github.com: still under card 1, and GitHub's own count has it.
    ten.open = false
    ten.stateReason = 'not_planned'
    const t = boardHarness(w)
    await t.job('github.poll')
    const cardOne = async () =>
      Boards.parse(await t.call('github.boards', {})).boards[0]?.cards.find((c) => c.number === 1)
    expect(await cardOne()).toMatchObject({ closed: 2, total: 3 })
    const mark = t.gh.calls.length

    // Read, the card counts one closed of two, as Delete issue left it in the test above.
    const view = BoardView.parse(await t.call('github.board', { repo: ALPHA, milestone: 1 }))
    expect(view.cards[0]).toMatchObject({ closed: 1, total: 2 })
    expect(view).toMatchObject({ openIssues: 1, closedIssues: 1 })
    expect(view.issues.map((i) => [i.number, i.open, i.dropped ?? false])).toEqual([
      [11, true, false],
      [12, false, false],
      [10, false, true],
    ])
    expect(await cardOne()).toMatchObject({ closed: 1, total: 2 })
    // One read, nothing written; and neither a delete nor a move names it.
    expect(sent(t, mark)).toEqual([])
    await expect(t.call('github.deleteIssue', { repo: ALPHA, issue: 10 })).rejects.toMatchObject({
      code: 'unknown_issue',
    })
    await expect(
      t.call('github.moveIssue', { repo: ALPHA, issue: 10, milestone: 2 }),
    ).rejects.toMatchObject({ code: 'unknown_issue' })
  })

  it('a card with one issue closed as done and one as not planned counts one closed of one (#1317)', async () => {
    const w = boardWorld()
    const alpha = (n: number) => w.issues.find((i) => i.repo === ALPHA && i.number === n)
    const thirteen = alpha(13)
    if (thirteen === undefined) throw new Error('fixture')
    thirteen.open = false
    w.issues.push({
      repo: ALPHA,
      number: 14,
      id: 1014,
      title: 'A made-up dropped issue',
      open: false,
      stateReason: 'not_planned',
      milestone: 2,
      labels: [],
      body: null,
      subs: [],
    })
    alpha(2)?.subs.push(14)
    const t = boardHarness(w)
    await t.job('github.poll')
    const two = BoardView.parse(await t.call('github.board', { repo: ALPHA, milestone: 2 }))
    expect(two.cards[0]).toMatchObject({ closed: 1, total: 1 })
    expect(two.issues.map((i) => [i.number, i.dropped ?? false])).toEqual([
      [13, false],
      [14, true],
    ])
  })

  it('closes an issue taken off its card on GitHub since the board read, and sends nothing else', async () => {
    const w = boardWorld()
    const t = boardHarness(w)
    await t.job('github.poll')
    await t.call('github.board', { repo: ALPHA, milestone: 1 })
    const one = w.issues.find((i) => i.repo === ALPHA && i.number === 1)
    if (one === undefined) throw new Error('fixture')
    one.subs = one.subs.filter((n) => n !== 11)
    const mark = t.gh.calls.length

    const out = IssueDeleted.parse(await t.call('github.deleteIssue', { repo: ALPHA, issue: 11 }))
    expect(out).toEqual({
      closed: 1,
      onCard: false,
      line: '#11 is closed as not planned and out of O1.',
    })
    expect(sent(t, mark)).toEqual([
      ['PATCH', `/repos/${ALPHA}/issues/11`, { ...NOT_PLANNED, milestone: null }, 200],
    ])
  })

  it('a refusal on taking it off its card answers what is left, and a second press finishes', async () => {
    const w = boardWorld()
    const t = boardHarness(w)
    await t.job('github.poll')
    await t.call('github.board', { repo: ALPHA, milestone: 1 })
    const mark = t.gh.calls.length
    const press = async () =>
      IssueDeleted.parse(await t.call('github.deleteIssue', { repo: ALPHA, issue: 10 }))

    // GitHub takes the close and refuses the link.
    w.failWrites = 403
    w.failAfter = w.written + 1
    const first = await press()
    expect(first).toMatchObject({ closed: 1, onCard: true })
    expect(first.line).toBe(
      `#10 is closed as not planned and out of O1, but still on its card, so it still counts: The token may not do this on ${ALPHA}. Press Delete issue again, or take it off the card on GitHub.`,
    )

    w.failWrites = null
    expect(await press()).toEqual({ closed: 0, onCard: false, line: '#10 is off its card.' })
    expect(
      sent(t, mark)
        .filter((c) => c[3] === 200)
        .map((c) => [c[0], c[1]]),
    ).toEqual([
      ['PATCH', `/repos/${ALPHA}/issues/10`],
      ['DELETE', `/repos/${ALPHA}/issues/1/sub_issue`],
    ])
    expect(await audit(t)).toEqual([
      'body issue-close 10 done',
      'body issue-unlink 10 done',
      'body issue-unlink 10 failed',
    ])
  })

  it('Delete milestone closes its 3 open issues, leaves the 2 closed, deletes it and closes its card', async () => {
    const t = boardHarness(milestoneWorld())
    await t.job('github.poll')
    const at = NOW.toISOString()
    for (const number of [100, 103]) {
      await t.db.insert(summaries).values({
        repo: ALPHA,
        number,
        summary: 'A made-up summary.',
        issueUpdatedAt: at,
        createdAt: at,
        updatedAt: at,
      })
    }
    const mark = t.gh.calls.length

    const out = await delMilestone(t)
    expect(out).toMatchObject({
      closed: 3,
      open: 0,
      milestoneGone: true,
      cardClosed: true,
      finished: true,
    })
    expect(sent(t, mark)).toEqual([
      ['PATCH', `/repos/${ALPHA}/issues/100`, NOT_PLANNED, 200],
      ['PATCH', `/repos/${ALPHA}/issues/101`, NOT_PLANNED, 200],
      ['PATCH', `/repos/${ALPHA}/issues/102`, NOT_PLANNED, 200],
      ['DELETE', `/repos/${ALPHA}/milestones/3`, null, 200],
      ['PATCH', `/repos/${ALPHA}/issues/3`, NOT_PLANNED, 200],
    ])
    // The card is off the board and the milestone out of "Move to"; a closed issue keeps its
    // summary, a deleted one's goes.
    const boards = Boards.parse(await t.call('github.boards', { done: true }))
    expect(boards.boards[0]?.cards.map((c) => c.number)).not.toContain(3)
    const plain = BoardView.parse(await t.call('github.board', { repo: ALPHA }))
    expect(plain.milestones.map((m) => m.number)).toEqual([1, 2])
    expect((await t.db.select().from(summaries)).map((r) => r.number)).toEqual([103])
    // A row a step, ids and counts only.
    expect(await audit(t)).toEqual([
      'body issue-drop 100 done',
      'body issue-drop 101 done',
      'body issue-drop 102 done',
      'body issue-drop 3 done',
      'body milestone-delete 3 done',
    ])
    const stored = JSON.stringify(await t.db.select().from(writes))
    expect(stored).not.toMatch(/made-up/i)
    for (const line of t.lines) expect(line).not.toMatch(/made-up/i)
  })

  it('a refusal part way answers how far it got, and the next presses finish what is left', async () => {
    const w = milestoneWorld()
    const t = boardHarness(w)
    await t.job('github.poll')
    const mark = t.gh.calls.length

    // GitHub refuses the second write.
    w.failWrites = 403
    w.failAfter = w.written + 1
    const first = await delMilestone(t)
    expect(first).toMatchObject({
      closed: 1,
      open: 2,
      milestoneGone: false,
      cardClosed: false,
      finished: false,
    })
    expect(first.line).toContain(`The token may not do this on ${ALPHA}.`)

    // Then it refuses the card's issue, after the milestone is gone.
    w.failAfter = w.written + 3
    expect(await delMilestone(t)).toMatchObject({
      closed: 2,
      open: 0,
      milestoneGone: true,
      cardClosed: false,
      finished: false,
    })

    // The third press finds the milestone gone, which is no error, and closes the card.
    w.failWrites = null
    expect(await delMilestone(t)).toMatchObject({
      closed: 0,
      milestoneGone: true,
      cardClosed: true,
      finished: true,
    })
    // Each landed once; the closed issues never.
    expect(
      sent(t, mark)
        .filter((c) => c[3] === 200)
        .map((c) => c[1]),
    ).toEqual([
      `/repos/${ALPHA}/issues/100`,
      `/repos/${ALPHA}/issues/101`,
      `/repos/${ALPHA}/issues/102`,
      `/repos/${ALPHA}/milestones/3`,
      `/repos/${ALPHA}/issues/3`,
    ])
    expect(await audit(t)).toContain('body issue-drop 101 failed')
  })

  it('refuses the findings card, a card in Done, another repository’s issue and any caller but the owner, sending nothing', async () => {
    const w = milestoneWorld()
    const three = w.issues.find((i) => i.repo === ALPHA && i.number === 3)
    if (three === undefined) throw new Error('fixture')
    // Beta's #20 under alpha's card 3: the board lists it as #20 (its read takes the card's word).
    three.elsewhere = [{ repo: BETA, number: 20 }]
    const t = boardHarness(w)
    await t.job('github.poll')
    const listed = BoardView.parse(await t.call('github.board', { repo: ALPHA, card: 3 }))
    expect(listed.issues.map((i) => i.number)).toContain(20)
    const mark = t.gh.calls.length

    const refused = (name: string, input: object, code: string, startedBy?: 'silas' | 'other') =>
      expect(
        t.call(name, { repo: ALPHA, ...input }, startedBy === undefined ? {} : { startedBy }),
      ).rejects.toMatchObject({ code })
    await refused('github.deleteMilestone', { card: 5 }, 'findings_card')
    await refused('github.deleteMilestone', { card: 4 }, 'done_lane')
    await refused('github.deleteIssue', { issue: 20 }, 'unknown_issue')
    for (const by of ['silas', 'other'] as const) {
      await refused('github.deleteIssue', { issue: 100 }, 'not_allowed', by)
      await refused('github.deleteMilestone', { card: 3 }, 'not_allowed', by)
    }
    expect(sent(t, mark)).toEqual([])
    // Each refusal is recorded, the door it came from with it.
    expect(await audit(t)).toEqual([
      'body issue-close 20 refused',
      'body milestone-delete 4 refused',
      'body milestone-delete 5 refused',
      'other issue-close 100 refused',
      'other milestone-delete 3 refused',
      'silas issue-close 100 refused',
      'silas milestone-delete 3 refused',
    ])
    for (const action of [deleteIssue, deleteMilestone]) {
      expect(action).toMatchObject({
        tool: false,
        automatable: false,
        mutates: true,
        risk: 'delete',
      })
    }
  })
})
