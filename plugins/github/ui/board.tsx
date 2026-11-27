// The GitHub body's Board view (#1246, #1247, #1305; docs/design/v1-screens.md section 9): a tab
// for every repo with a board on the owner's GitHub Projects, and under it the board as on GitHub
// Projects: a column per lane in the board's order, a card per milestone in build order. A press on
// a card opens its issues in a panel over the board's right side. ↑ ↓ (or j k) pick a card in its
// column and ← → change column; Home and End jump to a column's ends; Enter opens the panel with
// the keys on its issues, ← takes them back to the board, Escape closes it; 1–9 switch repos; o
// opens the picked milestone or issue on GitHub. Shift with an arrow moves the picked card (↑ ↓ in
// the build order, ← → into the next lane) or issue (moves.ts), as does a native drag (#1248): a
// move shows at once, goes back with one red line when it fails, and moves (drags too) are off
// while one is out. The keys stay out of a field, and Escape is the frame's while the panel is
// shut. Colour carries state only: amber for what waits on the owner, red for a failure and a
// milestone past its due day, violet for the pick and where a drop lands; nothing green and no gold.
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
  useRef,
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
  sideCard,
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

/** A column of the board: one of the board's lanes, or the cards with none ("No lane"). */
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

/**
 * The columns' widths. In the pane a column keeps 220 px and the board scrolls sideways by column;
 * grown (a 951 px pane on a portrait screen) or kept open, at least 200 px, so four lanes fit side
 * by side, and they share the room the lanes leave, up to COLUMN_MOST. A folded lane is THIN, its
 * count and name on end.
 */
const COLUMN = 220
const ROOMY_COLUMN = 200
const COLUMN_MOST = 340
const THIN = 40
const GAP = 10
/** The panel: about 420 px, and never so wide that no whole column is left beside it to drop on. */
const PANEL = 420
const PANEL_LEAVES = COLUMN + 12

/** What is picked on one repo's board, where the keys are, and whether the panel is open. */
interface Picked {
  card: number | null
  issue: number | null
  zone: 'board' | 'issues'
  open: boolean
}
const NOTHING: Picked = { card: null, issue: null, zone: 'board', open: false }

/** Scrolls a card or an issue into view, where the window can. */
function reveal(selector: string): void {
  try {
    document.querySelector(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } catch {
    // No scrolling here (a test's DOM): it is picked all the same.
  }
}

const plain: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  minWidth: 0,
}
/** A picked issue: a lighter surface, and the violet edge while the keys are on the issues. */
const pickedRow = (picked: boolean, active: boolean): CSSProperties =>
  picked
    ? {
        background: 'var(--wb-control-bg)',
        boxShadow: active ? `inset 2px 0 0 ${PICK}` : 'none',
      }
    : {}

/** Which half of a card or an issue a drag is over: it lands above or below it. */
type Edge = 'above' | 'below'

/**
 * Where a drop would land: a spot (`card:12`, `lane:L1`, `issue:7`) and how: above or below a card
 * or an issue, into a card (an issue onto a milestone), or at a lane's end.
 */
interface Marker {
  spot: string
  edge: Edge | 'into' | 'end'
}

/** The drag's state and handlers, from the board to its cards and issues. */
interface Dnd {
  /** Whether anything may be dragged now: not while a move is out. */
  can: boolean
  /** The card being dragged, shown faint where it was. */
  card: number | null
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

/** The half of the card or issue the pointer is over. */
function edgeOf(e: DragEvent<HTMLElement>): Edge {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientY < r.top + r.height / 2 ? 'above' : 'below'
}

/** The drop marker on an issue: the selection's violet as a line above or below it. */
function markerStyle(marker: Marker | null, spot: string): CSSProperties {
  if (marker?.spot !== spot || (marker.edge !== 'above' && marker.edge !== 'below')) return {}
  return { boxShadow: `inset 0 ${marker.edge === 'above' ? '2px' : '-2px'} 0 ${PICK}` }
}

/** Where a drop line sits: in the gap above or below a card (8 px), or under a lane's last card. */
const LINE_AT: Record<Edge | 'end', CSSProperties> = {
  above: { position: 'absolute', left: 4, right: 4, top: -5 },
  below: { position: 'absolute', left: 4, right: 4, bottom: -5 },
  end: { margin: '6px 4px 0' },
}

/** The line where a card lands, in the selection's violet. */
function DropLine({ at }: { at: Edge | 'end' }) {
  return (
    <span
      aria-hidden
      data-drop-line=""
      style={{ display: 'block', height: 2, borderRadius: 1, background: PICK, ...LINE_AT[at] }}
    />
  )
}

/** What a card or an issue needs to be dragged. */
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

/** What the panel offers to move the picked issue: up, down, and the open milestones. */
export interface IssueMoves {
  up: IssuePlan | null
  down: IssuePlan | null
  to: { number: number; label: string }[]
}

/**
 * A milestone's code in the text face, so its O never reads as a zero; tabular figures keep the
 * codes even. Issue numbers and counts stay in the number face.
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
  // Kept open as the Full body, and in the grown console, the columns may be narrower: four
  // lanes side by side.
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
  // The columns whose cards show, in order: what ← → move between.
  const inSight = groups.filter((g) => !folded(g) && g.cards.length > 0)
  const visible = inSight.flatMap((g) => g.cards)
  // The pick, else the first milestone in sight, else the first card in sight.
  const firstCard = (visible.find((c) => !isFindings(c)) ?? visible[0])?.number ?? null
  const cardNo =
    picked.card !== null && board.cards.some((c) => c.number === picked.card)
      ? picked.card
      : firstCard
  const card = board.cards.find((c) => c.number === cardNo)
  const milestone = card?.milestone ?? null
  const findings = card !== undefined && isFindings(card)
  const panel = picked.open && card !== undefined
  // The panel reads a card's issues by the card's number: a milestone's, and the findings card's,
  // which has no milestone. Never `milestone` and `card` together; nothing while it is shut.
  const issuesQ = useQuery(boardAction, cardNo === null ? { repo } : { repo, card: cardNo }, {
    refreshOn: [boardsUpdated],
    enabled: panel && cardNo !== null,
  })
  const issues = panel ? issuesQ.data : undefined
  const open =
    issuesOver !== null && issuesOver.card === cardNo
      ? issuesOver.open
      : (issues?.issues.filter((i) => i.open) ?? [])
  const closed = issues?.issues.filter((i) => !i.open) ?? []
  // The keys on the issues with none picked yet (Enter): the first one, once they are read.
  const issueNo = !panel
    ? null
    : picked.issue !== null && open.some((i) => i.number === picked.issue)
      ? picked.issue
      : picked.zone === 'issues'
        ? (open[0]?.number ?? null)
        : null
  const zone = picked.zone === 'issues' && issueNo !== null ? 'issues' : 'board'

  const pickCard = (n: number) => {
    props.onPicked({ card: n, issue: null, zone: 'board', open: picked.open })
    reveal(`[data-card="${String(n)}"]`)
  }
  /** A press on a card opens its panel; on the card whose panel is open, shuts it. */
  const pressCard = (n: number) => {
    if (panel && n === cardNo)
      props.onPicked({ ...picked, issue: null, zone: 'board', open: false })
    else props.onPicked({ card: n, issue: null, zone: 'board', open: true })
  }
  const pickIssue = (n: number | null) => {
    props.onPicked({ card: cardNo, issue: n, zone: n === null ? 'board' : 'issues', open: true })
    if (n !== null) reveal(`[data-issue="${String(n)}"]`)
  }
  const shut = () => {
    props.onPicked({ card: cardNo, issue: null, zone: 'board', open: false })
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

  const cardMovable = card !== undefined && movable(groups, card)
  const cardStep = (dir: -1 | 1) =>
    cardMovable ? stepCard(repo, board.cards, groups, card.number, dir) : null
  const cardSide = (dir: -1 | 1) =>
    cardMovable ? sideCard(repo, board.cards, groups, card.number, dir) : null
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

  // Drag (#1248, #1305): a milestone above or below any card that can take it, in its own column
  // or another (the lane and the place in one move), or onto a column's heading or the room under
  // its cards (that lane's end); an issue within the panel's list, or onto another milestone's
  // card. Each target plans the move it would make; a spot with no move takes no drop, so a drop
  // elsewhere, or Escape, does nothing.
  const cardDrop = (target: BoardCard, edge: Edge): CardPlan | null => {
    if (dragging?.kind !== 'card') return null
    const g = groupOf(groups, target.number)
    if (g === undefined) return null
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
  /** The findings card stays first: a card dropped on it lands under it. */
  const cardEdge = (e: DragEvent<HTMLElement>, c: BoardCard): Edge =>
    isFindings(c) ? 'below' : edgeOf(e)
  /** Over a spot: it takes the drop when it plans a move, and shows where it lands. */
  const over = (e: DragEvent<HTMLElement>, spot: string, edge: Marker['edge'], plan: unknown) => {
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
    card: dragging?.kind === 'card' ? dragging.number : null,
    marker,
    start: (kind, n) => {
      setDragging({ kind, number: n })
    },
    end: () => {
      setDragging(null)
      setMarker(null)
    },
    // A card answers for itself: its column never takes a drag that is over a card.
    overCard: (e, c) => {
      e.stopPropagation()
      if (dragging?.kind === 'issue') {
        over(e, `card:${String(c.number)}`, 'into', issueOnto(c))
        return
      }
      const edge = cardEdge(e, c)
      over(e, `card:${String(c.number)}`, edge, cardDrop(c, edge))
    },
    dropCard: (e, c) => {
      e.stopPropagation()
      const issuePlan = issueOnto(c)
      const cardPlan = cardDrop(c, cardEdge(e, c))
      dropped(e)
      if (issuePlan !== null) runIssue(issuePlan)
      else runCard(cardPlan)
    },
    overLane: (e, g) => {
      over(e, `lane:${g.key}`, 'end', laneDrop(g))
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
      // Shift with an arrow moves the pick: the issue while the keys are on the issues.
      if (zone === 'issues') {
        if (key !== 'ArrowUp' && key !== 'ArrowDown') return
        e.preventDefault()
        runIssue((key === 'ArrowUp' ? issueMoves?.up : issueMoves?.down) ?? null)
        return
      }
      const plan =
        key === 'ArrowUp'
          ? cardStep(-1)
          : key === 'ArrowDown'
            ? cardStep(1)
            : key === 'ArrowLeft'
              ? cardSide(-1)
              : key === 'ArrowRight'
                ? cardSide(1)
                : undefined
      if (plan === undefined) return
      e.preventDefault()
      runCard(plan)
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
        // Back to the board: the panel stays, and follows the pick.
        e.preventDefault()
        props.onPicked({ card: cardNo, issue: issueNo, zone: 'board', open: true })
        reveal(`[data-card="${String(cardNo)}"]`)
      } else if (key === 'o') {
        e.preventDefault()
        openOnGitHub(issueUrl(repo, issueNo))
      }
      return
    }
    const col = inSight.findIndex((g) => g.cards.some((c) => c.number === cardNo))
    const here = inSight[col]
    let to: BoardCard | undefined
    if (here === undefined) {
      // The pick is in a folded lane, or nowhere: the first card in sight.
      to = down || up || key === 'Home' || key === 'End' ? visible[0] : undefined
    } else {
      const at = here.cards.findIndex((c) => c.number === cardNo)
      if (down || up)
        to = here.cards[Math.min(here.cards.length - 1, Math.max(0, at + (down ? 1 : -1)))]
      else if (key === 'Home') to = here.cards[0]
      else if (key === 'End') to = here.cards[here.cards.length - 1]
      else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        // The next column that way, at the same row or its last card.
        const next = inSight[col + (key === 'ArrowRight' ? 1 : -1)]
        to = next?.cards[Math.min(at, next.cards.length - 1)]
        if (next === undefined) return
      }
    }
    if (to !== undefined) {
      e.preventDefault()
      pickCard(to.number)
    } else if (key === 'Enter' && card !== undefined) {
      // The panel, with the keys on its issues.
      e.preventDefault()
      props.onPicked({ card: card.number, issue: null, zone: 'issues', open: true })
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
  // Escape shuts the panel before the frame hears it (the frame closes the body on Escape), so it
  // listens first, and only while the panel is open.
  useEffect(() => {
    if (!panel) return
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || typing(e.target)) return
      e.preventDefault()
      shut()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => {
      window.removeEventListener('keydown', onEscape, true)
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
        // The board and the panel share one cell: the panel lies over the board's right side,
        // and the board stays a drop target under it. The cell clips sideways, so the panel
        // slides in from its edge and never widens the page.
        <div
          aria-busy={moving}
          data-gh-stage=""
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr)',
            minWidth: 0,
            overflowX: 'clip',
          }}
        >
          <Lanes
            groups={groups}
            folded={folded}
            onFold={(g) => {
              props.onFolds({ ...folds, [foldKey(repo, g.key)]: !folded(g) })
            }}
            picked={cardNo}
            panel={panel}
            onPress={pressCard}
            onBoard={() => {
              if (panel) shut()
            }}
            moving={movingRow?.kind === 'card' ? movingRow.number : null}
            dnd={dnd}
            roomy={roomy}
            now={now}
            formats={formats}
          />
          {panel && (
            <Panel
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
              issueMoves={issueMoves}
              busy={moving}
              moving={movingRow?.kind === 'issue' ? movingRow.number : null}
              dnd={dnd}
              onIssue={runIssue}
              onIssueTo={(to) => {
                if (issueNo !== null) {
                  runIssue(issueToMilestone(repo, open, issueNo, to, milestone))
                }
              }}
              onClose={shut}
              now={now}
              formats={formats}
            />
          )}
        </div>
      )}
      <p style={{ ...muted, fontSize: 11 }} data-keys="">
        ↑↓←→ pick · ⇧ arrows move · drag · Enter issues · Esc close · 1–9 repo · o GitHub
      </p>
    </div>
  )
}

/**
 * The board: a column per lane, side by side, in the board's order. Wider than its box, it scrolls
 * sideways and stops at a column's edge. A click on it outside a card shuts the panel.
 */
function Lanes(props: {
  groups: readonly Group[]
  folded: (g: Group) => boolean
  onFold: (g: Group) => void
  picked: number | null
  /** Whether the panel is open: the cards under it are dimmed, the picked one not. */
  panel: boolean
  onPress: (n: number) => void
  onBoard: () => void
  /** The card whose move is out: dimmed until it lands. */
  moving: number | null
  dnd: Dnd
  roomy: boolean
  now: number
  formats: Formats
}) {
  const { dnd } = props
  return (
    <div
      role="group"
      aria-label="Lanes"
      data-gh-lanes=""
      onClick={(e) => {
        if (!(e.target instanceof Element && e.target.closest('[data-card]') !== null)) {
          props.onBoard()
        }
      }}
      style={{
        gridArea: '1 / 1',
        display: 'flex',
        alignItems: 'flex-start',
        gap: GAP,
        minWidth: 0,
        // The repo tabs' edge is the line above it.
        padding: '4px 0 8px',
        overflowX: 'auto',
        overflowY: 'hidden',
        scrollSnapType: 'x mandatory',
        scrollbarWidth: 'thin',
        scrollbarColor: 'var(--wb-track) transparent',
      }}
    >
      {props.groups.map((g) => {
        const spot = `lane:${g.key}`
        const count = g.cards.filter((c) => !isFindings(c)).length
        const marked = dnd.marker?.spot === spot
        const drops = {
          onDragOver: (e: DragEvent<HTMLElement>) => {
            dnd.overLane(e, g)
          },
          onDragLeave: () => {
            dnd.leave(spot)
          },
          onDrop: (e: DragEvent<HTMLElement>) => {
            dnd.dropLane(e, g)
          },
          'data-drop': marked ? 'end' : undefined,
        }
        const fold = () => {
          props.onFold(g)
        }
        if (props.folded(g)) {
          return (
            <section
              key={g.key}
              aria-label={g.name}
              data-lane={g.key}
              data-folded=""
              {...drops}
              style={{
                flex: 'none',
                width: THIN,
                scrollSnapAlign: 'start',
                borderRadius: 'var(--wb-window-radius)',
                background: 'var(--wb-card-bg)',
                ...(marked ? { boxShadow: `inset 0 0 0 1px ${PICK}` } : {}),
              }}
            >
              <button
                type="button"
                aria-expanded={false}
                title={`Open ${g.name}`}
                onClick={fold}
                style={{
                  ...plain,
                  display: 'grid',
                  justifyItems: 'center',
                  alignContent: 'start',
                  gap: 10,
                  width: '100%',
                  minHeight: 132,
                  padding: '10px 0',
                }}
              >
                <span style={{ ...number, fontSize: 11, color: 'var(--wb-text-muted)' }}>
                  {count}
                </span>
                <span
                  title={g.name}
                  style={{ ...cap, ...ellipsis, writingMode: 'vertical-rl', maxHeight: 180 }}
                >
                  {g.name}
                </span>
              </button>
            </section>
          )
        }
        // Grown or kept, the columns share the room; in the pane each keeps its 220 px, so the
        // panel always leaves the first column whole beside it.
        const width = props.roomy ? ROOMY_COLUMN : COLUMN
        return (
          <section
            key={g.key}
            aria-label={g.name}
            data-lane={g.key}
            {...drops}
            style={{
              flex: props.roomy ? `1 1 ${String(width)}px` : 'none',
              width,
              minWidth: width,
              maxWidth: props.roomy ? COLUMN_MOST : width,
              boxSizing: 'border-box',
              padding: '4px 8px 10px',
              scrollSnapAlign: 'start',
              borderRadius: 'var(--wb-window-radius)',
              background: 'var(--wb-card-bg)',
            }}
          >
            <button
              type="button"
              aria-expanded
              title={`Fold ${g.name}`}
              onClick={fold}
              style={{
                ...plain,
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                alignItems: 'baseline',
                columnGap: 8,
                width: '100%',
                padding: '8px 4px 9px',
              }}
            >
              <span style={{ ...cap, ...ellipsis }} title={g.name}>
                {g.name}
              </span>
              <span style={{ ...number, fontSize: 11, color: 'var(--wb-text-muted)' }}>
                {count}
              </span>
            </button>
            <ul style={{ ...list, display: 'grid', gap: 8, minHeight: 40 }}>
              {g.cards.length === 0 && (
                <li style={{ ...muted, padding: '10px 4px' }}>No milestones</li>
              )}
              {g.cards.map((c) => (
                <CardTile
                  key={c.number}
                  card={c}
                  late={pastDue(c, g, props.now)}
                  picked={c.number === props.picked}
                  dim={
                    c.number === props.moving
                      ? 'moving'
                      : c.number === dnd.card
                        ? 'dragged'
                        : props.panel && c.number !== props.picked
                          ? 'under'
                          : null
                  }
                  draggable={movable(props.groups, c)}
                  dnd={dnd}
                  onPress={() => {
                    props.onPress(c.number)
                  }}
                  formats={props.formats}
                />
              ))}
            </ul>
            {marked && <DropLine at="end" />}
          </section>
        )
      })}
    </div>
  )
}

/** The amber `•` of a card or issue that waits on the owner; an empty cell otherwise. */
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

/**
 * One milestone's card: its code, the amber mark when it waits on the owner and its due day in
 * red once past it, its name on up to two lines, and its bar with closed of all. The findings card:
 * its name and how many are open.
 */
function CardTile(props: {
  card: BoardCard
  late: boolean
  picked: boolean
  /** Faint: its move is out, it is being dragged, or it lies under the open panel. */
  dim: 'moving' | 'dragged' | 'under' | null
  draggable: boolean
  dnd: Dnd
  onPress: () => void
  formats: Formats
}) {
  const { card, late, dnd } = props
  const findings = isFindings(card)
  const spot = `card:${String(card.number)}`
  const marked = dnd.marker?.spot === spot ? dnd.marker.edge : null
  // Where a drop would land shows whole, under the panel too.
  const opacity =
    marked !== null
      ? 1
      : props.dim === 'dragged'
        ? 0.4
        : props.dim === 'moving'
          ? 0.5
          : props.dim === 'under'
            ? 0.55
            : 1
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
      data-drop={marked ?? undefined}
      style={{ position: 'relative', minWidth: 0 }}
    >
      {marked === 'above' && <DropLine at="above" />}
      <button
        type="button"
        data-card={card.number}
        data-moving={props.dim === 'moving' ? '' : undefined}
        aria-current={props.picked ? 'true' : undefined}
        aria-label={cardLabel(card, late)}
        title={findings ? 'Findings' : card.title}
        onClick={props.onPress}
        style={{
          ...plain,
          display: 'grid',
          gap: 6,
          width: '100%',
          padding: '9px 11px 10px',
          textAlign: 'left',
          background: 'var(--wb-card-bg)',
          border: `1px solid ${props.picked || marked === 'into' ? PICK : 'var(--wb-card-border)'}`,
          borderRadius: 'var(--wb-card-radius)',
          cursor: props.draggable && dnd.can ? 'grab' : 'pointer',
          opacity,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          {findings ? (
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--wb-text)' }}>Findings</span>
          ) : (
            <span style={{ ...codeFace, fontSize: 12, color: 'var(--wb-text-muted)' }}>
              {card.code ?? ''}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {late && card.dueOn !== null && (
            <span data-late="" style={{ fontSize: 11, color: BAD, whiteSpace: 'nowrap' }}>
              Due {props.formats.day.format(Date.parse(card.dueOn))}
            </span>
          )}
          <WaitsMark on={card.waitsOnOwner} />
        </span>
        {findings ? (
          <span style={{ ...muted }}>
            <Num>{card.total - card.closed}</Num> open, no milestone
          </span>
        ) : (
          <>
            <span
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
              {card.title}
            </span>
            <ProgressBar
              value={card.total === 0 ? 0 : (card.closed / card.total) * 100}
              tone="neutral"
              label={`${String(card.closed)} of ${String(card.total)} closed`}
              caption=""
              valueText={
                <Num>
                  {card.closed}/{card.total}
                </Num>
              }
            />
          </>
        )}
      </button>
      {marked === 'below' && <DropLine at="below" />}
    </li>
  )
}

/** A small quiet control in the panel's lines of buttons. */
const tool: CSSProperties = { ...quiet, padding: '2px 8px' }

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
        Pick an issue to move it: Enter or a click.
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

/**
 * The panel slides in from the board's right edge as it opens, over the family's toggle time;
 * under reduced motion that time is 0 (tokens.css) and it is simply there.
 */
function useSlideIn(ref: { current: HTMLElement | null }): void {
  useEffect(() => {
    const el = ref.current
    if (el === null || typeof el.animate !== 'function') return
    const style = getComputedStyle(el)
    const ms = Number.parseFloat(style.getPropertyValue('--wb-motion-toggle'))
    if (!(ms > 0)) return
    const easing = style.getPropertyValue('--wb-ease-out').trim()
    el.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], {
      duration: ms,
      ...(easing === '' ? {} : { easing }),
    })
  }, [ref])
}

/** The panel: the picked milestone's name, progress and place, then its issues. */
function Panel(props: {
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
  issueMoves: IssueMoves | null
  busy: boolean
  /** The issue whose move is out: dimmed until it lands. */
  moving: number | null
  onIssue: (plan: IssuePlan | null) => void
  onIssueTo: (milestone: number) => void
  onClose: () => void
  dnd: Dnd
  now: number
  formats: Formats
}) {
  const { repo, card, group, open, now, formats } = props
  const [closedOpen, setClosedOpen] = useState(false)
  const ref = useRef<HTMLElement>(null)
  useSlideIn(ref)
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
      ref={ref}
      aria-label="Picked milestone"
      data-pane=""
      style={{
        gridArea: '1 / 1',
        justifySelf: 'end',
        alignSelf: 'start',
        position: 'sticky',
        top: 8,
        zIndex: 1,
        boxSizing: 'border-box',
        width: `min(${String(PANEL)}px, calc(100% - ${String(PANEL_LEAVES)}px))`,
        minWidth: 0,
        maxHeight: 'calc(100vh - 16px)',
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        display: 'grid',
        gap: 10,
        alignContent: 'start',
        marginTop: 6,
        padding: '12px 14px 14px',
        background: 'var(--wb-menu-bg)',
        border: '1px solid var(--wb-window-border)',
        borderRadius: 'var(--wb-window-radius)',
        boxShadow: 'var(--wb-window-shadow)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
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
        <Button
          style={{ ...tool, alignSelf: 'flex-start' }}
          aria-label="Close the panel"
          title="Close (Esc)"
          onClick={props.onClose}
        >
          ×
        </Button>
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
