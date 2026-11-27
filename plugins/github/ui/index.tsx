// GitHub's body (#948, #1246; docs/design/desktop-console.md sections 3 and 4, v1-screens.md
// section 9): two views, Pulls and Board, the one shown last kept under the portal's body-view
// key, which the console's rail key also writes from its own window. Pulls: the self-hosted
// runners online, then the open pull requests by repository with their links, each with its
// number, age, checks and one line of what it does, the day's merged ones folded under them, and
// the repositories to watch folded at the foot. Board: board.tsx. Colour carries state: red only
// for failing checks, runners all offline or a look that failed; amber only for what waits on the
// owner; ready is quiet. A draft keeps its checks' mark but never counts as failing. In the panel family on its own; the page shows it in the console family
// in the pane and kept open, where it fills the window's width and scrolls inside it. In the grown
// console (ADR-0069) Pulls sets the repositories side by side and Board shows every lane's column.
import { bodyViewKey, NOT_SET_UP } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useLatest, useQuery } from '@silas/sdk/react'
import {
  Button,
  Num,
  panelId,
  StaleBadge,
  tabId,
  Tabs,
  useRememberedTab,
  useWidgetPage,
  WidgetFrame,
  WidgetKeepContext,
} from '@silas/ui'
import { useContext, useId, useState, type ReactNode } from 'react'
import {
  board,
  boards,
  boardsUpdated,
  countsAsFailing,
  refresh,
  refreshBoards,
  RepoName,
  setSettings,
  status,
  updated,
  type Checks,
  type Pull,
  type Repo,
  type Settings,
  type Snapshot,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { BoardBody } from './board.tsx'
import { TokenSetup } from './setup.tsx'
import {
  age,
  BAD,
  cap,
  Dots,
  ellipsis,
  ErrorLine,
  hairline,
  list,
  muted,
  number,
  out,
  quiet,
  StateLine,
  useFormats,
  useNow,
  type Formats,
} from './shared.tsx'

/** The body's two views, kept under `bodyViewKey('github')`. */
export const VIEWS = ['pulls', 'board'] as const
export type View = (typeof VIEWS)[number]

/**
 * The body's width on its own: the least it lays out at (the manifest's `sizes.compact` less the
 * pane's 20 px a side), and wider when kept open on the desktop, where the manifest's `kept` size
 * leaves room for it and the frame round it (ADR-0046). In the console's pane and grown, the body
 * fills its window whatever this says.
 */
const WIDTH = 560
const KEPT_WIDTH = 760
/** Grown, a repository's pull requests take a column at least this wide: two side by side. */
const WIDE_COLUMN = 420
/** Core looks every minute: older than this, the badge says the list is stale. */
const STALE_AFTER_MS = 10 * 60_000
/** Core reads the boards every quarter hour: older than three reads, they are stale. */
const BOARDS_STALE_AFTER_MS = 45 * 60_000
/** The most repositories the settings take (the contract's limit). */
const MAX_REPOS = 20

const CHECKS: Record<Exclude<Checks, 'none'>, { glyph: string; label: string; color: string }> = {
  failing: { glyph: '✕', label: 'Checks failing', color: BAD },
  running: { glyph: '•', label: 'Checks running', color: 'var(--wb-text-muted)' },
  passing: { glyph: '✓', label: 'Checks passing', color: 'var(--wb-text-muted)' },
}

/** The later of two looks by `checkedAt`; on a tie the one offered last, so newer words win. */
function newer(a: Snapshot | undefined, b: Snapshot | null | undefined): Snapshot | undefined {
  if (b === null || b === undefined) return a
  if (a === undefined) return b
  const t = (s: Snapshot) => (s.checkedAt === null ? -1 : Date.parse(s.checkedAt))
  return t(b) >= t(a) ? b : a
}

/** A repository's name as the body shows it: the short name when it is the token's account's. */
const labelOf = (repo: Repo, account: string | null) =>
  account !== null && repo.name.startsWith(`${account}/`)
    ? repo.name.slice(account.length + 1)
    : repo.name

/** "Updated 16:09": when a read last landed, in the owner's clock. */
const updatedAt = (at: string | null, formats: Formats): ReactNode =>
  at === null ? null : (
    <>
      Updated <Num>{formats.clock.format(Date.parse(at))}</Num>
    </>
  )

export default function Widget() {
  const ids = useId()
  const [view, setView] = useRememberedTab(bodyViewKey(manifest.id), VIEWS, 'pulls')
  const onBoard = view === 'board'
  const q = useQuery(status, {})
  const live = useLatest(updated)
  // What the owner's own refresh or save answered: the newest look until another arrives.
  const [answered, setAnswered] = useState<Snapshot | null>(null)
  const look = useAction(refresh, { invalidates: [status] })
  // The boards are read from core's tables, not GitHub: on the Pulls view too, for the Board
  // tab's amber mark.
  const boardsQ = useQuery(boards, { done: true }, { refreshOn: [boardsUpdated] })
  const lookBoards = useAction(refreshBoards, { invalidates: [boards, board] })
  const offline = useConnection() === 'offline'
  const formats = useFormats()
  const now = useNow()
  const kept = useContext(WidgetKeepContext)?.kept === true
  const { page } = useWidgetPage()
  const data = newer(newer(q.data, live?.payload), answered)
  const boardsData = boardsQ.data
  const parts: ReactNode[] = []
  const at = onBoard ? (boardsData?.checkedAt ?? null) : (data?.checkedAt ?? null)
  if (at !== null) parts.push(updatedAt(at, formats))
  if (data?.callsLeft != null) {
    parts.push(
      <>
        <Num>{new Intl.NumberFormat().format(data.callsLeft)}</Num> calls left
      </>,
    )
  }
  const loading = onBoard
    ? boardsData === undefined && boardsQ.isPending
    : data === undefined && q.isPending
  // One failure line: the owner's refresh's until a later look lands, else the first read's while
  // there is nothing to show.
  const refused =
    look.error !== null &&
    (data?.checkedAt == null || Date.parse(data.checkedAt) < look.submittedAt)
      ? look.error
      : null
  const problem = refused ?? (data === undefined && !offline ? q.error : null)
  // The same for the boards: the owner's Look again's failure until a later read lands.
  const boardsRefused =
    lookBoards.error !== null &&
    (boardsData?.checkedAt == null || Date.parse(boardsData.checkedAt) < lookBoards.submittedAt)
      ? lookBoards.error
      : null
  const lookAgain = () => {
    if (onBoard) lookBoards.mutate({})
    else look.mutate({}, { onSuccess: setAnswered })
  }
  const waits = boardsData?.boards.some((b) => b.waitsOnOwner) === true
  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      width={kept ? KEPT_WIDTH : WIDTH}
      page={page ? 'wide' : undefined}
      subtitle={loading ? 'Loading…' : parts.length === 0 ? undefined : <Dots parts={parts} />}
      actions={
        <>
          <Tabs
            items={[
              { id: 'pulls', parts: [{ word: 'Pulls' }], label: 'Pulls' },
              {
                id: 'board',
                parts: [{ word: 'Board', mark: waits }],
                label: waits ? 'Board, waits on you' : 'Board',
              },
            ]}
            tab={view}
            onTab={setView}
            label="View"
            ids={ids}
            edge={false}
          />
          <Button
            style={quiet}
            aria-label={onBoard ? 'Read the boards again' : 'Look again now'}
            title={onBoard ? 'Read the boards again' : 'Look again now'}
            disabled={onBoard ? lookBoards.isPending : look.isPending}
            onClick={lookAgain}
          >
            <span aria-hidden>↻</span>
          </Button>
          <StaleBadge
            updatedAt={at === null ? null : new Date(at)}
            staleAfterMs={onBoard ? BOARDS_STALE_AFTER_MS : STALE_AFTER_MS}
            offline={offline}
          />
        </>
      }
    >
      <div role="tabpanel" id={panelId(ids, view)} aria-labelledby={tabId(ids, view)}>
        {onBoard ? (
          <BoardBody
            data={boardsData}
            error={offline ? null : boardsQ.error}
            account={data?.account ?? null}
            now={now}
            formats={formats}
            look={{
              again: () => {
                lookBoards.mutate({})
              },
              pending: lookBoards.isPending,
              error: boardsRefused,
            }}
          />
        ) : (
          <div data-gh-body="" style={{ display: 'grid', gap: 16, minWidth: 0 }}>
            {problem?.code === NOT_SET_UP ? (
              // No token stored: core's step, then the steps that store one (#1244).
              <TokenSetup need="token" words={problem.message} />
            ) : (
              problem !== null && <ErrorLine error={problem} />
            )}
            {data !== undefined && (
              <Body data={data} wide={page} now={now} formats={formats} onSaved={setAnswered} />
            )}
          </div>
        )}
      </div>
    </WidgetFrame>
  )
}

function Body({
  data,
  wide,
  now,
  formats,
  onSaved,
}: {
  data: Snapshot
  /** In the grown console: the repositories side by side, as many as fit at WIDE_COLUMN. */
  wide: boolean
  now: number
  formats: Formats
  onSaved: (s: Snapshot) => void
}) {
  const withPulls = data.repos.filter((r) => r.open.length + r.merged.length > 0)
  const without = data.repos.filter((r) => r.open.length + r.merged.length === 0)
  const anyOpen = data.repos.some((r) => r.open.length > 0)
  const repos = withPulls.map((repo) => (
    <RepoPart
      key={repo.name}
      repo={repo}
      label={labelOf(repo, data.account)}
      now={now}
      formats={formats}
    />
  ))
  return (
    <>
      {data.error !== null && <StateLine tone="bad">{data.error}</StateLine>}
      {data.error === null && data.checkedAt === null && (
        <p style={muted}>No look at GitHub yet.</p>
      )}
      <RunnersPart data={data} />
      {data.checkedAt !== null && !anyOpen && (
        <p style={{ ...muted, fontSize: 13 }} data-empty="">
          No open pull requests.
        </p>
      )}
      {wide && repos.length > 1 ? (
        // A grid that wraps: two columns in the grown console, one where it has less room, and
        // never a column wider than the grid.
        <div
          data-gh-repos=""
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${String(WIDE_COLUMN)}px), 1fr))`,
            alignItems: 'start',
            gap: '16px 28px',
            minWidth: 0,
          }}
        >
          {repos}
        </div>
      ) : (
        repos
      )}
      {without.length > 0 && (
        <p style={{ ...muted, overflowWrap: 'anywhere' }} data-no-pulls="">
          No pull requests: {without.map((r) => labelOf(r, data.account)).join(', ')}
        </p>
      )}
      <Watch settings={data.settings} onSaved={onSaved} />
    </>
  )
}

/** The runners: one headline with the totals, then a line per repository that has any to read. */
function RunnersPart({ data }: { data: Snapshot }) {
  const repos = data.repos.filter((r) => r.runners !== null)
  if (repos.length === 0) return null
  const { runnersOnline: on, runnersTotal: all, runnersBusy: busy } = data.totals
  return (
    <section aria-label="Runners" style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <p style={cap}>Runners</p>
      <p
        data-runners-total=""
        style={{
          margin: 0,
          fontSize: 15,
          fontWeight: 600,
          color: all > 0 && on === 0 ? BAD : 'var(--wb-text)',
        }}
      >
        {all === 0 ? (
          'No self-hosted runners'
        ) : (
          <>
            <Num>{on}</Num> of <Num>{all}</Num> runners online
            {busy > 0 && (
              <span style={{ color: 'var(--wb-text-muted)', fontWeight: 400 }}>
                {' '}
                · <Num>{busy}</Num> busy
              </span>
            )}
          </>
        )}
      </p>
      <ul style={list}>
        {repos.map((repo, i) => {
          const r = repo.runners
          if (r === null) return null
          const down = r.total > 0 && r.online === 0
          return (
            <li
              key={repo.name}
              data-runners={repo.name}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                gap: 12,
                padding: '4px 0',
                borderTop: i === 0 ? undefined : hairline,
                fontSize: 12,
              }}
            >
              <span style={{ ...ellipsis, color: 'var(--wb-text-secondary)' }} title={repo.name}>
                {labelOf(repo, data.account)}
              </span>
              <span
                style={{
                  ...number,
                  color: down ? BAD : r.total === 0 ? 'var(--wb-text-muted)' : 'var(--wb-text)',
                }}
              >
                {r.total === 0
                  ? 'No runners'
                  : `${String(r.online)} of ${String(r.total)} online${r.busy > 0 ? ` · ${String(r.busy)} busy` : ''}`}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** A repository's pull requests: its name and counts, the open ones, the merged ones folded. */
function RepoPart({
  repo,
  label,
  now,
  formats,
}: {
  repo: Repo
  label: string
  now: number
  formats: Formats
}) {
  const [merged, setMerged] = useState(false)
  // As the tile counts them: a draft's failing checks show on its row, never in the count.
  const failing = repo.open.filter(countsAsFailing).length
  const counts: ReactNode[] = []
  if (repo.open.length > 0) {
    counts.push(
      <>
        <Num>{repo.open.length}</Num> open
      </>,
    )
  }
  if (repo.merged.length > 0) {
    counts.push(
      <>
        <Num>{repo.merged.length}</Num> merged today
      </>,
    )
  }
  if (failing > 0) {
    counts.push(
      <span style={{ color: BAD }}>
        <Num>{failing}</Num> failing
      </span>,
    )
  }
  return (
    <section aria-label={repo.name} data-repo={repo.name} style={{ minWidth: 0 }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          gap: '2px 10px',
          paddingBottom: 6,
        }}
      >
        <a
          href={repo.url}
          {...out}
          title={repo.name}
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--wb-text)',
            textDecoration: 'none',
            overflowWrap: 'anywhere',
          }}
        >
          {label}
        </a>
        <span style={muted}>
          <Dots parts={counts} />
        </span>
      </header>
      <ul style={list}>
        {repo.open.map((p) => (
          <PullRow key={p.number} pull={p} now={now} formats={formats} />
        ))}
      </ul>
      {repo.merged.length > 0 && (
        <div style={{ borderTop: hairline, paddingTop: 4 }}>
          <Button
            style={quiet}
            aria-expanded={merged}
            onClick={() => {
              setMerged(!merged)
            }}
          >
            <span aria-hidden>{merged ? '▾' : '▸'}</span> Merged today (
            <Num>{repo.merged.length}</Num>)
          </Button>
          {merged && (
            <ul style={list} data-merged="">
              {repo.merged.map((p) => (
                <PullRow key={p.number} pull={p} now={now} formats={formats} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

/** The checks' mark: red only when failing; nothing when there are none. */
function ChecksMark({ checks }: { checks: Checks }) {
  if (checks === 'none') return null
  const c = CHECKS[checks]
  return (
    <span
      role="img"
      aria-label={c.label}
      title={c.label}
      data-checks-mark={checks}
      style={{ width: 14, textAlign: 'center', fontSize: 12, color: c.color }}
    >
      {c.glyph}
    </span>
  )
}

/**
 * A pull request: its number, its title as the link, a Draft tag, the checks' mark and its age
 * (since it merged, for a merged one); under it one muted line with the branch and the summary.
 */
function PullRow({ pull, now, formats }: { pull: Pull; now: number; formats: Formats }) {
  const since = pull.mergedAt ?? pull.openedAt
  const sinceWord = pull.mergedAt === null ? 'Opened' : 'Merged'
  return (
    <li
      data-pull={pull.number}
      data-checks={pull.checks}
      style={{
        display: 'grid',
        gridTemplateColumns: '52px minmax(0, 1fr) auto',
        columnGap: 8,
        rowGap: 2,
        padding: '7px 0',
        borderTop: hairline,
        minWidth: 0,
      }}
    >
      <span style={{ ...number, fontSize: 12, color: 'var(--wb-text-muted)', paddingTop: 1 }}>
        #{pull.number}
      </span>
      <a
        href={pull.url}
        {...out}
        title={pull.title}
        style={{
          minWidth: 0,
          fontSize: 13,
          lineHeight: 1.35,
          color: 'var(--wb-text)',
          textDecoration: 'none',
          overflowWrap: 'anywhere',
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
          overflow: 'hidden',
        }}
      >
        {pull.title}
      </a>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, paddingTop: 1 }}>
        {pull.draft && (
          <span
            style={{
              fontSize: 10.5,
              lineHeight: '15px',
              padding: '0 5px',
              border: '1px solid var(--wb-control-border)',
              borderRadius: 4,
              color: 'var(--wb-text-muted)',
            }}
          >
            Draft
          </span>
        )}
        <ChecksMark checks={pull.checks} />
        <span
          title={`${sinceWord} ${formats.full.format(Date.parse(since))}`}
          style={{
            ...number,
            minWidth: 28,
            textAlign: 'right',
            fontSize: 12,
            color: 'var(--wb-text-muted)',
          }}
        >
          {age(since, now)}
        </span>
      </span>
      <p
        style={{ ...muted, ...ellipsis, gridColumn: '2 / 4' }}
        title={pull.summary === '' ? pull.branch : `${pull.branch} · ${pull.summary}`}
      >
        <span style={number}>{pull.branch}</span>
        {pull.summary !== '' && <> · {pull.summary}</>}
      </p>
    </li>
  )
}

/** The repositories to watch, folded: one `account/name` a line; empty watches the recent ones. */
function Watch({ settings, onSaved }: { settings: Settings; onSaved: (s: Snapshot) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <section aria-label="Repositories" style={{ borderTop: hairline, paddingTop: 6 }}>
      <Button
        style={quiet}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
        }}
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span> Repositories
      </Button>
      {open && (
        <WatchForm
          settings={settings}
          onSaved={(s) => {
            onSaved(s)
            setOpen(false)
          }}
        />
      )}
    </section>
  )
}

/** "account/name" from a line, a github.com link or a clone URL; "" for a blank line. */
const repoOf = (line: string) =>
  line
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')

function WatchForm({ settings, onSaved }: { settings: Settings; onSaved: (s: Snapshot) => void }) {
  // Read once as the fold opens, so a look arriving while the owner types keeps their words.
  const [text, setText] = useState(() => settings.repos.join('\n'))
  const [refusal, setRefusal] = useState<string | null>(null)
  const save = useAction(setSettings, { invalidates: [status] })
  const submit = () => {
    const repos = [...new Set(text.split(/\r?\n/).map(repoOf))].filter((r) => r !== '')
    const wrong = repos.filter((r) => !RepoName.safeParse(r).success)
    if (wrong.length > 0) {
      setRefusal(`Not a repository: ${wrong.slice(0, 3).join(', ')}`)
      return
    }
    if (repos.length > MAX_REPOS) {
      setRefusal(`At most ${String(MAX_REPOS)} repositories.`)
      return
    }
    setRefusal(null)
    save.mutate(
      { repos },
      {
        onSuccess: onSaved,
        onError: (err: CoreError) => {
          setRefusal(err.message === '' ? "Couldn't save the repositories." : err.message)
        },
      },
    )
  }
  return (
    <form
      style={{ display: 'grid', gap: 6, marginTop: 6 }}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label style={muted} htmlFor="github-repos">
        One <span style={number}>account/name</span> a line. Empty watches the ones pushed to in the
        last 14 days.
      </label>
      <textarea
        id="github-repos"
        rows={4}
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
          setRefusal(null)
        }}
        style={{
          ...number,
          boxSizing: 'border-box',
          width: '100%',
          minWidth: 0,
          padding: '6px 8px',
          fontSize: 12,
          resize: 'vertical',
          color: 'var(--wb-text)',
          background: 'var(--wb-control-bg)',
          border: '1px solid var(--wb-control-border)',
          borderRadius: 'var(--wb-control-radius)',
        }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        {refusal !== null && (
          <span role="alert" style={{ fontSize: 12, color: BAD }}>
            {refusal}
          </span>
        )}
      </div>
    </form>
  )
}
