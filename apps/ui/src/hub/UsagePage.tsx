import { Card, ProgressBar, Stat } from '@widgetbutler/ui'
import { AiUsage, useCoreGet, usd } from './api.ts'
import styles from './Hub.module.css'

/** AI spend against the caps, from the ledger the caps count. */
export function UsagePage() {
  const usage = useCoreGet('/v1/ai/usage', AiUsage)
  const u = usage.data
  const left = (spent: number, cap: number) =>
    cap > 0 ? Math.max(0, 100 - (spent / cap) * 100) : 0
  return (
    <>
      <h1>Usage</h1>
      <p className={styles.lead}>
        Claude spend against your caps
        {u !== undefined && (u.ledger === 'legacy' ? ', shared with v0.1.' : '.')}
      </p>
      {usage.error !== null && <p className={styles.error}>{usage.error.message}</p>}
      {u !== undefined && (
        <div className={styles.grid}>
          <Card title="AI caps" accent="warn">
            <ProgressBar
              label="Today"
              value={left(u.spend.today, u.caps.dailyUsd)}
              valueText={`${usd(u.spend.today)} of ${usd(u.caps.dailyUsd)}`}
            />
            <ProgressBar
              label="This month"
              value={left(u.spend.month, u.caps.monthlyUsd)}
              valueText={`${usd(u.spend.month)} of ${usd(u.caps.monthlyUsd)}`}
            />
            <ProgressBar
              label="In total"
              value={left(u.spend.total, u.caps.totalUsd)}
              valueText={`${usd(u.spend.total)} of ${usd(u.caps.totalUsd)}`}
              meta={`Each plugin may spend ${usd(u.caps.callerDailyUsd)} a day.`}
            />
          </Card>
          <Card title="Today by caller" accent="info">
            <ul className={styles.list}>
              {Object.entries(u.spend.todayBySource).map(([source, spent]) => (
                <li key={source}>
                  <span>{source}</span>
                  <span>{usd(spent)}</span>
                </li>
              ))}
              {Object.keys(u.spend.todayBySource).length === 0 && (
                <li className={styles.muted}>No calls today.</li>
              )}
            </ul>
            <div className={styles.row}>
              <Stat label="Calls" value={String(u.spend.calls)} sub="all time" />
              <Stat label="In progress" value={usd(u.reservedUsd)} sub="reserved" />
            </div>
          </Card>
        </div>
      )}
    </>
  )
}
