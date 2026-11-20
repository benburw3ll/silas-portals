// The Usage widget: a block per account (Codex, Claude) with its two bars, and the AI budget
// block, fed by usage.status and kept live by usage.updated every minute.
import { useConnection, useLatest, useOwner, useQuery } from '@silas/sdk/react'
import {
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  levelTone,
  ProgressBar,
  StaleBadge,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { status, updated, type PlanWindow, type UsageStatus } from '../contract.ts'
import { formatCountdown, formatWhen, spend, usd } from './format.ts'

/** A status older than this means updates have stopped. */
const STALE_AFTER_MS = 3 * 60_000
/** The line under a window with no numbers. */
const NO_DATA = 'No data yet'

/** The current time, ticking every `ms`, for countdowns. */
function useNow(ms: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => {
      setNow(new Date())
    }, ms)
    return () => {
      clearInterval(t)
    }
  }, [ms])
  return now
}

const newer = (a: UsageStatus | undefined, b: UsageStatus | undefined) =>
  a === undefined ? b : b === undefined ? a : Date.parse(b.at) >= Date.parse(a.at) ? b : a

/** A block's dot: the tone of the lower of its windows, neutral with no data. */
function blockTone(windows: readonly (PlanWindow | null)[]): Tone {
  const left = windows.filter((w) => w !== null).map((w) => w.leftPct)
  return left.length === 0 ? 'neutral' : levelTone(Math.min(...left))
}

/** The compact line: Claude's 5-hour window left and when it resets. */
function compactLine(
  data: UsageStatus | undefined,
  offline: boolean,
  now: Date,
  tz: string | undefined,
): CompactLine {
  const w = data?.claude.fiveHour ?? null
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (w === null) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  const reset = new Date(w.resetsAt)
  const state =
    w.leftPct >= 1
      ? `Resets ${formatWhen(reset, now, tz)}`
      : reset > now
        ? `Unlocks in ${formatCountdown(reset.getTime() - now.getTime())}`
        : 'Unlocked'
  return { value: `${String(w.leftPct)}%`, state, tone: levelTone(w.leftPct) }
}

export default function UsageWidget() {
  const fetched = useQuery(status, {})
  const live = useLatest(updated)
  const owner = useOwner()
  const offline = useConnection() === 'offline'
  const now = useNow(1000)
  const data = newer(fetched.data, live?.payload)
  const tz = owner?.timeZone
  const codex = [data?.codex.fiveHour ?? null, data?.codex.weekly ?? null] as const
  const claude = [data?.claude.fiveHour ?? null, data?.claude.weekly ?? null] as const
  // Claude's numbers come from a file Claude Code's status line writes; before it exists, say so.
  const claudeRead = data?.claude.updatedAt != null
  const claudeEmpty =
    data === undefined || claudeRead ? NO_DATA : "Waiting for Claude Code's status line"
  return (
    <WidgetFrame
      family="glass"
      title="Usage"
      width={340}
      subtitle={
        data === undefined ? 'Loading…' : `Updated ${formatWhen(new Date(data.at), now, tz)}`
      }
      compact={compactLine(data, offline, now, tz)}
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(data.at)}
          staleAfterMs={STALE_AFTER_MS}
          offline={offline}
          now={now}
        />
      }
    >
      <Card title="Codex" accent={blockTone(codex)}>
        <Limit label="5-hour window" window={codex[0]} now={now} tz={tz} />
        <Limit label="Weekly" window={codex[1]} now={now} tz={tz} />
      </Card>
      <Card
        title="Claude"
        accent={blockTone(claude)}
        {...(data?.claude.stale === true ? { aside: <Chip tone="warn">Stale</Chip> } : {})}
      >
        {/* A file that was read with no 5-hour window is a plan without one: no row for it (#839). */}
        {!(claudeRead && claude[0] === null) && (
          <Limit label="5-hour window" window={claude[0]} now={now} tz={tz} empty={claudeEmpty} />
        )}
        <Limit label="Weekly" window={claude[1]} now={now} tz={tz} empty={claudeEmpty} />
      </Card>
      <Card title="AI budget" accent={data === undefined ? 'neutral' : levelTone(data.api.leftPct)}>
        {data === undefined ? (
          <ProgressBar label="Daily / monthly caps" value={null} valueText="n/a" />
        ) : (
          <ApiBudget api={data.api} />
        )}
      </Card>
    </WidgetFrame>
  )
}

/** "Resets at 11:30 PM" today, "Resets Mon 9:00 AM" on another day. */
function resetsLine(reset: Date, now: Date, tz: string | undefined): string {
  const when = formatWhen(reset, now, tz)
  return /^\d/.test(when) ? `Resets at ${when}` : `Resets ${when}`
}

function Limit(props: {
  label: string
  window: PlanWindow | null
  now: Date
  tz: string | undefined
  /** The line under an empty window. */
  empty?: string
}) {
  const { label, window: w, now, tz } = props
  if (w === null) {
    return <ProgressBar label={label} value={null} valueText="n/a" meta={props.empty ?? NO_DATA} />
  }
  const reset = new Date(w.resetsAt)
  let meta: ReactNode
  if (w.leftPct >= 1) meta = resetsLine(reset, now, tz)
  else if (reset > now) {
    meta = (
      <>
        <span aria-hidden>🔒 </span>
        {`Locked, unlocks in ${formatCountdown(reset.getTime() - now.getTime())}`}
      </>
    )
  } else meta = 'Unlocked'
  return (
    <ProgressBar
      label={label}
      value={w.leftPct}
      valueText={`${String(w.leftPct)}% left`}
      meta={meta}
    />
  )
}

const BLOCKED = {
  daily: '🔒 Daily AI cap reached · resets at midnight',
  monthly: '🔒 Monthly AI cap reached · resets next month',
  total: '🔒 Total AI cap reached',
} as const

function ApiBudget({ api }: { api: UsageStatus['api'] }) {
  const spent = `${spend(api.today)} today of ${usd(api.caps.dailyUsd)} · ${usd(api.month)} month of ${usd(api.caps.monthlyUsd)} · ${String(api.todayCalls)} calls today`
  const meta =
    api.blockedBy !== null
      ? BLOCKED[api.blockedBy]
      : api.near !== null
        ? `⚠ Past ${String(api.caps.warnPct)}% of the ${api.near} cap · ${spent}`
        : spent
  return (
    <ProgressBar
      label={api.caps.totalUsd === null ? 'Daily / monthly caps' : 'Daily / monthly / total caps'}
      value={api.leftPct}
      valueText={`${String(api.leftPct)}% left`}
      meta={meta}
    />
  )
}
