// The GitHub body's Board view (#1246; docs/design/v1-screens.md section 9): a tab for every repo
// with a board on the owner's GitHub Projects, and under it the console's own split. The rail
// lists the milestones by lane, in the board's order, which is the build order; the pane shows the
// picked milestone with its issues. ↑ ↓ (or j k) pick a row and the pane follows at once; → goes
// to the pane's issues and ← back to the rail; Home and End jump to the ends; 1–9 switch repos; o
// opens the picked milestone or issue on GitHub. The keys stay out of a field, and Escape is the
// frame's. Colour carries state only: amber for what waits on the owner, red for a failed read and
// a milestone past its due day, violet for the pick; nothing green and no gold on the board.
import { NOT_SET_UP } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useQuery } from '@silas/sdk/react'
import {
  Button,
  Num,
  panelId,
  ProgressBar,
  tabId,
  Tabs,
  useRememberedTab,
  type TabItem,
} from '@silas/ui'
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import {
  board as boardAction,
  boardsUpdated,
  cardUrl,
  issueUrl,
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
    parts: [{ word: repoLabel(b.repo, account), mark: b.waitsOnOwner }],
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
  const { board, picked, folds, now, formats } = props
  const groups = groupsOf(board)
  const folded = (g: Group) => folds[foldKey(board.repo, g.key)] ?? g.lane?.folded ?? false
  const visible = groups.filter((g) => !folded(g)).flatMap((g) => g.cards)
  // The pick, else the first milestone in sight, else the first card in sight.
  const firstCard = (visible.find((c) => !isFindings(c)) ?? visible[0])?.number ?? null
  const cardNo =
    picked.card !== null && board.cards.some((c) => c.number === picked.card)
      ? picked.card
      : firstCard
  const card = board.cards.find((c) => c.number === cardNo)
  const milestone = card?.milestone ?? null
  const issuesQ = useQuery(
    boardAction,
    milestone === null ? { repo: board.repo } : { repo: board.repo, milestone },
    { refreshOn: [boardsUpdated], enabled: milestone !== null },
  )
  const issues = milestone === null ? undefined : issuesQ.data
  const open = issues?.issues.filter((i) => i.open) ?? []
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
    if (e.shiftKey) return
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
        openOnGitHub(issueUrl(board.repo, issueNo))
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
      const first = picked.issue !== null && open.some((i) => i.number === picked.issue)
      pickIssue(first ? picked.issue : (open[0]?.number ?? null))
    } else if (key === 'o' && card !== undefined) {
      e.preventDefault()
      openOnGitHub(cardUrl(board.repo, card))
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
      {board.error !== null && <LookAgainLine words={board.error} look={props.look} />}
      {board.cards.length === 0 ? (
        <p style={{ ...muted, fontSize: 13 }} data-empty="">
          This board has no milestone cards yet
        </p>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 236px) minmax(0, 1fr)',
            minWidth: 0,
            borderTop: hairline,
          }}
        >
          <Rail
            groups={groups}
            folded={folded}
            onFold={(g) => {
              props.onFolds({ ...folds, [foldKey(board.repo, g.key)]: !folded(g) })
            }}
            picked={cardNo}
            active={zone === 'rail'}
            onPick={pickCard}
            now={now}
          />
          {card === undefined ? (
            <div />
          ) : (
            <Pane
              repo={board.repo}
              card={card}
              group={groupOf(groups, card.number)}
              issues={issues?.issues}
              openIssues={issues?.openIssues ?? 0}
              closedIssues={issues?.closedIssues ?? 0}
              pending={milestone !== null && issuesQ.isPending}
              error={milestone === null ? null : issuesQ.error}
              picked={issueNo}
              active={zone === 'issues'}
              onPick={pickIssue}
              now={now}
              formats={formats}
            />
          )}
        </div>
      )}
      <p style={{ ...muted, fontSize: 11 }} data-keys="">
        ↑↓ pick · → issues · 1–9 repo · o GitHub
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
  now: number
}) {
  return (
    <nav
      aria-label="Milestones"
      style={{ borderRight: hairline, padding: '6px 8px 6px 0', minWidth: 0 }}
    >
      {props.groups.map((g) => {
        const shut = props.folded(g)
        const count = g.cards.filter((c) => !isFindings(c)).length
        return (
          <section key={g.key} aria-label={g.name} data-lane={g.key} style={{ minWidth: 0 }}>
            <button
              type="button"
              aria-expanded={!shut}
              onClick={() => {
                props.onFold(g)
              }}
              style={{
                ...plain,
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto 12px',
                alignItems: 'baseline',
                columnGap: 6,
                width: '100%',
                padding: '8px 8px 4px 10px',
              }}
            >
              <span style={{ ...cap, ...ellipsis }}>{g.name}</span>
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
  onPick: () => void
}) {
  const { card, late } = props
  const findings = isFindings(card)
  return (
    <li>
      <button
        type="button"
        data-card={card.number}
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
          padding: '4px 8px 4px 10px',
          borderRadius: 4,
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
                ...number,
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

/** The pane: the picked milestone's name, progress and place, then its issues. */
function Pane(props: {
  repo: string
  card: BoardCard
  group: Group | undefined
  issues: readonly BoardIssue[] | undefined
  openIssues: number
  closedIssues: number
  pending: boolean
  error: CoreError | null
  picked: number | null
  active: boolean
  onPick: (n: number) => void
  now: number
  formats: Formats
}) {
  const { repo, card, group, now, formats } = props
  const [closedOpen, setClosedOpen] = useState(false)
  const findings = isFindings(card)
  const late = pastDue(card, group, now)
  const open = props.issues?.filter((i) => i.open) ?? []
  const closed = props.issues?.filter((i) => !i.open) ?? []
  const more = props.openIssues - open.length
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
              {card.code !== null && <span style={{ ...number, marginRight: 8 }}>{card.code}</span>}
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
      {!findings && (
        <div style={{ borderTop: hairline, paddingTop: 6, display: 'grid', gap: 4 }}>
          {props.picked !== null && (
            <p style={{ ...muted, display: 'flex', gap: 10 }} data-issue-tools="">
              <span style={number}>#{props.picked}</span>
              <a
                href={issueUrl(repo, props.picked)}
                {...out}
                style={{ color: 'var(--wb-text-secondary)', textDecoration: 'none' }}
              >
                GitHub ↗
              </a>
            </p>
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
                  onPick={() => {
                    props.onPick(i.number)
                  }}
                  now={now}
                  formats={formats}
                />
              ))}
            </ul>
          )}
          {more > 0 && (
            <p style={muted}>
              <Num>{more}</Num> more open on GitHub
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
                  {closed.map((i) => (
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
                        <span style={ellipsis}>{i.title}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** One open issue: its number, its title, the amber mark when it waits on the owner, its age. */
function IssueRow(props: {
  issue: BoardIssue
  repo: string
  picked: boolean
  active: boolean
  onPick: () => void
  now: number
  formats: Formats
}) {
  const { issue } = props
  return (
    <li data-issue={issue.number}>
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
          padding: '5px 4px 5px 10px',
          borderRadius: 4,
          ...pickedRow(props.picked, props.active),
        }}
      >
        <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)' }}>
          #{issue.number}
        </span>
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
