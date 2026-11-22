// Silas's plan under the prompt (#976, ADR-0049): its read-back, then every entry it would make,
// grouped under each portal's name. An entry is a ticked box, the action's label and its input as
// "field: value" rows. What is shown as "will be saved" is each item's `input` from core, never
// Silas's words, and the page only ticks and unticks: it never edits an input. One gold button
// saves what is left ticked; nothing is saved before it.
import { Button } from '@silas/ui'
import { z } from 'zod'
import { LightMarkdown } from './markdown.tsx'
import styles from './Bar.module.css'

export const PlanItem = z.object({
  n: z.number(),
  portal: z.string(),
  portalName: z.string(),
  action: z.string(),
  label: z.string(),
  input: z.unknown(),
})
export type PlanItem = z.infer<typeof PlanItem>

export const PlanAnswer = z.object({
  text: z.string(),
  usd: z.number(),
  plan: z
    .object({ id: z.number(), expires: z.string(), items: z.array(PlanItem).min(1) })
    .nullable(),
})

export const PlanRun = z.object({
  results: z.array(z.object({ n: z.number(), ok: z.boolean(), message: z.string() })),
})

/** A plan as the prompt holds it: what core answered, what is ticked, and what a Save came to. */
export interface PlanState {
  /** The line that asked for it: "Ask again" sends it again. */
  line: string
  text: string
  usd: number
  id: number
  expires: string
  items: PlanItem[]
  ticked: readonly number[]
  saving: boolean
  /** Each kept item's result after a Save; null before one. */
  results: ReadonlyMap<number, { ok: boolean; message: string }> | null
  /** Core no longer has it: used, cancelled or past its time. */
  gone: boolean
  /** A Save that failed some other way, in core's words. */
  error: string | null
}

export const GONE_LINE = 'That plan was already used or has run out. Nothing more was saved.'
export const LEFT_OUT = 'Left out'

/** One row of an input: a field and its value, indented under the field that holds it. */
export interface InputRow {
  depth: number
  field: string
  /** Null for a field whose value is the rows under it. */
  value: string | null
}

const plain = (v: unknown): v is string | number | boolean | null | undefined =>
  v === null || typeof v !== 'object'
const said = (v: string | number | boolean | null | undefined): string =>
  v === null || v === undefined ? '—' : String(v)

/**
 * An input as rows, every field shown and none cut: a plain value beside its field, a list of
 * plain values on one row, and anything nested as indented rows under its field (a list's items
 * by number).
 */
export function inputRows(input: unknown, depth = 0): InputRow[] {
  if (plain(input)) return input == null ? [] : [{ depth, field: 'value', value: said(input) }]
  const entries: [string, unknown][] = Array.isArray(input)
    ? input.map((v, i) => [String(i + 1), v as unknown])
    : Object.entries(input)
  return entries.flatMap(([field, v]): InputRow[] => {
    if (plain(v)) return [{ depth, field, value: said(v) }]
    if (Array.isArray(v) && v.every(plain)) {
      return [{ depth, field, value: v.length === 0 ? '—' : v.map(said).join(', ') }]
    }
    return [{ depth, field, value: null }, ...inputRows(v, depth + 1)]
  })
}

const cost = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`

/** "14:05", in this machine's zone and its own way of writing a time. */
export const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The portals' names in the order Silas first asked of each, with their items. */
export function byPortal(items: readonly PlanItem[]): { name: string; items: PlanItem[] }[] {
  const groups = new Map<string, { name: string; items: PlanItem[] }>()
  for (const item of items) {
    const group = groups.get(item.portal) ?? { name: item.portalName, items: [] }
    group.items.push(item)
    groups.set(item.portal, group)
  }
  return [...groups.values()]
}

export function PlanView({
  plan,
  onTick,
  onSave,
  onCancel,
  onAgain,
}: {
  plan: PlanState
  onTick: (n: number, ticked: boolean) => void
  onSave: () => void
  onCancel: () => void
  onAgain: () => void
}) {
  const { results } = plan
  const open = results === null && !plan.gone
  const kept = plan.ticked.length
  const done = results === null ? 0 : [...results.values()].filter((r) => r.ok).length
  const failed = results === null ? 0 : results.size - done
  const left = plan.items.length - (results?.size ?? 0)
  return (
    <section className={styles.plan} aria-label="Silas’s plan">
      <LightMarkdown text={plan.text} />
      {byPortal(plan.items).map((group) => (
        <div key={group.name} role="group" aria-label={group.name} className={styles.portalGroup}>
          <h3 className={styles.cap}>{group.name}</h3>
          {group.items.map((item) => {
            const result = results?.get(item.n)
            const ticked = plan.ticked.includes(item.n)
            return (
              <div key={item.n} className={styles.item} data-ticked={ticked}>
                <label className={styles.itemHead}>
                  <input
                    type="checkbox"
                    checked={ticked}
                    disabled={!open || plan.saving}
                    onChange={(e) => {
                      onTick(item.n, e.currentTarget.checked)
                    }}
                  />
                  <span className={styles.itemLabel}>{item.label}</span>
                  {results !== null && (
                    <span
                      className={styles.itemResult}
                      data-tone={result === undefined ? 'left' : result.ok ? 'done' : 'bad'}
                    >
                      {result === undefined ? LEFT_OUT : result.message}
                    </span>
                  )}
                </label>
                <ItemInput item={item} />
              </div>
            )
          })}
        </div>
      ))}
      {plan.gone ? (
        <div className={styles.planFoot}>
          <p className={styles.waits} role="alert">
            {GONE_LINE}
          </p>
          <Button onClick={onAgain}>Ask again</Button>
        </div>
      ) : results === null ? (
        <div className={styles.planFoot}>
          {plan.error !== null && (
            <p className={styles.error} role="alert">
              {plan.error}
            </p>
          )}
          <Button variant="primary" disabled={kept === 0 || plan.saving} onClick={onSave}>
            {plan.saving ? 'Saving…' : `Save ${String(kept)}`}
          </Button>
          <Button disabled={plan.saving} onClick={onCancel}>
            Cancel
          </Button>
          <span className={styles.cost}>
            Silas · {cost(plan.usd)} · nothing is saved yet · runs out at {clock(plan.expires)} ·
            Ctrl+Enter saves, Esc cancels
          </span>
        </div>
      ) : (
        <p className={styles.cost} role="status">
          {`Saved ${String(done)}`}
          {failed > 0 && ` · ${String(failed)} failed`}
          {left > 0 && ` · ${String(left)} left out`}
          {` · Silas · ${cost(plan.usd)}`}
        </p>
      )}
    </section>
  )
}

/** An item's input, every field shown: a long value wraps and is never cut. */
function ItemInput({ item }: { item: PlanItem }) {
  const rows = inputRows(item.input)
  if (rows.length === 0) return null
  return (
    <dl className={styles.input}>
      {rows.map((row, i) => (
        <div key={i} className={styles.inputRow} style={{ paddingLeft: row.depth * 14 }}>
          <dt>{row.field}:</dt>
          {row.value !== null && <dd>{row.value}</dd>}
        </div>
      ))}
    </dl>
  )
}
