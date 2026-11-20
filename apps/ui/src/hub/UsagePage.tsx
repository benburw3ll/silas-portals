import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, ProgressBar, Stat, type Tone } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { AiCaps, AiUsage, coreKey, useCoreGet, usd } from './api.ts'
import styles from './Hub.module.css'

const USAGE = '/v1/ai/usage'
const CAPS = '/v1/ai/caps'

/**
 * A cap's bar (#818): it fills as money is spent, so nothing spent is an empty bar and the cap is
 * a full one. Quiet under the warning line, amber from it, red at the cap; never green. A cap of
 * zero is reached with nothing spent.
 */
export function capBar(
  spent: number,
  cap: number,
  warnPct: number,
): { value: number; tone: Tone; near: boolean } {
  const value = cap > 0 ? Math.min(100, Math.max(0, (spent / cap) * 100)) : 100
  const near = cap > 0 && spent >= (cap * warnPct) / 100
  return { value, tone: spent >= cap ? 'bad' : near ? 'warn' : 'neutral', near }
}

/** AI spend against the home's caps, from the ledger the caps count, and the caps to edit. */
export function UsagePage() {
  const usage = useCoreGet(USAGE, AiUsage)
  const u = usage.data
  /** The bar's fill, its tone and, past the warning line, the line under it. */
  const bar = (spent: number, cap: number, warnPct: number) => {
    const { value, tone, near } = capBar(spent, cap, warnPct)
    return {
      value,
      tone,
      ...(near ? { meta: `Past ${String(warnPct)}% of this cap.` } : {}),
    }
  }
  return (
    <>
      <h1>Usage</h1>
      <p className={styles.lead}>Claude spend against your caps.</p>
      {usage.error !== null && <p className={styles.error}>{usage.error.message}</p>}
      {u !== undefined && (
        <div className={styles.cards}>
          <Card title="AI caps" accent="warn">
            <div className={styles.stack}>
              <ProgressBar
                label="Today"
                valueText={`${usd(u.spend.today)} of ${usd(u.caps.dailyUsd)}`}
                {...bar(u.spend.today, u.caps.dailyUsd, u.caps.warnPct)}
              />
              <ProgressBar
                label="This month"
                valueText={`${usd(u.spend.month)} of ${usd(u.caps.monthlyUsd)}`}
                {...bar(u.spend.month, u.caps.monthlyUsd, u.caps.warnPct)}
              />
              {u.caps.totalUsd === null ? (
                <Stat label="In total" value={usd(u.spend.total)} sub="no total cap" />
              ) : (
                <ProgressBar
                  label="In total"
                  valueText={`${usd(u.spend.total)} of ${usd(u.caps.totalUsd)}`}
                  {...bar(u.spend.total, u.caps.totalUsd, u.caps.warnPct)}
                />
              )}
              <p className={styles.hint}>
                Each caller may spend {usd(u.caps.callerDailyUsd)} a day.
              </p>
            </div>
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
                <li className={styles.muted}>No calls today. Silas is saving his pennies.</li>
              )}
            </ul>
            <div className={styles.row}>
              <Stat label="Calls" value={String(u.spend.calls)} sub="all time" />
              <Stat label="In progress" value={usd(u.reservedUsd)} sub="reserved" />
            </div>
          </Card>
          <CapsForm initial={u.caps} />
        </div>
      )}
    </>
  )
}

interface CapsDraft {
  dailyUsd: string
  monthlyUsd: string
  /** Empty: no total cap. */
  totalUsd: string
  callerDailyUsd: string
  warnPct: string
}

const draftOf = (caps: AiCaps): CapsDraft => ({
  dailyUsd: String(caps.dailyUsd),
  monthlyUsd: String(caps.monthlyUsd),
  totalUsd: caps.totalUsd === null ? '' : String(caps.totalUsd),
  callerDailyUsd: String(caps.callerDailyUsd),
  warnPct: String(caps.warnPct),
})

const LABELS: Record<keyof CapsDraft, string> = {
  dailyUsd: 'Daily cap ($)',
  monthlyUsd: 'Monthly cap ($)',
  totalUsd: 'Total cap ($)',
  callerDailyUsd: 'Per caller, a day ($)',
  warnPct: 'Warn at (% of a cap)',
}

/** The draft as caps, or the label of the first field that isn't a number. */
function parseDraft(draft: CapsDraft): AiCaps | string {
  const num = (field: keyof CapsDraft): number | null => {
    const text = draft[field].trim().replace(/^\$/, '')
    const n = text === '' ? NaN : Number(text)
    return Number.isFinite(n) ? n : null
  }
  const total = draft.totalUsd.trim() === '' ? null : num('totalUsd')
  if (draft.totalUsd.trim() !== '' && total === null) return LABELS.totalUsd
  const caps = {
    dailyUsd: num('dailyUsd'),
    monthlyUsd: num('monthlyUsd'),
    callerDailyUsd: num('callerDailyUsd'),
    warnPct: num('warnPct'),
  }
  for (const [field, value] of Object.entries(caps)) {
    if (value === null) return LABELS[field as keyof CapsDraft]
  }
  return { ...(caps as Omit<AiCaps, 'totalUsd'>), totalUsd: total }
}

/** The caps a change raises, as "Monthly cap: $15.00 → $20.00". */
function raises(before: AiCaps, after: AiCaps): string[] {
  const out: string[] = []
  const money = (label: string, a: number | null, b: number | null) => {
    const up = b === null ? a !== null : a !== null && b > a
    if (up) out.push(`${label}: ${a === null ? 'none' : usd(a)} → ${b === null ? 'none' : usd(b)}`)
  }
  money('Daily cap', before.dailyUsd, after.dailyUsd)
  money('Monthly cap', before.monthlyUsd, after.monthlyUsd)
  money('Total cap', before.totalUsd, after.totalUsd)
  money('Per caller', before.callerDailyUsd, after.callerDailyUsd)
  return out
}

/**
 * Edits the home's caps; a raise asks to confirm first. The next AI call uses them. Only the fields
 * edited here are sent, so a change made meanwhile with the command line stays.
 */
function CapsForm({ initial }: { initial: AiCaps }) {
  const client = useCore()
  const queryClient = useQueryClient()
  /** The caps the draft started from: what was loaded, or last saved here. */
  const [base, setBase] = useState(() => draftOf(initial))
  const [draft, setDraft] = useState(base)
  const [pending, setPending] = useState<{ patch: Partial<AiCaps>; raised: string[] } | null>(null)
  const [invalid, setInvalid] = useState<string | null>(null)
  const save = useMutation<AiCaps, CoreError, Partial<AiCaps>>({
    mutationFn: (body) => client.request('PATCH', CAPS, AiCaps, { body }),
    onSuccess: (saved) => {
      setPending(null)
      setBase(draftOf(saved))
      setDraft(draftOf(saved))
      void queryClient.invalidateQueries({ queryKey: coreKey(USAGE) })
    },
  })
  const onSubmit = (e: SyntheticEvent) => {
    e.preventDefault()
    setInvalid(null)
    const caps = parseDraft(draft)
    if (typeof caps === 'string') {
      setInvalid(`${caps}: not a number.`)
      return
    }
    const patch: Partial<AiCaps> = {}
    for (const field of Object.keys(LABELS) as (keyof CapsDraft)[]) {
      if (draft[field] !== base[field]) Object.assign(patch, { [field]: caps[field] })
    }
    // A raise is judged against the caps as they are now, not as this page loaded them.
    const raised = raises(initial, { ...initial, ...patch })
    if (raised.length > 0) setPending({ patch, raised })
    else save.mutate(patch)
  }
  return (
    <Card title="Change caps" accent="gold">
      <form className={styles.form} onSubmit={onSubmit}>
        <div className={styles.row}>
          {(Object.keys(LABELS) as (keyof CapsDraft)[]).map((field) => (
            <label key={field} className={styles.field}>
              {LABELS[field]}
              <input
                inputMode="decimal"
                value={draft[field]}
                // Empty is the total cap's "none"; the others always hold a number.
                placeholder={field === 'totalUsd' ? 'None' : undefined}
                onChange={(e) => {
                  const value = e.currentTarget.value
                  setPending(null)
                  save.reset()
                  setDraft((d) => ({ ...d, [field]: value }))
                }}
              />
            </label>
          ))}
        </div>
        {pending === null ? (
          <div className={styles.actions}>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save caps
            </Button>
            {save.isSuccess && <span className={styles.ok}>Saved.</span>}
            {invalid !== null && (
              <span className={styles.error} role="alert">
                {invalid}
              </span>
            )}
            {save.error !== null && (
              <span className={styles.error} role="alert">
                {save.error.message}
              </span>
            )}
          </div>
        ) : (
          <div className={styles.form} role="alertdialog" aria-label="Raise the AI caps?">
            <p>This lets Silas spend more:</p>
            <ul className={styles.list}>
              {pending.raised.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div className={styles.actions}>
              <Button
                variant="primary"
                disabled={save.isPending}
                onClick={() => {
                  save.mutate(pending.patch)
                }}
              >
                Raise the caps
              </Button>
              <Button
                onClick={() => {
                  setPending(null)
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </form>
    </Card>
  )
}
