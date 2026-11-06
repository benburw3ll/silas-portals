// The Usage widget: v0.1's three sections (Codex, Claude, Claude API), fed by usage.status
// and kept live by usage.updated every minute.
import { useConnection, useLatest, useOwner, useQuery } from '@silas/sdk/react'
import { Card, ProgressBar, StaleBadge, WidgetFrame } from '@silas/ui'
import { useEffect, useState } from 'react'
import { status, updated, type PlanWindow, type UsageStatus } from '../contract.ts'
import { formatCountdown, formatWhen, usd } from './format.ts'

/** v0.1's section colours: Codex's green, Claude's clay, the API's orange. */
const ACCENT = { codex: '#10a37f', claude: '#cc785c', api: '#d97757' } as const
/** A status older than this means updates have stopped. */
const STALE_AFTER_MS = 3 * 60_000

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

export default function UsageWidget() {
  const fetched = useQuery(status, {})
  const live = useLatest(updated)
  const owner = useOwner()
  const offline = useConnection() === 'offline'
  const now = useNow(1000)
  const data = newer(fetched.data, live?.payload)
  const tz = owner?.timeZone
  return (
    <WidgetFrame
      family="glass"
      title="Usage"
      width={340}
      subtitle={
        data === undefined ? 'Loading…' : `Updated ${formatWhen(new Date(data.at), now, tz)}`
      }
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(data.at)}
          staleAfterMs={STALE_AFTER_MS}
          offline={offline}
          now={now}
        />
      }
    >
      <Card title="Codex" accent={ACCENT.codex}>
        <Limit label="5-hour window" window={data?.codex.fiveHour ?? null} now={now} tz={tz} />
        <Limit label="Weekly" window={data?.codex.weekly ?? null} now={now} tz={tz} />
      </Card>
      <Card title="Claude" accent={ACCENT.claude}>
        <Limit
          label="5-hour window"
          window={data?.claude.fiveHour ?? null}
          now={now}
          tz={tz}
          stale={data?.claude.stale ?? false}
        />
        <Limit
          label="Weekly"
          window={data?.claude.weekly ?? null}
          now={now}
          tz={tz}
          stale={data?.claude.stale ?? false}
        />
      </Card>
      <Card title="Claude API" accent={ACCENT.api}>
        {data === undefined ? (
          <ProgressBar label="AI budget (daily / monthly caps)" value={null} valueText="n/a" />
        ) : (
          <ApiBudget api={data.api} />
        )}
      </Card>
    </WidgetFrame>
  )
}

function Limit(props: {
  label: string
  window: PlanWindow | null
  now: Date
  tz: string | undefined
  stale?: boolean
}) {
  const { label, window: w, now, tz, stale = false } = props
  if (w === null) {
    return <ProgressBar label={label} value={null} valueText="n/a" meta="No data yet" />
  }
  const reset = new Date(w.resetsAt)
  let meta: string
  if (w.leftPct >= 1) meta = `Resets ${formatWhen(reset, now, tz)}${stale ? ' · stale' : ''}`
  else if (reset > now) meta = `🔒 Unlocks in ${formatCountdown(reset.getTime() - now.getTime())}`
  else meta = 'Unlocked ✓'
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
  const spend = `${usd(api.today, 3)} today of ${usd(api.caps.dailyUsd)} · ${usd(api.month)} month of ${usd(api.caps.monthlyUsd)} · ${String(api.todayCalls)} calls today`
  const meta =
    api.blockedBy !== null
      ? BLOCKED[api.blockedBy]
      : api.near !== null
        ? `⚠ Past ${String(api.caps.warnPct)}% of the ${api.near} cap · ${spend}`
        : spend
  return (
    <ProgressBar
      label={
        api.caps.totalUsd === null
          ? 'AI budget (daily / monthly caps)'
          : 'AI budget (daily / monthly / total caps)'
      }
      value={api.leftPct}
      valueText={`${String(api.leftPct)}% left`}
      meta={meta}
    />
  )
}
