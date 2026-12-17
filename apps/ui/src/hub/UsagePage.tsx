import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, ProgressBar, Stat, type Tone } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { AiCaps, AiUsage, coreKey, Plugins, useCoreGet, usd } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const USAGE = '/v1/ai/usage'
const CAPS = '/v1/ai/caps'

/**
 * A cap's bar (#818): it fills as money is spent, so nothing spent is an empty bar and the cap is
 * a full one. Quiet under the warning line, amber from it, red at the cap; never green. A cap of
 * zero is the owner's own "off": a full bar, and quiet.
 */
export function capBar(
  spent: number,
  cap: number,
  warnPct: number,
): { value: number; tone: Tone; near: boolean } {
  const value = cap > 0 ? Math.min(100, Math.max(0, (spent / cap) * 100)) : 100
  const near = cap > 0 && spent >= (cap * warnPct) / 100
  const tone = cap <= 0 ? 'neutral' : spent >= cap ? 'bad' : near ? 'warn' : 'neutral'
  return { value, tone, near }
}

/**
 * A ledger source in the owner's words (#867). Core keys every caller `core:<caller>` (`coreSource`
 * in its ledger): a portal's id gives the portal's name, the assistant is Silas, and any other
 * key is null, which shows as it is.
 */
export function callerName(source: string, names: ReadonlyMap<string, string>): string | null {
  const id = source.startsWith('core:') ? source.slice('core:'.length) : source
  return id === 'assistant' ? 'Silas' : (names.get(id) ?? null)
}

/** AI spend against the home's caps, from the ledger the caps count, and the caps to edit. */
export function UsagePage() {
  const usage = useCoreGet(USAGE, AiUsage)
  const loaded = useCoreGet('/v1/plugins', Plugins)
  const names = new Map((loaded.data?.plugins ?? []).map((p) => [p.id, p.name]))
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
      <LoadLine read={usage} />
      {u !== undefined && (
        <div className={styles.cards}>
          <Card title="AI caps">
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
              {/* All time beside all time: the calls sit with the total, not under today. */}
              <div className={styles.row}>
                {u.caps.totalUsd === null ? (
                  <Stat label="In total" value={usd(u.spend.total)} sub="no total cap" />
                ) : (
                  <ProgressBar
                    label="In total"
                    valueText={`${usd(u.spend.total)} of ${usd(u.caps.totalUsd)}`}
                    {...bar(u.spend.total, u.caps.totalUsd, u.caps.warnPct)}
                  />
                )}
                <Stat label="Calls" value={String(u.spend.calls)} sub="all time" />
              </div>
              <p className={styles.hint}>
                Each caller may spend {usd(u.caps.callerDailyUsd)} a day.
              </p>
            </div>
          </Card>
          <Card title="Today by caller">
            <ul className={styles.list}>
              {/* By name, the largest first (#867); a key with no name shows as it is. */}
              {Object.entries(u.spend.todayBySource)
                .sort(([, a], [, b]) => b - a)
                .map(([source, spent]) => (
                  <li key={source}>
                    <span>
                      {callerName(source, names) ?? <span className={styles.num}>{source}</span>}
                    </span>
                    <span className={styles.num}>{usd(spent)}</span>
                  </li>
                ))}
              {Object.keys(u.spend.todayBySource).length === 0 && (
                <li className={styles.muted}>No calls today. Silas is saving his pennies.</li>
              )}
            </ul>
            {/* Only while a call holds money against the caps: $0.00 reserved says nothing. */}
            {u.reservedUsd > 0 && (
              <div className={styles.row}>
                <Stat label="In progress" value={usd(u.reservedUsd)} sub="reserved" />
              </div>
            )}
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

/**
 * What the form refuses before anything is sent (#865), in its own words: a cap below zero, or a
 * warning share that isn't a whole number from 1 to 100. Null: core's own limits decide.
 */
export function outOfRange(caps: AiCaps): string | null {
  for (const field of ['dailyUsd', 'monthlyUsd', 'totalUsd', 'callerDailyUsd'] as const) {
    const value = caps[field]
    if (value !== null && value < 0) return `${LABELS[field]}: can't be below 0.`
  }
  const pct = caps.warnPct
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
    return `${LABELS.warnPct}: a whole number from 1 to 100.`
  }
  return null
}

/**
 * Core's refusal in the form's words (#865): the field's label in place of its key in
 * `AI cap "dailyUsd": …`, and a limit said plainly ("can't be above 50").
 */
export function capsRefusal(message: string): string {
  return message
    .replace(/^AI cap "(\w+)": /, (all, field: string) =>
      Object.hasOwn(LABELS, field) ? `${LABELS[field as keyof CapsDraft]}: ` : all,
    )
    .replace(/Too big: expected number to be <=([\d.]*\d)/, "can't be above $1")
    .replace(/Too small: expected number to be >=([\d.]*\d)/, "can't be below $1")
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
    const refused = outOfRange(caps)
    if (refused !== null) {
      setInvalid(refused)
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
    <Card title="Change caps">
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
                  setInvalid(null)
                  // A save in flight keeps its button busy.
                  if (!save.isPending) save.reset()
                  setDraft((d) => ({ ...d, [field]: value }))
                }}
              />
            </label>
          ))}
        </div>
        <p className={styles.hint}>Leave the total cap empty for none.</p>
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
                {capsRefusal(save.error.message)}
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
