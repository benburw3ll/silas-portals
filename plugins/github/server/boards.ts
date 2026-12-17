// The boards on the server (O38, ADR-0067): every repository that has a board on one of the
// owner's GitHub Projects, read into the portal's own tables, and read back from them. Only
// readBoardsNow and a milestone's issues in readBoard ask GitHub; everything else answers from
// the tables. Nothing here writes to GitHub: the moves are in moves.ts, their writes in writes.ts.
// Logs carry counts, statuses and durations only: never a repository's name or a title.
import { ActionError, type PluginContext, type PortalTerms } from '@silas/sdk'
import { and, asc, eq, like, notInArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import {
  BoardLane,
  boardsUpdated,
  MAX_BOARDS,
  MAX_CARDS,
  MAX_ISSUES,
  type board,
  type boards as boardsAction,
  type Board,
  type BoardCard,
  type BoardIssue,
  type Boards,
  type BoardView,
  type Settings,
} from '../contract.ts'
import {
  BOARD_CACHE,
  cut,
  errorCode,
  GitHubError,
  gitHubClient,
  TOKEN_SECRET,
  type Cached,
  type Fetch,
  type GitHubClient,
} from './api.ts'
import {
  cardPageOf,
  fieldsOf,
  inRepo,
  itemReposOf,
  milestonesOf,
  projectsOf,
  StoredMilestone,
  subIssuesOf,
  subIssuesPath,
  waitingOf,
  type StoredCardItem,
  type StoredField,
  type StoredProject,
  type StoredSubIssue,
  type StoredWaiting,
} from './board-api.ts'
import { eachLimited } from './look.ts'
import { boardCards, boardIssues, boards as boardsTable, etags, summaries } from './schema.ts'
import {
  boardAccess,
  emptyView,
  readBoardsState,
  readSettings,
  readStored,
  storeBoardsRead,
  storeCallsLeft,
} from './store.ts'

/** Projects read at most, card pages per Project, and Status options that wait on the owner. */
const MAX_PROJECTS = 10
const CARD_PAGES = Math.ceil(MAX_CARDS / 100)
const MAX_WAITING = 5
/** Repositories asked about their milestones at once. */
const AT_ONCE = 4
/** The Done lane takes no moves; Later and Done start folded (any case). */
const DONE = 'done'
const FOLDED = new Set([DONE, 'later'])
const ERROR_CHARS = 200

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
export type BoardRow = typeof boardsTable.$inferSelect
export type CardRow = typeof boardCards.$inferSelect
export type IssueRow = typeof boardIssues.$inferSelect

export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export const plainError = (err: unknown): string =>
  cut(err instanceof GitHubError ? err.message : "Couldn't read GitHub's answer.", ERROR_CHARS)

// --- One at a time -------------------------------------------------------------------------

/** Board work per plugin (keyed by its fetch): reads and moves run one after another. */
const queues = new WeakMap<Fetch, Promise<unknown>>()
const reading = new WeakMap<Fetch, Promise<void>>()

/** Runs `run` once the board work already running for this plugin is done. */
export function oneAtATime<T>(http: Fetch, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(http) ?? Promise.resolve()).then(run)
  queues.set(
    http,
    next.catch(() => undefined),
  )
  return next
}

// --- The stored board ----------------------------------------------------------------------

const Lanes = z.array(BoardLane)
const Milestones = z.array(StoredMilestone)
const Waiting = z.array(z.int())

function parsed<T>(schema: z.ZodType<T>, json: string, fallback: T): T {
  try {
    const got = schema.safeParse(JSON.parse(json))
    return got.success ? got.data : fallback
  } catch {
    return fallback
  }
}

export const lanesOf = (row: BoardRow): BoardLane[] => parsed(Lanes, row.lanes, [])
export const milestonesOfRow = (row: BoardRow): StoredMilestone[] =>
  parsed(Milestones, row.milestones, [])
export const waitingOfRow = (row: BoardRow): number[] => parsed(Waiting, row.waiting, [])

/** The board row for `repo`, whatever its case; null when the last read held none. */
export async function boardRow(ctx: PluginContext, repo: string): Promise<BoardRow | null> {
  return (await ctx.db.select().from(boardsTable)).find((r) => same(r.repo, repo)) ?? null
}

/** A board's cards in the Project's order. */
export async function cardRows(ctx: PluginContext, repo: string): Promise<CardRow[]> {
  return await ctx.db
    .select()
    .from(boardCards)
    .where(eq(boardCards.repo, repo))
    .orderBy(asc(boardCards.position))
}

/**
 * The issues read under a board's cards, each card's in its order: those closed as not planned
 * left out (#1317), so no move or delete names one.
 */
export async function issueRows(ctx: PluginContext, repo: string): Promise<IssueRow[]> {
  return await ctx.db
    .select()
    .from(boardIssues)
    .where(and(eq(boardIssues.repo, repo), eq(boardIssues.dropped, false)))
    .orderBy(asc(boardIssues.card), asc(boardIssues.position))
}

/** A card's key in droppedByCard. */
const cardKey = (repo: string, card: number): string => `${repo.toLowerCase()}#${String(card)}`

/**
 * How many issues each card holds closed as not planned, as last read under it (#1317), by
 * cardKey. GitHub's own summary counts them as closed, so a card's counts take them off.
 */
async function droppedByCard(ctx: PluginContext): Promise<Map<string, number>> {
  const rows = await ctx.db
    .select({ repo: boardIssues.repo, card: boardIssues.card })
    .from(boardIssues)
    .where(eq(boardIssues.dropped, true))
  const out = new Map<string, number>()
  for (const r of rows) {
    const key = cardKey(r.repo, r.card)
    out.set(key, (out.get(key) ?? 0) + 1)
  }
  return out
}

/** A card as shown: its counts leave out the issues it holds closed as not planned (#1317). */
function toCard(c: CardRow, dropped = 0): BoardCard {
  const off = Math.min(dropped, c.closed, c.total)
  return {
    number: c.number,
    code: c.code,
    title: c.title,
    milestone: c.milestone,
    lane: c.lane,
    closed: c.closed - off,
    total: c.total - off,
    waitsOnOwner: c.waitsOnOwner,
    dueOn: c.dueOn,
  }
}

/** The cards as shown: the Done lane's only with `done`. */
function shown(
  row: BoardRow,
  cards: readonly CardRow[],
  done: boolean,
  dropped: ReadonlyMap<string, number>,
): BoardCard[] {
  const doneLanes = new Set(lanesOf(row).flatMap((l) => (l.done ? [l.id] : [])))
  return cards
    .filter((c) => done || c.lane === null || !doneLanes.has(c.lane))
    .slice(0, MAX_CARDS)
    .map((c) => toCard(c, dropped.get(cardKey(c.repo, c.number))))
}

/** Every board as last read, from the tables; `done` adds the Done lane's cards. */
export async function readBoards(
  ctx: PluginContext,
  input: z.output<typeof boardsAction.input>,
): Promise<Boards> {
  const access = boardAccess((await readStored(ctx))?.view ?? emptyView())
  const state = await readBoardsState(ctx)
  const rows = await ctx.db.select().from(boardsTable).orderBy(asc(boardsTable.position))
  const cards = await ctx.db.select().from(boardCards).orderBy(asc(boardCards.position))
  const dropped = await droppedByCard(ctx)
  const boards = rows.slice(0, MAX_BOARDS).map((row): Board => ({
    repo: row.repo,
    lanes: lanesOf(row).slice(0, 20),
    cards: shown(
      row,
      cards.filter((c) => c.repo === row.repo),
      input.done,
      dropped,
    ),
    waitsOnOwner: row.waitsOnOwner,
    error: row.error,
  }))
  return { boards, access, checkedAt: state.at, error: state.error }
}

/**
 * One repository's board from the tables. With a milestone, its card alone and its issues, which
 * are read from GitHub (one page) and kept as the issues a move may name; with a card's number,
 * the same for that card, which is the way to the findings card's issues.
 */
export async function readBoard(
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof board.input>,
): Promise<BoardView> {
  const row = await boardRow(ctx, input.repo)
  if (row === null) {
    throw new ActionError(
      'unknown_repo',
      'That repository has no board as last read. github_boards lists the ones there are.',
      404,
    )
  }
  const cards = await cardRows(ctx, row.repo)
  const milestones = milestonesOfRow(row).map(({ number, code, title }) => ({
    number,
    code,
    title,
  }))
  const view = { repo: row.repo, lanes: lanesOf(row).slice(0, 20), milestones }
  if (input.milestone !== undefined && input.card !== undefined) {
    throw new ActionError('milestone_and_card', 'Give a milestone or a card, not both.', 422)
  }
  if (input.milestone === undefined && input.card === undefined) {
    return {
      ...view,
      cards: shown(row, cards, input.done, await droppedByCard(ctx)),
      issues: [],
      openIssues: 0,
      closedIssues: 0,
    }
  }
  // By its milestone, or by its own number: the findings card has no milestone.
  const card = cards.find((c) =>
    input.card === undefined ? c.milestone === input.milestone : c.number === input.card,
  )
  if (card === undefined) {
    throw input.card === undefined
      ? new ActionError(
          'unknown_milestone',
          'That milestone has no card on this board as last read.',
          404,
        )
      : new ActionError('unknown_card', 'That card is not on this board as last read.', 404)
  }
  const { issues, full } = await oneAtATime(http, () =>
    readCardIssues(ctx, http, row.repo, card.number),
  )
  const waiting = new Set(waitingOfRow(row))
  // Closed as not planned (#1317): listed apart, last, and counted nowhere.
  const dropped = issues.filter((i) => i.dropped)
  const open = issues.filter((i) => i.open && !i.dropped)
  const closed = issues.filter((i) => !i.open && !i.dropped)
  const counted = toCard(card, dropped.length)
  // A full page may not be all of them: the card's own summary counts the rest.
  return {
    ...view,
    cards: [counted],
    issues: [...open, ...closed, ...dropped].slice(0, MAX_ISSUES).map((i): BoardIssue => ({
      number: i.number,
      title: i.title,
      open: i.open,
      openedAt: i.openedAt,
      waitsOnOwner: waiting.has(i.number),
      bug: i.bug,
      updatedAt: i.updatedAt,
      ...(i.dropped ? { dropped: true } : {}),
    })),
    openIssues: full ? Math.max(open.length, counted.total - counted.closed) : open.length,
    closedIssues: full ? Math.max(closed.length, counted.closed) : closed.length,
  }
}

// --- Reading GitHub ------------------------------------------------------------------------

async function tokenOf(ctx: PluginContext): Promise<string> {
  return (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
}

/** The boards' cache rows (or one of them), for a client. */
async function boardCache(ctx: PluginContext, only?: string): Promise<Map<string, Cached>> {
  const rows = await ctx.db
    .select()
    .from(etags)
    .where(only === undefined ? like(etags.url, `${BOARD_CACHE} %`) : eq(etags.url, only))
  return new Map(rows.map((r) => [r.url, { etag: r.etag, body: r.body, at: r.updatedAt }]))
}

/** The statements that store what a client got: its new bodies. */
function freshWrites(ctx: PluginContext, client: GitHubClient): BatchItem<'sqlite'>[] {
  const at = ctx.now().toISOString()
  return [...client.use.fresh].map(([url, c]) =>
    ctx.db
      .insert(etags)
      .values({ url, etag: c.etag, body: c.body, createdAt: at, updatedAt: at })
      .onConflictDoUpdate({
        target: etags.url,
        set: { etag: c.etag, body: c.body, updatedAt: at },
      }),
  )
}

/** The statements that keep a card's issues as just read, in the card's order. */
function issueWrites(
  ctx: PluginContext,
  repo: string,
  card: number,
  issues: readonly StoredSubIssue[],
): BatchItem<'sqlite'>[] {
  const at = ctx.now().toISOString()
  return [
    ctx.db.delete(boardIssues).where(and(eq(boardIssues.repo, repo), eq(boardIssues.card, card))),
    ...issues.map((i, position) => {
      const row = {
        card,
        issueId: i.id,
        position,
        title: i.title,
        open: i.open,
        openedAt: i.openedAt,
        milestone: i.milestone,
        dropped: i.dropped,
        updatedAt: at,
      }
      return ctx.db
        .insert(boardIssues)
        .values({ repo, number: i.number, createdAt: at, ...row })
        .onConflictDoUpdate({ target: [boardIssues.repo, boardIssues.number], set: row })
    }),
  ]
}

/**
 * Reads a card's issues from GitHub (ETag) and keeps this repository's; answers those in the
 * card's order, and whether the page read was full. Another repository's sub-issue is left out:
 * a move or delete here names this repository's issue by its number (#20 of another repository
 * is not this one's #20).
 */
export async function readCardIssues(
  ctx: PluginContext,
  http: Fetch,
  repo: string,
  card: number,
): Promise<{ issues: StoredSubIssue[]; full: boolean }> {
  const token = await tokenOf(ctx)
  const key = `${BOARD_CACHE} ${subIssuesPath(repo, card)}`
  const client = gitHubClient(ctx, http, token, await boardCache(ctx, key), BOARD_CACHE)
  try {
    const read = await subIssuesOf(client, repo, card)
    const issues = read.filter((i) => inRepo(i.repositoryUrl, repo))
    await ctx.db.batch([
      storeCallsLeft(ctx, client.stats.callsLeft),
      ...issueWrites(ctx, repo, card, issues),
      ...freshWrites(ctx, client),
    ])
    return { issues, full: read.length >= 100 }
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const status = err instanceof GitHubError ? err.status : 0
    throw new ActionError('github_failed', plainError(err), status === 429 ? 429 : 503)
  }
}

interface ProjectRead {
  project: StoredProject
  lane: StoredField | null
  lanes: BoardLane[]
  /** Its items' repositories, then its cards', each once. */
  repos: string[]
  /** Its milestone cards in the Project's order. */
  cards: StoredCardItem[]
  waiting: StoredWaiting[]
}

function lanesOfField(field: StoredField | null): BoardLane[] {
  return (field?.options ?? []).slice(0, 20).map((o) => {
    const name = o.name.trim().toLowerCase()
    return { id: o.id, name: cut(o.name, 100), done: name === DONE, folded: FOLDED.has(name) }
  })
}

/** A Project's milestone cards in its order, at most CARD_PAGES pages. */
async function cardsOf(
  client: GitHubClient,
  account: string,
  project: number,
  label: string,
  lane: StoredField | null,
): Promise<StoredCardItem[]> {
  const cards: StoredCardItem[] = []
  let after: string | null = null
  for (let page = 0; page < CARD_PAGES; page++) {
    const got = await cardPageOf(client, account, project, label, lane, after)
    cards.push(...got.cards)
    if (got.next === null) break
    after = got.next
  }
  return cards
}

/** A Project's lanes, cards, repositories and the items that wait on the owner. */
async function readProject(
  client: GitHubClient,
  account: string,
  project: StoredProject,
  settings: Settings,
): Promise<ProjectRead> {
  const fields = await fieldsOf(client, account, project.number)
  const single = (name: string) =>
    fields.find((f) => f.type === 'single_select' && same(f.name, name)) ?? null
  const status = single('Status')
  const lane = single(settings.laneField) ?? status
  const itemRepos = await itemReposOf(client, account, project.number)
  const cards = await cardsOf(client, account, project.number, settings.cardLabel, lane)
  const start = settings.waitingStatus.trim().toLowerCase()
  const options =
    start === '' || status === null
      ? []
      : status.options
          .filter((o) => o.name.toLowerCase().startsWith(start) && !/["\\]/.test(o.name))
          .slice(0, MAX_WAITING)
  const waiting: StoredWaiting[] = []
  for (const o of options)
    waiting.push(...(await waitingOf(client, account, project.number, o.name)))
  const repos: string[] = []
  for (const r of [...itemRepos, ...cards.map((c) => c.repo)]) {
    if (!repos.some((x) => same(x, r))) repos.push(r)
  }
  return { project, lane, lanes: lanesOfField(lane), repos, cards, waiting }
}

/** The card rows of one board from its Project's cards; `position` counts across the Project. */
export function cardRowsOf(
  ctx: PluginContext,
  repo: string,
  cards: readonly StoredCardItem[],
  waiting: readonly { number: number; milestone: number | null }[],
  milestones: readonly StoredMilestone[],
): CardRow[] {
  const at = ctx.now().toISOString()
  const due = new Map(milestones.map((m) => [m.number, m.dueOn]))
  return cards
    .flatMap((c, position) => (same(c.repo, repo) ? [{ c, position }] : []))
    .slice(0, MAX_CARDS)
    .map(({ c, position }) => ({
      repo,
      number: c.number,
      position,
      item: c.item,
      itemNode: c.node,
      code: c.code,
      title: c.title,
      milestone: c.milestone,
      lane: c.lane,
      closed: c.closed,
      total: c.total,
      waitsOnOwner: waiting.some(
        (w) => w.number === c.number || (c.milestone !== null && w.milestone === c.milestone),
      ),
      dueOn: c.milestone === null ? null : (due.get(c.milestone) ?? null),
      createdAt: at,
      updatedAt: at,
    }))
}

/**
 * After a move: reads the cards of `row`'s Project again (ETags) and keeps them for each of its
 * boards, which keep what waits on the owner as last read. The caller holds the board's turn.
 */
export async function rereadCards(ctx: PluginContext, http: Fetch, row: BoardRow): Promise<void> {
  const token = await tokenOf(ctx)
  const account = (await readStored(ctx))?.view.account ?? null
  if (token === '' || account === null) return
  const settings = await readSettings(ctx)
  const client = gitHubClient(ctx, http, token, await boardCache(ctx), BOARD_CACHE)
  const lanes = lanesOf(row)
  const lane: StoredField | null =
    row.laneField === null
      ? null
      : { id: row.laneField, name: '', type: 'single_select', options: lanes }
  const cards = await cardsOf(client, account, row.project, settings.cardLabel, lane)
  const boards = (await ctx.db.select().from(boardsTable)).filter((b) => b.project === row.project)
  const writes: BatchItem<'sqlite'>[] = [storeCallsLeft(ctx, client.stats.callsLeft)]
  for (const b of boards) {
    const before = new Map((await cardRows(ctx, b.repo)).map((c) => [c.number, c.waitsOnOwner]))
    const rows = cardRowsOf(ctx, b.repo, cards, [], milestonesOfRow(b)).map((c) => ({
      ...c,
      waitsOnOwner: before.get(c.number) ?? false,
    }))
    writes.push(
      ctx.db.delete(boardCards).where(eq(boardCards.repo, b.repo)),
      ...(rows.length === 0 ? [] : [ctx.db.insert(boardCards).values(rows)]),
    )
  }
  await ctx.db.batch([...writes, ...freshWrites(ctx, client)] as Batch)
}

/** Reads every board from GitHub into the tables and sends github.boardsUpdated. */
export function readBoardsNow(ctx: PluginContext, http: Fetch): Promise<void> {
  // One read at a time: a second ask while one runs (or waits) joins it.
  const running = reading.get(http)
  if (running !== undefined) return running
  const read = oneAtATime(http, () => readAll(ctx, http)).finally(() => {
    reading.delete(http)
  })
  reading.set(http, read)
  return read
}

/**
 * Reads every board again after a board word changed: a read already under way took the old
 * words when it started, so it is waited out, not joined, and a fresh one runs.
 */
export async function rereadBoards(ctx: PluginContext, http: Fetch): Promise<void> {
  await reading.get(http)?.catch(() => undefined)
  await readBoardsNow(ctx, http)
}

async function readAll(ctx: PluginContext, http: Fetch): Promise<void> {
  const token = await tokenOf(ctx)
  const view = (await readStored(ctx))?.view
  if (token === '' || view === undefined || view.account === null) return
  if (boardAccess(view) !== 'ready') return
  const started = performance.now()
  const at = ctx.now().toISOString()
  const settings = await readSettings(ctx)
  const before = await ctx.db.select().from(boardsTable).orderBy(asc(boardsTable.position))
  const client = gitHubClient(ctx, http, token, await boardCache(ctx), BOARD_CACHE)
  const ms = () => Math.round(performance.now() - started)
  try {
    const account = view.account
    const projects = (await projectsOf(client, account)).slice(0, MAX_PROJECTS)
    const reads: (ProjectRead | { project: StoredProject; error: string })[] = []
    for (const project of projects) {
      try {
        reads.push(await readProject(client, account, project, settings))
      } catch (err) {
        if (ctx.signal.aborted || (err instanceof GitHubError && err.status === 401)) throw err
        reads.push({ project, error: plainError(err) })
      }
    }

    // A failed Project keeps its boards as last read, marked with why.
    const kept = reads.flatMap((r) =>
      'error' in r
        ? before
            .filter((b) => b.project === r.project.number)
            .map((b) => ({ ...b, error: r.error }))
        : [],
    )
    // Each repository is one board: on the first Project with its cards, else the first with it.
    const owner = new Map<string, number>(kept.map((b) => [b.repo.toLowerCase(), -1]))
    reads.forEach((r, i) => {
      if ('error' in r) return
      for (const c of r.cards)
        if (!owner.has(c.repo.toLowerCase())) owner.set(c.repo.toLowerCase(), i)
    })
    reads.forEach((r, i) => {
      if ('error' in r) return
      for (const repo of r.repos)
        if (!owner.has(repo.toLowerCase())) owner.set(repo.toLowerCase(), i)
    })
    const found = reads
      .flatMap((r, i) =>
        'error' in r
          ? []
          : r.repos
              .filter((repo) => owner.get(repo.toLowerCase()) === i)
              .map((repo) => ({ repo, read: r })),
      )
      .slice(0, Math.max(0, MAX_BOARDS - kept.length))

    const milestones = await eachLimited(found, AT_ONCE, async ({ repo }) => {
      try {
        return { list: await milestonesOf(client, repo), error: null }
      } catch (err) {
        if (ctx.signal.aborted || (err instanceof GitHubError && err.status === 401)) throw err
        const old = before.find((b) => b.repo === repo)
        return { list: old === undefined ? [] : milestonesOfRow(old), error: plainError(err) }
      }
    })

    const rows: BoardRow[] = []
    const cards: CardRow[] = []
    found.forEach(({ repo, read }, i) => {
      const got = milestones[i] ?? { list: [], error: null }
      const waiting = read.waiting.filter((w) => same(w.repo, repo))
      const mine = cardRowsOf(ctx, repo, read.cards, waiting, got.list)
      cards.push(...mine)
      rows.push({
        repo,
        position: 0,
        project: read.project.number,
        projectNode: read.project.node,
        laneField: read.lane?.id ?? null,
        lanes: JSON.stringify(read.lanes),
        milestones: JSON.stringify(got.list),
        waiting: JSON.stringify([...new Set(waiting.map((w) => w.number))]),
        waitsOnOwner: waiting.length > 0 || mine.some((c) => c.waitsOnOwner),
        error: got.error,
        createdAt: at,
        updatedAt: at,
      })
    })
    // The boards in the Projects' order, a failed Project's where they were.
    const order = reads.flatMap((r) =>
      'error' in r
        ? kept.filter((b) => b.project === r.project.number)
        : rows.filter((b) => b.project === r.project.number),
    )
    order.forEach((b, position) => {
      b.position = position
    })

    const keptRepos = kept.map((b) => b.repo)
    const allRepos = order.map((b) => b.repo)
    // The board read keeps its own cache rows: those it asked for, and each card's issues.
    const keepKeys = [
      ...client.use.used,
      ...cards.map((c) => `${BOARD_CACHE} ${subIssuesPath(c.repo, c.number)}`),
      ...(await ctx.db.select().from(boardCards))
        .filter((c) => keptRepos.includes(c.repo))
        .map((c) => `${BOARD_CACHE} ${subIssuesPath(c.repo, c.number)}`),
    ]
    const writes: BatchItem<'sqlite'>[] = [
      ctx.db.delete(boardsTable).where(notInArray(boardsTable.repo, allRepos)),
      ...order.map((b) =>
        ctx.db
          .insert(boardsTable)
          .values(b)
          .onConflictDoUpdate({
            target: boardsTable.repo,
            set: {
              position: b.position,
              project: b.project,
              projectNode: b.projectNode,
              laneField: b.laneField,
              lanes: b.lanes,
              milestones: b.milestones,
              waiting: b.waiting,
              waitsOnOwner: b.waitsOnOwner,
              error: b.error,
              updatedAt: at,
            },
          }),
      ),
      // Every card goes but a failed Project's, and the new ones come in, a board at a time.
      ctx.db.delete(boardCards).where(notInArray(boardCards.repo, keptRepos)),
      ...rows.flatMap((b) => {
        const mine = cards.filter((c) => c.repo === b.repo)
        return mine.length === 0 ? [] : [ctx.db.insert(boardCards).values(mine)]
      }),
      ctx.db.delete(boardIssues).where(notInArray(boardIssues.repo, allRepos)),
      // A repository's issue summaries go with its board (#1308).
      ctx.db.delete(summaries).where(notInArray(summaries.repo, allRepos)),
      ...rows.map((b) =>
        ctx.db.delete(boardIssues).where(
          and(
            eq(boardIssues.repo, b.repo),
            notInArray(
              boardIssues.card,
              cards.filter((c) => c.repo === b.repo).map((c) => c.number),
            ),
          ),
        ),
      ),
      ...freshWrites(ctx, client),
      ctx.db
        .delete(etags)
        .where(and(like(etags.url, `${BOARD_CACHE} %`), notInArray(etags.url, keepKeys))),
      storeBoardsRead(ctx, { at, error: null, callsLeft: client.stats.callsLeft }),
    ]
    await ctx.db.batch(writes as Batch)
    ctx.emit(boardsUpdated, { boards: order.length, at })
    ctx.log.info(
      {
        projects: projects.length,
        boards: order.length,
        cards: cards.length,
        failed: reads.filter((r) => 'error' in r).length,
        calls: client.stats.calls,
        notModified: client.stats.notModified,
        callsLeft: client.stats.callsLeft,
        ms: ms(),
      },
      'GitHub boards read',
    )
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const state = await readBoardsState(ctx)
    await ctx.db.batch([
      storeBoardsRead(ctx, {
        at: state.at,
        error: plainError(err),
        callsLeft: client.stats.callsLeft,
      }),
    ])
    ctx.emit(boardsUpdated, { boards: before.length, at })
    ctx.log.warn(
      {
        http: err instanceof GitHubError ? err.status : null,
        code: err instanceof GitHubError ? err.code : errorCode(err),
        kind: err instanceof Error ? err.name : typeof err,
        calls: client.stats.calls,
        ms: ms(),
      },
      'GitHub boards read failed',
    )
  }
}

/**
 * The boards' repository short names (the part after the slash, lower case, each once), as hints
 * for routing a message (ADR-0063 decision 2). From the tables: no network, no AI.
 */
export const boardTerms: PortalTerms = async (ctx) => {
  const rows = await ctx.db
    .select({ repo: boardsTable.repo })
    .from(boardsTable)
    .orderBy(asc(boardsTable.position))
  const names = rows.map((r) => (r.repo.split('/')[1] ?? '').toLowerCase())
  return [...new Set(names.filter((n) => n !== ''))]
}
