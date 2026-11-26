// The GitHub body's Board view (#1246, #1247; docs/design/v1-screens.md section 9): a tab for every
// repo with a board on the owner's GitHub Projects, and under it the console's own split. The rail
// lists the milestones by lane, in the board's order, which is the build order; the pane shows the
// picked milestone with its issues. ↑ ↓ (or j k) pick a row and the pane follows at once; → goes
// to the pane's issues and ← back to the rail; Home and End jump to the ends; 1–9 switch repos; o
// opens the picked milestone or issue on GitHub. Shift+↑ ↓ moves the picked row (moves.ts), as do
// the pane's buttons and a native drag (#1248): a move shows at once, goes back with one red line
// when it fails, and moves (drags too) are off while one is out. The keys stay out of a field, and Escape is the frame's. Colour
// carries state only: amber for what waits on the owner, red for a failure and a milestone past
// its due day, violet for the pick; nothing green and no gold on the board.
import { NOT_SET_UP } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useAction, useQuery } from '@silas/sdk/react'
import {
  Button,
  Num,
  panelId,
  ProgressBar,
  tabId,
  Tabs,
  useRememberedTab,
  useWidgetPage,
  WidgetKeepContext,
  type TabItem,
} from '@silas/ui'
import {
  useContext,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import {
  board as boardAction,
  boards,
  boardsUpdated,
  cardUrl,
  issueUrl,
  moveCard,
  moveIssue,
  type Board,
  type BoardCard,
  type BoardIssue,
  type BoardLane,
  type Boards,
} from '../contract.ts'
import {
  age,
  BAD,
  cap,
  ellipsis,
  ErrorLine,
  hairline,
  list,
  muted,
  number,
  openOnGitHub,
  out,
  PICK,
  quiet,
  StateLine,
  typing,
  WARN,
  type Formats,
} from './shared.tsx'
import {
  cardToLane,
  issueToMilestone,
  movable,
  placeCard,
  placeIssue,
  stepCard,
  stepIssue,
  type CardPlan,
  type IssuePlan,
} from './moves.ts'
import { NEED_WORDS, TokenSetup } from './setup.tsx'

/** Where the repo looked at last is kept (the rail key opens the board on it). */
export const REPO_KEY = 'silas.github.repo'

/** The key a lane of cards without one is grouped under: no lane's id is empty. */
const NO_LANE = ''

/** A lane of the rail: one of the board's lanes, or the cards with none ("No lane"). */
export interface Group {
  key: string
  lane: BoardLane | null
  name: string
  cards: BoardCard[]
}

/** The findings card: open bugs with no milestone, the one card that isn't a milestone. */
export const isFindings = (card: BoardCard): boolean => card.milestone === null

/** The board's cards by lane, in the field's order, the cards with no lane last. */
export function groupsOf(board: Pick<Board, 'lanes' | 'cards'>): Group[] {
  const known = new Set(board.lanes.map((l) => l.id))
  const groups: Group[] = board.lanes.map((lane) => ({
    key: lane.id,
    lane,
    name: lane.name,
    cards: board.cards.filter((c) => c.lane === lane.id),
  }))
  const loose = board.cards.filter((c) => c.lane === null || !known.has(c.lane))
  if (loose.length > 0) groups.push({ key: NO_LANE, lane: null, name: 'No lane', cards: loose })
  return groups
}

/** The group a card is in. */
export const groupOf = (groups: readonly Group[], card: number): Group | undefined =>
  groups.find((g) => g.cards.some((c) => c.number === card))

/** "Everyday 1 of 7": a milestone's place among its lane's milestones. */
export function placeOf(group: Group, card: BoardCard): string {
  const milestones = group.cards.filter((c) => !isFindings(c))
  const at = milestones.findIndex((c) => c.number === card.number)
  return at < 0 ? group.name : `${group.name} ${String(at + 1)} of ${String(milestones.length)}`
}

/** Past its due day and not done. */
export const pastDue = (card: BoardCard, group: Group | undefined, now: number): boolean =>
  card.dueOn !== null && group?.lane?.done !== true && Date.parse(card.dueOn) < now

/** A repo's name on its tab: the short name when it is the token's account's. */
const repoLabel = (repo: string, account: string | null) =>
  account !== null && repo.startsWith(`${account}/`) ? repo.slice(account.length + 1) : repo

/**
 * A repo's tab: its name, cut at TAB_MOST with the whole name on hover. A tab keeps its words on
 * one line, and a name can run to 100 characters: uncut, it would be wider than the pane.
 */
const TAB_MOST = 240
const tabWord = (repo: string, account: string | null) => (
  <span
    title={repo}
    style={{
      display: 'inline-block',
      maxWidth: TAB_MOST,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      verticalAlign: 'bottom',
    }}
  >
    {repoLabel(repo, account)}
  </span>
)

/** What is picked on one repo's board, and where the keys are: the rail or the pane's issues. */
interface Picked {
  card: number | null
  issue: number | null
  zone: 'rail' | 'issues'
}
const NOTHING: Picked = { card: null, issue: null, zone: 'rail' }

/** Scrolls a row into view, where the window can. */
function reveal(selector: string): void {
  try {
    document.querySelector(selector)?.scrollIntoView({ block: 'nearest' })
  } catch {
    // No scrolling here (a test's DOM): the row is picked all the same.
  }
}

const plain: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  minWidth: 0,
}
/** A picked row: a lighter surface, and the violet edge while the keys are on its side. */
const pickedRow = (picked: boolean, active: boolean): CSSProperties =>
  picked
    ? {
        background: 'var(--wb-control-bg)',
        boxShadow: active ? `inset 2px 0 0 ${PICK}` : 'none',
      }
    : {}

/** Which half of a row a drag is over: it lands above or below that row. */
type Edge = 'above' | 'below'

/** Where a drop would land: a spot (`card:12`, `lane:L1`, `issue:7`) and its edge. */
interface Marker {
  spot: string
  edge: Edge | 'into'
}

/** The drag's state and handlers, from the board to its rows. */
interface Dnd {
  /** Whether a row may be dragged now: not while a move is out. */
  can: boolean
  marker: Marker | null
  start: (kind: 'card' | 'issue', n: number) => void
  end: () => void
  overCard: (e: DragEvent<HTMLElement>, card: BoardCard) => void
  dropCard: (e: DragEvent<HTMLElement>, card: BoardCard) => void
  overLane: (e: DragEvent<HTMLElement>, group: Group) => void
  dropLane: (e: DragEvent<HTMLElement>, group: Group) => void
  overIssue: (e: DragEvent<HTMLElement>, issue: BoardIssue) => void
  dropIssue: (e: DragEvent<HTMLElement>, issue: BoardIssue) => void
  leave: (spot: string) => void
}

/** The half of the row the pointer is over. */
function edgeOf(e: DragEvent<HTMLElement>): Edge {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientY < r.top + r.height / 2 ? 'above' : 'below'
}

/** The drop marker on a spot: the selection's violet as a line above or below, or round it. */
function markerStyle(marker: Marker | null, spot: string): CSSProperties {
  if (marker?.spot !== spot) return {}
  if (marker.edge === 'into')
    return { outline: `1px solid ${PICK}`, outlineOffset: -1, borderRadius: 4 }
  return { boxShadow: `inset 0 ${marker.edge === 'above' ? '2px' : '-2px'} 0 ${PICK}` }
}

/** What a row needs to be dragged and to take a drop. */
function dragProps(
  dnd: Dnd,
  kind: 'card' | 'issue',
  n: number,
  draggable: boolean,
): HTMLAttributes<HTMLElement> & { draggable: boolean } {
  const can = draggable && dnd.can
  return {
    draggable: can,
    ...(can
      ? {
          onDragStart: (e: DragEvent<HTMLElement>) => {
            e.dataTransfer.setData('text/plain', `${kind}:${String(n)}`)
            e.dataTransfer.effectAllowed = 'move'
            dnd.start(kind, n)
          },
          onDragEnd: dnd.end,
        }
      : {}),
  }
}

export interface BoardBodyProps {
  data: Boards | undefined
  error: CoreError | null
  /** The token's account, so a tab can say a repo's short name. */
  account: string | null
  now: number
  formats: Formats
  /** The owner's "Look again": reads every board from GitHub again now. */
  look: { again: () => void; pending: boolean; error: CoreError | null }
}

/** The Board view: its states, the repo tabs, and the picked repo's board. */
export function BoardBody({ data, error, account, now, formats, look }: BoardBodyProps) {
  const ids = useId()
  const repos = data?.boards.map((b) => b.repo) ?? []
  const [repo, setRepo] = useRememberedTab(REPO_KEY, repos, repos[0] ?? '')
  const [picks, setPicks] = useState<Record<string, Picked>>({})
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const shown = data?.boards.find((b) => b.repo === repo)

  if (data === undefined) {
    // No token stored: the steps that store one (#1244).
    if (error?.code === NOT_SET_UP) return <TokenSetup need="token" words={error.message} />
    if (error !== null) return <ErrorLine error={error} />
    return <p style={muted}>Reading the boards…</p>
  }
  if (data.access === 'unknown') return <p style={muted}>Reading the boards…</p>
  if (data.access === 'needs-classic' || data.access === 'needs-project') {
    return <TokenSetup need={data.access} words={NEED_WORDS[data.access]} />
  }
  // One red line: the owner's Look again's failure, else the last read's.
  const failed = look.error?.message ?? data.error
  const tabs: TabItem[] = data.boards.map((b, i) => ({
    id: b.repo,
    parts: [{ word: tabWord(b.repo, account), mark: b.waitsOnOwner }],
    label: b.waitsOnOwner ? `${b.repo}, waits on you` : b.repo,
    ...(i < 9 ? { hint: String(i + 1) } : {}),
  }))
  return (
    <div data-gh-board="" style={{ display: 'grid', gap: 10, minWidth: 0 }}>
      {failed !== null && <LookAgainLine words={failed} look={look} />}
      {data.boards.length === 0 ? (
        <div style={{ display: 'grid', gap: 4 }} data-empty="">
          <p style={{ margin: 0, fontSize: 13 }}>No boards yet.</p>
          <p style={muted}>
            A repo shows here once one of your GitHub Projects has its milestone cards.
          </p>
        </div>
      ) : (
        <>
          <Tabs items={tabs} tab={repo} onTab={setRepo} label="Repos" ids={ids} />
          {shown !== undefined && (
            <div role="tabpanel" id={panelId(ids, repo)} aria-labelledby={tabId(ids, repo)}>
              <RepoBoard
                key={shown.repo}
                board={shown}
                repos={repos}
                onRepo={setRepo}
                picked={picks[shown.repo] ?? NOTHING}
                onPicked={(p) => {
                  setPicks({ ...picks, [shown.repo]: p })
                }}
                folds={folds}
                onFolds={setFolds}
                now={now}
                formats={formats}
                look={look}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A failed read: one red line, and Look again. */
function LookAgainLine({ words, look }: { words: string; look: BoardBodyProps['look'] }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
      <StateLine tone="bad">{words}</StateLine>
      <Button style={quiet} disabled={look.pending} onClick={look.again}>
        Look again
      </Button>
    </div>
  )
}

/** Whether a lane starts folded, and whether the owner folded or opened it since. */
const foldKey = (repo: string, group: string) => `${repo}\n${group}`

/** What the pane offers to move the picked milestone: up, down, and a button per lane. */
export interface CardMoves {
  up: CardPlan | null
  down: CardPlan | null
  lanes: { key: string; name: string; current: boolean; plan: CardPlan | null }[]
}

/** What the pane offers to move the picked issue: up, down, and the open milestones. */
export interface IssueMoves {
  up: IssuePlan | null
  down: IssuePlan | null
  to: { number: number; label: string }[]
}

/**
 * A milestone's code in the text face, so its O never reads as a zero; tabular figures keep the
 * rail's column even. Issue numbers and counts stay in the number face.
 */
const codeFace: CSSProperties = {
  fontFamily: 'var(--wb-font-ui)',
  fontVariantNumeric: 'tabular-nums',
}

/** A card's code, or its number: what a failed move names. */
const cardName = (cards: readonly BoardCard[], n: number) =>
  cards.find((c) => c.number === n)?.code ?? `#${String(n)}`

/** A milestone's name in a list: "O12 Gizmo console". */
const milestoneLabel = (m: { code: string | null; title: string }) =>
  m.code === null ? m.title : `${m.code} ${m.title}`

function RepoBoard(props: {
  board: Board
  repos: readonly string[]
  onRepo: (repo: string) => void
  picked: Picked
  onPicked: (p: Picked) => void
  folds: Record<string, boolean>
  onFolds: (f: Record<string, boolean>) => void
  now: number
  formats: Formats
  look: BoardBodyProps['look']
}) {
  const { picked, folds, now, formats } = props
  const repo = props.board.repo
  // Kept open as the Full body (760 wide), and in the grown console, the rail is wider than in
  // the pane.
  const kept = useContext(WidgetKeepContext)?.kept === true
  const { page } = useWidgetPage()
  const roomy = kept || page
  // A move shows at once: the order planned for it, until the read after it lands or it fails.
  const [cardsOver, setCardsOver] = useState<BoardCard[] | null>(null)
  const [issuesOver, setIssuesOver] = useState<{ card: number; open: BoardIssue[] } | null>(null)
  const [movingRow, setMovingRow] = useState<{ kind: 'card' | 'issue'; number: number } | null>(
    null,
  )
  const [failure, setFailure] = useState<string | null>(null)
  const [dragging, setDragging] = useState<{ kind: 'card' | 'issue'; number: number } | null>(null)
  const [marker, setMarker] = useState<Marker | null>(null)
  const moveC = useAction(moveCard, { invalidates: [boards, boardAction] })
  const moveI = useAction(moveIssue, { invalidates: [boards, boardAction] })
  const moving = moveC.isPending || moveI.isPending
  const board = cardsOver === null ? props.board : { ...props.board, cards: cardsOver }
  const groups = groupsOf(board)
  const folded = (g: Group) => folds[foldKey(repo, g.key)] ?? g.lane?.folded ?? false
  const visible = groups.filter((g) => !folded(g)).flatMap((g) => g.cards)
  // The pick, else the first milestone in sight, else the first card in sight.
  const firstCard = (visible.find((c) => !isFindings(c)) ?? visible[0])?.number ?? null
  const cardNo =
    picked.card !== null && board.cards.some((c) => c.number === picked.card)
      ? picked.card
      : firstCard
  const card = board.cards.find((c) => c.number === cardNo)
  const milestone = card?.milestone ?? null
  const findings = card !== undefined && isFindings(card)
  // The pane reads a card's issues by the card's number: a milestone's, and the findings card's,
  // which has no milestone. Never `milestone` and `card` together.
  const issuesQ = useQuery(boardAction, cardNo === null ? { repo } : { repo, card: cardNo }, {
    refreshOn: [boardsUpdated],
    enabled: cardNo !== null,
  })
  const issues = cardNo === null ? undefined : issuesQ.data
  const open =
    issuesOver !== null && issuesOver.card === cardNo
      ? issuesOver.open
      : (issues?.issues.filter((i) => i.open) ?? [])
  const closed = issues?.issues.filter((i) => !i.open) ?? []
  const issueNo =
    picked.issue !== null && open.some((i) => i.number === picked.issue) ? picked.issue : null
  const zone = picked.zone === 'issues' && issueNo !== null ? 'issues' : 'rail'

  const pickCard = (n: number | null) => {
    props.onPicked({ card: n, issue: null, zone: 'rail' })
    if (n !== null) reveal(`[data-card="${String(n)}"]`)
  }
  const pickIssue = (n: number | null) => {
    props.onPicked({ card: cardNo, issue: n, zone: n === null ? 'rail' : 'issues' })
    if (n !== null) reveal(`[data-issue="${String(n)}"]`)
  }

  /** Sends a card's move; one at a time. A lane folded shut opens to show the card it took. */
  const runCard = (plan: CardPlan | null) => {
    if (plan === null || moving) return
    setFailure(null)
    // The pick shown by default is the first milestone in sight: pin it, so it stays put.
    if (picked.card === null && cardNo !== null) props.onPicked({ ...picked, card: cardNo })
    setCardsOver(plan.cards)
    setMovingRow({ kind: 'card', number: plan.input.card })
    const to = groups.find((g) => g.key === plan.to)
    if (to !== undefined && folded(to)) props.onFolds({ ...folds, [foldKey(repo, to.key)]: false })
    moveC.mutate(plan.input, {
      onSuccess: () => {
        setCardsOver(null)
        setMovingRow(null)
      },
      onError: (err) => {
        setCardsOver(null)
        setMovingRow(null)
        setFailure(`${cardName(props.board.cards, plan.input.card)} didn't move: ${err.message}`)
      },
    })
    reveal(`[data-card="${String(plan.input.card)}"]`)
  }
  /** Sends an issue's move; one at a time. */
  const runIssue = (plan: IssuePlan | null) => {
    if (plan === null || moving || cardNo === null) return
    setFailure(null)
    setIssuesOver({ card: cardNo, open: plan.issues })
    setMovingRow({ kind: 'issue', number: plan.input.issue })
    moveI.mutate(plan.input, {
      onSuccess: () => {
        setIssuesOver(null)
        setMovingRow(null)
      },
      onError: (err) => {
        setIssuesOver(null)
        setMovingRow(null)
        setFailure(`#${String(plan.input.issue)} didn't move: ${err.message}`)
      },
    })
  }

  const cardMoves: CardMoves | null =
    card === undefined || !movable(groups, card)
      ? null
      : {
          up: stepCard(repo, board.cards, groups, card.number, -1),
          down: stepCard(repo, board.cards, groups, card.number, 1),
          lanes: groups
            .filter((g) => g.lane !== null && !g.lane.done)
            .map((g) => ({
              key: g.key,
              name: g.name,
              current: g.cards.some((c) => c.number === card.number),
              plan: cardToLane(repo, board.cards, groups, card.number, g.key),
            })),
        }
  const issueMoves: IssueMoves | null =
    issueNo === null
      ? null
      : {
          // The findings card's bugs have no order of their own: they only move to a milestone.
          up: findings ? null : stepIssue(repo, open, issueNo, -1),
          down: findings ? null : stepIssue(repo, open, issueNo, 1),
          to: (issues?.milestones ?? [])
            .filter((m) => m.number !== milestone)
            .map((m) => ({ number: m.number, label: milestoneLabel(m) })),
        }

  // Drag (#1248): a milestone within its lane or onto another lane's heading, an issue within the
  // list or onto a milestone in the rail. Each target plans the move it would make; a spot with no
  // move takes no drop, so a drop elsewhere, or Escape, does nothing.
  const cardDrop = (target: BoardCard, edge: Edge): CardPlan | null => {
    if (dragging?.kind !== 'card') return null
    const g = groupOf(groups, target.number)
    if (g === undefined || groupOf(groups, dragging.number)?.key !== g.key) return null
    const at = g.cards.findIndex((c) => c.number === target.number)
    const after = edge === 'below' ? target.number : (g.cards[at - 1]?.number ?? null)
    return placeCard(repo, board.cards, groups, dragging.number, g.key, after)
  }
  const issueOnto = (target: BoardCard): IssuePlan | null => {
    const to = target.milestone
    if (dragging?.kind !== 'issue' || to === null || to === milestone) return null
    if (!(issues?.milestones ?? []).some((m) => m.number === to)) return null
    return issueToMilestone(repo, open, dragging.number, to, milestone)
  }
  const laneDrop = (g: Group): CardPlan | null =>
    dragging?.kind === 'card' ? cardToLane(repo, board.cards, groups, dragging.number, g.key) : null
  const issueDrop = (target: BoardIssue, edge: Edge): IssuePlan | null => {
    if (dragging?.kind !== 'issue' || findings) return null
    const at = open.findIndex((i) => i.number === target.number)
    const after = edge === 'below' ? target.number : (open[at - 1]?.number ?? null)
    return placeIssue(repo, open, dragging.number, after)
  }
  /** Over a spot: it takes the drop when it plans a move, and shows where it lands. */
  const over = (e: DragEvent<HTMLElement>, spot: string, edge: Edge | 'into', plan: unknown) => {
    if (plan === null) {
      if (marker?.spot === spot) setMarker(null)
      return
    }
    e.preventDefault()
    if (marker?.spot !== spot || marker.edge !== edge) setMarker({ spot, edge })
  }
  const dropped = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setDragging(null)
    setMarker(null)
  }
  const dnd: Dnd = {
    can: !moving,
    marker,
    start: (kind, n) => {
      setDragging({ kind, number: n })
    },
    end: () => {
      setDragging(null)
      setMarker(null)
    },
    overCard: (e, c) => {
      const edge = edgeOf(e)
      const plan = dragging?.kind === 'issue' ? issueOnto(c) : cardDrop(c, edge)
      over(e, `card:${String(c.number)}`, dragging?.kind === 'issue' ? 'into' : edge, plan)
    },
    dropCard: (e, c) => {
      const issuePlan = issueOnto(c)
      const cardPlan = cardDrop(c, edgeOf(e))
      dropped(e)
      if (issuePlan !== null) runIssue(issuePlan)
      else runCard(cardPlan)
    },
    overLane: (e, g) => {
      over(e, `lane:${g.key}`, 'into', laneDrop(g))
    },
    dropLane: (e, g) => {
      const plan = laneDrop(g)
      dropped(e)
      runCard(plan)
    },
    overIssue: (e, i) => {
      const edge = edgeOf(e)
      over(e, `issue:${String(i.number)}`, edge, issueDrop(i, edge))
    },
    dropIssue: (e, i) => {
      const plan = issueDrop(i, edgeOf(e))
      dropped(e)
      runIssue(plan)
    },
    leave: (spot) => {
      if (marker?.spot === spot) setMarker(null)
    },
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return
    const key = e.key
    const digit = /^[1-9]$/.test(key) ? Number(key) : null
    if (digit !== null) {
      const to = props.repos[digit - 1]
      if (to === undefined) return
      e.preventDefault()
      props.onRepo(to)
      return
    }
    if (e.shiftKey) {
      // Shift+↑ ↓ moves the picked row: the issue while the keys are on the issues.
      if (key !== 'ArrowUp' && key !== 'ArrowDown') return
      e.preventDefault()
      const upward = key === 'ArrowUp'
      if (zone === 'issues') runIssue((upward ? issueMoves?.up : issueMoves?.down) ?? null)
      else runCard((upward ? cardMoves?.up : cardMoves?.down) ?? null)
      return
    }
    const down = key === 'ArrowDown' || key === 'j'
    const up = key === 'ArrowUp' || key === 'k'
    if (zone === 'issues' && issueNo !== null) {
      const at = open.findIndex((i) => i.number === issueNo)
      const to =
        down || up
          ? open[Math.min(open.length - 1, Math.max(0, at + (down ? 1 : -1)))]
          : key === 'Home'
            ? open[0]
            : key === 'End'
              ? open[open.length - 1]
              : undefined
      if (to !== undefined) {
        e.preventDefault()
        pickIssue(to.number)
      } else if (key === 'ArrowLeft') {
        e.preventDefault()
        props.onPicked({ card: cardNo, issue: issueNo, zone: 'rail' })
        reveal(`[data-card="${String(cardNo)}"]`)
      } else if (key === 'o') {
        e.preventDefault()
        openOnGitHub(issueUrl(repo, issueNo))
      }
      return
    }
    const at = visible.findIndex((c) => c.number === cardNo)
    const to =
      down || up
        ? visible[at < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, at + (down ? 1 : -1)))]
        : key === 'Home'
          ? visible[0]
          : key === 'End'
            ? visible[visible.length - 1]
            : undefined
    if (to !== undefined) {
      e.preventDefault()
      pickCard(to.number)
    } else if (key === 'ArrowRight' && open.length > 0) {
      e.preventDefault()
      const kept = picked.issue !== null && open.some((i) => i.number === picked.issue)
      pickIssue(kept ? picked.issue : (open[0]?.number ?? null))
    } else if (key === 'o' && card !== undefined) {
      e.preventDefault()
      openOnGitHub(cardUrl(repo, card))
    }
  }
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })

  return (
    <div style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      {props.board.error !== null && <LookAgainLine words={props.board.error} look={props.look} />}
      {failure !== null && (
        <div data-move-failed="">
          <StateLine tone="bad">{failure}</StateLine>
        </div>
      )}
      {board.cards.length === 0 ? (
        <p style={{ ...muted, fontSize: 13 }} data-empty="">
          This board has no milestone cards yet
        </p>
      ) : (
        <div
          aria-busy={moving}
          style={{
            display: 'grid',
            // Kept open as the Full body, and grown, the rail takes more of the width: names are
            // cut later.
            gridTemplateColumns: `minmax(0, ${roomy ? '300px' : '236px'}) minmax(0, 1fr)`,
            minWidth: 0,
            borderTop: hairline,
          }}
        >
          <Rail
            groups={groups}
            folded={folded}
            onFold={(g) => {
              props.onFolds({ ...folds, [foldKey(repo, g.key)]: !folded(g) })
            }}
            picked={cardNo}
            active={zone === 'rail'}
            onPick={pickCard}
            moving={movingRow?.kind === 'card' ? movingRow.number : null}
            dnd={dnd}
            now={now}
          />
          {card === undefined ? (
            <div />
          ) : (
            <Pane
              repo={repo}
              card={card}
              group={groupOf(groups, card.number)}
              open={open}
              closed={closed}
              more={(issues?.openIssues ?? 0) - (issues?.issues.filter((i) => i.open).length ?? 0)}
              closedIssues={issues?.closedIssues ?? 0}
              pending={issuesQ.isPending}
              error={issuesQ.error}
              picked={issueNo}
              active={zone === 'issues'}
              onPick={pickIssue}
              cardMoves={cardMoves}
              issueMoves={issueMoves}
              busy={moving}
              moving={movingRow?.kind === 'issue' ? movingRow.number : null}
              dnd={dnd}
              onCard={runCard}
              onIssue={runIssue}
              onIssueTo={(to) => {
                if (issueNo !== null) {
                  runIssue(issueToMilestone(repo, open, issueNo, to, milestone))
                }
              }}
              now={now}
              formats={formats}
            />
          )}
        </div>
      )}
      <p style={{ ...muted, fontSize: 11 }} data-keys="">
        ↑↓ pick · ⇧↑↓ move · drag · → issues · 1–9 repo · o GitHub
      </p>
    </div>
  )
}

/** The rail: each lane's heading with its count, then its milestones, a fold for each lane. */
function Rail(props: {
  groups: readonly Group[]
  folded: (g: Group) => boolean
  onFold: (g: Group) => void
  picked: number | null
  active: boolean
  onPick: (n: number) => void
  /** The card whose move is out: dimmed until it lands. */
  moving: number | null
  dnd: Dnd
  now: number
}) {
  const { dnd } = props
  return (
    <nav
      aria-label="Milestones"
      style={{ borderRight: hairline, padding: '6px 8px 6px 0', minWidth: 0 }}
    >
      {props.groups.map((g) => {
        const shut = props.folded(g)
        const count = g.cards.filter((c) => !isFindings(c)).length
        const spot = `lane:${g.key}`
        return (
          <section key={g.key} aria-label={g.name} data-lane={g.key} style={{ minWidth: 0 }}>
            <button
              type="button"
              aria-expanded={!shut}
              onClick={() => {
                props.onFold(g)
              }}
              onDragOver={(e) => {
                dnd.overLane(e, g)
              }}
              onDragLeave={() => {
                dnd.leave(spot)
              }}
              onDrop={(e) => {
                dnd.dropLane(e, g)
              }}
              data-drop={dnd.marker?.spot === spot ? dnd.marker.edge : undefined}
              style={{
                ...plain,
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto 12px',
                alignItems: 'baseline',
                columnGap: 6,
                width: '100%',
                padding: '9px 8px 5px 10px',
                ...markerStyle(dnd.marker, spot),
              }}
            >
              <span style={{ ...cap, ...ellipsis }} title={g.name}>
                {g.name}
              </span>
              <span style={{ ...number, fontSize: 11, color: 'var(--wb-text-muted)' }}>
                {count}
              </span>
              <span aria-hidden style={{ fontSize: 10, color: 'var(--wb-text-muted)' }}>
                {shut ? '▸' : '▾'}
              </span>
            </button>
            {!shut && (
              <ul style={list}>
                {g.cards.map((c) => (
                  <RailRow
                    key={c.number}
                    card={c}
                    late={pastDue(c, g, props.now)}
                    picked={c.number === props.picked}
                    active={props.active}
                    dim={c.number === props.moving}
                    draggable={movable(props.groups, c)}
                    dnd={dnd}
                    onPick={() => {
                      props.onPick(c.number)
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </nav>
  )
}

/** The amber `•` of a row that waits on the owner; an empty cell otherwise. */
function WaitsMark({ on }: { on: boolean }) {
  return (
    <span aria-hidden style={on ? { color: WARN, fontSize: 12 } : { fontSize: 12 }}>
      {on ? '•' : ''}
    </span>
  )
}

/** A card's name for a screen reader: its code, name and counts, and what marks it. */
function cardLabel(card: BoardCard, late: boolean): string {
  const name = isFindings(card)
    ? `Findings, ${String(card.total - card.closed)} open`
    : `${card.code === null ? '' : `${card.code} `}${card.title}, ${String(card.closed)} of ${String(card.total)} closed`
  return `${name}${card.waitsOnOwner ? ', waits on you' : ''}${late ? ', past due' : ''}`
}

/** One milestone in the rail: its code, its name cut to fit, and closed over all. */
function RailRow(props: {
  card: BoardCard
  late: boolean
  picked: boolean
  active: boolean
  dim: boolean
  draggable: boolean
  dnd: Dnd
  onPick: () => void
}) {
  const { card, late, dnd } = props
  const findings = isFindings(card)
  const spot = `card:${String(card.number)}`
  return (
    <li
      {...dragProps(dnd, 'card', card.number, props.draggable)}
      onDragOver={(e) => {
        dnd.overCard(e, card)
      }}
      onDragLeave={() => {
        dnd.leave(spot)
      }}
      onDrop={(e) => {
        dnd.dropCard(e, card)
      }}
      data-drop={dnd.marker?.spot === spot ? dnd.marker.edge : undefined}
      style={markerStyle(dnd.marker, spot)}
    >
      <button
        type="button"
        data-card={card.number}
        data-moving={props.dim ? '' : undefined}
        aria-current={props.picked ? 'true' : undefined}
        aria-label={cardLabel(card, late)}
        title={findings ? 'Findings' : card.title}
        onClick={props.onPick}
        style={{
          ...plain,
          display: 'grid',
          gridTemplateColumns: '34px minmax(0, 1fr) 8px auto',
          alignItems: 'baseline',
          columnGap: 6,
          width: '100%',
          padding: '6px 8px 6px 10px',
          borderRadius: 4,
          ...(props.dim ? { opacity: 0.5 } : {}),
          ...pickedRow(props.picked, props.active),
        }}
      >
        {findings ? (
          <span style={{ ...ellipsis, gridColumn: '1 / 3', fontSize: 13 }}>Findings</span>
        ) : (
          <>
            <span
              data-late={late ? '' : undefined}
              style={{
                ...codeFace,
                fontSize: 12,
                color: late ? BAD : 'var(--wb-text-muted)',
              }}
            >
              {card.code ?? ''}
            </span>
            <span style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text)' }}>{card.title}</span>
          </>
        )}
        <WaitsMark on={card.waitsOnOwner} />
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)' }}>
          {findings ? card.total - card.closed : `${String(card.closed)}/${String(card.total)}`}
        </span>
      </button>
    </li>
  )
}

/** A small quiet control in the pane's lines of buttons. */
const tool: CSSProperties = { ...quiet, padding: '2px 8px' }

/** The milestone's moves: ↑ ↓, then a button per lane, the one it is in pressed. */
function CardTools(props: {
  moves: CardMoves
  busy: boolean
  onCard: (plan: CardPlan | null) => void
}) {
  const { moves, busy } = props
  return (
    <div
      role="group"
      aria-label="Move the milestone"
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}
    >
      <Button
        style={tool}
        aria-label="Move the milestone up"
        title="Move up (Shift+↑)"
        disabled={busy || moves.up === null}
        onClick={() => {
          props.onCard(moves.up)
        }}
      >
        ↑
      </Button>
      <Button
        style={tool}
        aria-label="Move the milestone down"
        title="Move down (Shift+↓)"
        disabled={busy || moves.down === null}
        onClick={() => {
          props.onCard(moves.down)
        }}
      >
        ↓
      </Button>
      <span aria-hidden style={{ width: 10 }} />
      {moves.lanes.map((l) => (
        <Button
          key={l.key}
          style={{
            ...tool,
            // Its own lane reads as the current one, as a picked row does; the rest are quiet.
            ...(l.current
              ? {
                  color: 'var(--wb-text)',
                  background: 'var(--wb-control-bg)',
                  boxShadow: `inset 2px 0 0 ${PICK}`,
                  cursor: 'default',
                }
              : {}),
          }}
          aria-pressed={l.current}
          aria-disabled={l.current ? true : undefined}
          title={l.current ? `In ${l.name}` : `Move to the end of ${l.name}`}
          disabled={!l.current && (busy || l.plan === null)}
          onClick={() => {
            if (!l.current) props.onCard(l.plan)
          }}
        >
          {l.name}
        </Button>
      ))}
    </div>
  )
}

/** The picked issue's moves: its number, ↑ ↓, "Move to" a milestone, and GitHub ↗. */
function IssueTools(props: {
  repo: string
  issue: number | null
  moves: IssueMoves | null
  busy: boolean
  onIssue: (plan: IssuePlan | null) => void
  onIssueTo: (milestone: number) => void
}) {
  const { moves, busy, issue } = props
  if (issue === null || moves === null) {
    return (
      <p
        style={{ ...muted, minHeight: 26, display: 'flex', alignItems: 'center' }}
        data-issue-tools=""
      >
        Pick an issue to move it: → or a click.
      </p>
    )
  }
  return (
    <div
      role="group"
      aria-label="Move the issue"
      data-issue-tools=""
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, minHeight: 26 }}
    >
      <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)', marginRight: 6 }}>
        #{issue}
      </span>
      <Button
        style={tool}
        aria-label="Move the issue up"
        title="Move up (Shift+↑)"
        disabled={busy || moves.up === null}
        onClick={() => {
          props.onIssue(moves.up)
        }}
      >
        ↑
      </Button>
      <Button
        style={tool}
        aria-label="Move the issue down"
        title="Move down (Shift+↓)"
        disabled={busy || moves.down === null}
        onClick={() => {
          props.onIssue(moves.down)
        }}
      >
        ↓
      </Button>
      {moves.to.length > 0 && (
        <select
          aria-label="Move to"
          value=""
          disabled={busy}
          onChange={(e) => {
            const to = Number(e.currentTarget.value)
            if (Number.isInteger(to) && to > 0) props.onIssueTo(to)
          }}
          style={{
            ...codeFace,
            minWidth: 0,
            maxWidth: 200,
            fontSize: 12,
            padding: '2px 6px',
            marginLeft: 6,
            borderRadius: 'var(--wb-control-radius)',
            border: '1px solid var(--wb-control-border)',
          }}
        >
          <option value="">Move to…</option>
          {moves.to.map((m) => (
            <option key={m.number} value={m.number}>
              {m.label}
            </option>
          ))}
        </select>
      )}
      <a
        href={issueUrl(props.repo, issue)}
        {...out}
        style={{
          marginLeft: 'auto',
          fontSize: 12,
          color: 'var(--wb-text-secondary)',
          textDecoration: 'none',
          whiteSpace: 'nowrap',
        }}
      >
        GitHub ↗
      </a>
    </div>
  )
}

/** The pane: the picked milestone's name, progress, place and moves, then its issues. */
function Pane(props: {
  repo: string
  card: BoardCard
  group: Group | undefined
  open: readonly BoardIssue[]
  closed: readonly BoardIssue[]
  /** Open issues past the ones listed (the read gives at most 50). */
  more: number
  closedIssues: number
  pending: boolean
  error: CoreError | null
  picked: number | null
  active: boolean
  onPick: (n: number) => void
  cardMoves: CardMoves | null
  issueMoves: IssueMoves | null
  busy: boolean
  /** The issue whose move is out: dimmed until it lands. */
  moving: number | null
  onCard: (plan: CardPlan | null) => void
  onIssue: (plan: IssuePlan | null) => void
  onIssueTo: (milestone: number) => void
  dnd: Dnd
  now: number
  formats: Formats
}) {
  const { repo, card, group, open, now, formats } = props
  const [closedOpen, setClosedOpen] = useState(false)
  const findings = isFindings(card)
  const late = pastDue(card, group, now)
  const caption: ReactNode[] = [group === undefined ? '' : placeOf(group, card)]
  if (late && card.dueOn !== null) {
    caption.push(
      <span style={{ color: BAD }} data-late="">
        Past due {formats.day.format(Date.parse(card.dueOn))}
      </span>,
    )
  }
  return (
    <section
      aria-label="Picked milestone"
      data-pane=""
      style={{ display: 'grid', gap: 10, alignContent: 'start', padding: '8px 0 8px 14px' }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, minWidth: 0 }}>
        <h2
          style={{
            flex: 1,
            minWidth: 0,
            margin: 0,
            fontSize: 15,
            fontWeight: 600,
            lineHeight: 1.3,
            overflowWrap: 'anywhere',
            color: 'var(--wb-text)',
          }}
        >
          {findings ? (
            'Findings'
          ) : (
            <>
              {card.code !== null && (
                <span style={{ ...codeFace, marginRight: 8 }}>{card.code}</span>
              )}
              {card.title}
              {card.waitsOnOwner && (
                <span style={{ color: WARN, marginLeft: 6 }} title="Waits on you">
                  •
                </span>
              )}
            </>
          )}
        </h2>
        <a
          href={cardUrl(repo, card)}
          {...out}
          style={{
            fontSize: 12,
            color: 'var(--wb-text-secondary)',
            textDecoration: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          GitHub ↗
        </a>
      </div>
      {findings ? (
        <p style={muted}>
          Open bugs with no milestone: <Num>{card.total - card.closed}</Num>
        </p>
      ) : (
        <ProgressBar
          value={card.total === 0 ? 0 : (card.closed / card.total) * 100}
          tone="neutral"
          label={`${String(card.closed)} of ${String(card.total)} issues closed`}
          caption={
            <span data-place="">
              {caption.map((part, i) => (
                <span key={i}>
                  {i > 0 && ' · '}
                  {part}
                </span>
              ))}
            </span>
          }
          valueText={
            <>
              <Num>
                {card.closed}/{card.total}
              </Num>{' '}
              · <Num>{card.total - card.closed}</Num> open
            </>
          }
        />
      )}
      {props.cardMoves !== null && (
        <CardTools moves={props.cardMoves} busy={props.busy} onCard={props.onCard} />
      )}
      {!findings && group?.lane?.done === true && (
        <p style={muted}>Done is read-only: a milestone gets there by closing.</p>
      )}
      <div style={{ borderTop: hairline, paddingTop: 6, display: 'grid', gap: 4 }}>
        {open.length > 0 && (
          <IssueTools
            repo={repo}
            issue={props.picked}
            moves={props.issueMoves}
            busy={props.busy}
            onIssue={props.onIssue}
            onIssueTo={props.onIssueTo}
          />
        )}
        {props.error !== null ? (
          <ErrorLine error={props.error} />
        ) : props.pending ? (
          <p style={muted}>Reading the issues…</p>
        ) : open.length === 0 ? (
          <p style={muted}>No open issues.</p>
        ) : (
          <ul style={list} aria-label="Open issues">
            {open.map((i) => (
              <IssueRow
                key={i.number}
                issue={i}
                repo={repo}
                picked={i.number === props.picked}
                active={props.active}
                dim={i.number === props.moving}
                dnd={props.dnd}
                onPick={() => {
                  props.onPick(i.number)
                }}
                now={now}
                formats={formats}
              />
            ))}
          </ul>
        )}
        {props.more > 0 && (
          <p style={muted}>
            <Num>{props.more}</Num> more open on GitHub
          </p>
        )}
        {props.closedIssues > 0 && (
          <div>
            <Button
              style={quiet}
              aria-expanded={closedOpen}
              onClick={() => {
                setClosedOpen(!closedOpen)
              }}
            >
              <span aria-hidden>{closedOpen ? '▾' : '▸'}</span> Closed{' '}
              <Num>{props.closedIssues}</Num>
            </Button>
            {closedOpen && (
              <ul style={list} aria-label="Closed issues">
                {props.closed.map((i) => (
                  <li key={i.number} data-closed-issue={i.number}>
                    <a
                      href={issueUrl(repo, i.number)}
                      {...out}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '52px minmax(0, 1fr)',
                        columnGap: 8,
                        padding: '4px 0 4px 10px',
                        fontSize: 12,
                        color: 'var(--wb-text-muted)',
                        textDecoration: 'none',
                      }}
                    >
                      <span style={number}>#{i.number}</span>
                      <span style={ellipsis} title={i.title}>
                        {i.title}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/** One open issue: its number, its title, the amber mark when it waits on the owner, its age. */
function IssueRow(props: {
  issue: BoardIssue
  repo: string
  picked: boolean
  active: boolean
  dim: boolean
  dnd: Dnd
  onPick: () => void
  now: number
  formats: Formats
}) {
  const { issue, dnd } = props
  const spot = `issue:${String(issue.number)}`
  return (
    <li
      data-issue={issue.number}
      data-moving={props.dim ? '' : undefined}
      {...dragProps(dnd, 'issue', issue.number, true)}
      onDragOver={(e) => {
        dnd.overIssue(e, issue)
      }}
      onDragLeave={() => {
        dnd.leave(spot)
      }}
      onDrop={(e) => {
        dnd.dropIssue(e, issue)
      }}
      data-drop={dnd.marker?.spot === spot ? dnd.marker.edge : undefined}
      style={markerStyle(dnd.marker, spot)}
    >
      <button
        type="button"
        aria-current={props.picked ? 'true' : undefined}
        aria-label={`#${String(issue.number)} ${issue.title}${issue.waitsOnOwner ? ', waits on you' : ''}`}
        onClick={props.onPick}
        onDoubleClick={() => {
          openOnGitHub(issueUrl(props.repo, issue.number))
        }}
        style={{
          ...plain,
          display: 'grid',
          gridTemplateColumns: '52px minmax(0, 1fr) 8px auto',
          alignItems: 'baseline',
          columnGap: 8,
          width: '100%',
          padding: '6px 4px 6px 10px',
          borderRadius: 4,
          ...(props.dim ? { opacity: 0.5 } : {}),
          ...pickedRow(props.picked, props.active),
        }}
      >
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)' }}>
          #{issue.number}
        </span>
        <span
          title={issue.title}
          style={{
            minWidth: 0,
            fontSize: 13,
            lineHeight: 1.35,
            color: 'var(--wb-text)',
            overflowWrap: 'anywhere',
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: 2,
            overflow: 'hidden',
          }}
        >
          {issue.title}
        </span>
        <WaitsMark on={issue.waitsOnOwner} />
        <span
          title={`Opened ${props.formats.full.format(Date.parse(issue.openedAt))}`}
          style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)', textAlign: 'right' }}
        >
          {age(issue.openedAt, props.now)}
        </span>
      </button>
    </li>
  )
}
