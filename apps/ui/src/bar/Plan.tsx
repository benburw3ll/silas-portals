// Silas's plan in the prompt's chat (#976, #1001; ADR-0049, ADR-0050): every entry it would make,
// grouped under each portal's name. An entry is a ticked box, its number on the list, the
// portal's line for it or the action's label, and its input as "field: value" rows, unless the
// line says all they hold (#1117). What is shown as "will be saved" is each
// item's `input` from core, never Silas's words, and the page only ticks and unticks: it never
// edits an input. The list is the chat's one open plan, as core answers it after each turn. One
// blue button saves what is left ticked; nothing is saved before it. The list scrolls by itself
// when it is taller than its room, and the two buttons under it stay in view. Once saved, each
// box gives way to a mark for how its item went.
import { Button } from '@silas/ui'
import { z } from 'zod'
import styles from './Bar.module.css'

/**
 * Core's picture of a change to the console's tiles (#977): the tiles the item would leave, then
 * the ones it removes, each with what changes. Built by core from the item's exact input.
 */
const TilesShow = z.object({
  kind: z.literal('tiles'),
  tiles: z.array(
    z.object({
      portal: z.string(),
      portalName: z.string(),
      view: z.string(),
      viewTitle: z.string(),
      mark: z.enum(['new', 'moved', 'changed', 'removed', 'unknown']).nullable(),
    }),
  ),
})
type TilesShow = z.infer<typeof TilesShow>

/**
 * Core's words for one of its own changes (#293, #1351: an automation's parts in words, every
 * value shown, and what it still needs; #1054: a rule as it is and as it would be), or why it
 * can't be saved. Built by core from the item's exact input, never from Silas's answer. `title`
 * heads the item in place of the label ("New automation: <title>"); `whole` says the lines hold
 * all the input runs, so its rows aren't drawn again, unless the item is marked outside.
 */
const TextShow = z.object({
  title: z.string().optional().catch(undefined),
  whole: z.literal(true).optional().catch(undefined),
  lines: z.array(z.string()),
  problem: z.string().optional(),
  /**
   * The "Without asking" box (ADR-0082): core's words for it and the lines a tick makes untrue.
   * Drawn unticked; never for an item marked outside, and core gives no OK to one anyway.
   */
  okBox: z
    .object({ text: z.string(), hides: z.array(z.string()) })
    .optional()
    .catch(undefined),
})
type TextShow = z.infer<typeof TextShow>

/** What each mark says beside its tile. */
export const TILE_MARKS = {
  new: 'new',
  moved: 'moved',
  changed: 'view changed',
  removed: 'removed',
  unknown: 'no such view',
} as const

export const PlanItem = z.object({
  /** Its number on the list, which it keeps while the plan lives: a gap is an item taken out. */
  n: z.number(),
  portal: z.string(),
  portalName: z.string(),
  action: z.string(),
  label: z.string(),
  input: z.unknown(),
  /** The portal's own line for what the input would change (#992): a task's title for its id. */
  line: z.string().optional().catch(undefined),
  /** The line says every word and number of the input (#1117): it stands alone, with no rows. */
  covers: z.literal(true).optional().catch(undefined),
  // A picture this page doesn't know reads as none: the item shows its input's rows.
  show: z.union([TilesShow, TextShow]).optional().catch(undefined),
  /** It already ran before the list was made: shown, never saved again. */
  done: z.literal(true).optional(),
  /** It may come from text the owner didn't type (#306), as core says: marked, rows shown. */
  outside: z.literal(true).optional().catch(undefined),
})
export type PlanItem = z.infer<typeof PlanItem>

/** The chat's open plan as core answers it. A changed list has a new `id`. */
export const OpenPlan = z.object({
  id: z.number(),
  expires: z.string(),
  items: z.array(PlanItem).min(1),
})
export type OpenPlan = z.infer<typeof OpenPlan>

export const PlanAnswer = z.object({
  text: z.string(),
  usd: z.number(),
  /** The whole waiting list after the turn; null when nothing waits. */
  plan: OpenPlan.nullable(),
})

export const PlanRun = z.object({
  results: z.array(z.object({ n: z.number(), ok: z.boolean(), message: z.string() })),
})

/** A plan as the prompt holds it: what core answered, what is ticked, and what a Save came to. */
export interface PlanState {
  /** What the turns that shaped it cost together. */
  usd: number
  id: number
  expires: string
  items: PlanItem[]
  ticked: readonly number[]
  /** The items whose "Without asking" box the owner ticked (ADR-0082); none by default. */
  ok?: readonly number[]
  saving: boolean
  /** Each kept item's result after a Save; null before one. */
  results: ReadonlyMap<number, { ok: boolean; message: string }> | null
  /** Core no longer has it: used, cancelled, changed or past its time. */
  gone: boolean
  /** A Save that failed some other way, in core's words. */
  error: string | null
}

export const GONE_LINE = 'That plan was already used or has run out. Nothing more was saved.'
export const LEFT_OUT = 'Left out'
export const RAN_BEFORE = 'Already saved'
/** Beside an item core marks as maybe coming from text the owner didn't type (#306). */
export const OUTSIDE_MARK = "may come from text you didn't type"

/**
 * `s` with every character nothing draws written as `\u{…}`, as core writes a held input out in
 * Telegram (#306): format and control characters, unassigned and private ones. A marked item
 * never holds words the owner can't see before the Save.
 */
export const visible = (s: string): string =>
  s.replace(/[\p{C}\u{E0100}-\u{E01EF}]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)

/** A marked item's text with nothing invisible in it; any other item's as it is. */
const shownOf =
  (item: Pick<PlanItem, 'outside'>) =>
  (s: string): string =>
    item.outside === true ? visible(s) : s

/**
 * An item's heading: core's own for one of its changes (#1351: "New automation: <title>"), else
 * the portal's line (#1117: "Tick Food A"), else the action's label.
 */
export const headingOf = (item: Pick<PlanItem, 'show' | 'line' | 'label'>): string =>
  (item.show !== undefined && 'lines' in item.show ? item.show.title : undefined) ??
  item.line ??
  item.label

/**
 * An item's "Without asking" box (ADR-0082), or null: never for one marked outside or one that
 * already ran.
 */
export const okBoxOf = (
  item: Pick<PlanItem, 'show' | 'outside' | 'done'>,
): { text: string; hides: string[] } | null =>
  item.show !== undefined && 'lines' in item.show && item.outside !== true && item.done !== true
    ? (item.show.okBox ?? null)
    : null

/** Whether two items are the same stored call: its action and its exact input. */
const sameCall = (a: Pick<PlanItem, 'action' | 'input'>, b: Pick<PlanItem, 'action' | 'input'>) =>
  a.action === b.action && JSON.stringify(a.input) === JSON.stringify(b.input)

/** The ticked boxes a Save sends as `ok` (ADR-0082): only of items it keeps, in order. */
export const okOf = (plan: Pick<PlanState, 'ok' | 'ticked' | 'items'>): number[] =>
  (plan.ok ?? [])
    .filter(
      (n) => plan.ticked.includes(n) && plan.items.some((i) => i.n === n && okBoxOf(i) !== null),
    )
    .sort((a, b) => a - b)

/** Whether core's words hold all the item's input runs (#1351), so its rows aren't drawn. */
const wholeWords = (item: Pick<PlanItem, 'show'>): boolean =>
  item.show !== undefined && 'lines' in item.show && item.show.whole === true

/** The items a Save can still run: every one but those that ran before the list was made. */
export const waiting = (items: readonly PlanItem[]): PlanItem[] =>
  items.filter((i) => i.done !== true)

/**
 * The plan after a turn, from core's answer: an item that was on the list keeps its tick or its
 * untick, and a new one starts ticked. `before` is the plan the page held, if any.
 */
export function nextPlan(plan: OpenPlan, usd: number, before: PlanState | null): PlanState {
  const known = new Set(before?.items.map((i) => i.n))
  const kept = new Set(before?.ticked)
  return {
    usd: (before?.usd ?? 0) + usd,
    id: plan.id,
    expires: plan.expires,
    items: plan.items,
    ticked: waiting(plan.items)
      .filter((i) => !known.has(i.n) || kept.has(i.n))
      .map((i) => i.n),
    // A "Without asking" box keeps its tick only while the same call is there (ADR-0082): core
    // numbers a fresh list from 1 again, so a number alone could land a tick on another item.
    ok: (before?.ok ?? []).filter((n) => {
      const was = before?.items.find((i) => i.n === n)
      const now = plan.items.find((i) => i.n === n)
      return was !== undefined && now !== undefined && okBoxOf(now) !== null && sameCall(was, now)
    }),
    saving: false,
    results: null,
    gone: false,
    error: null,
  }
}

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

/**
 * The blue button's words: "Save" while everything that waits is ticked (and with nothing
 * ticked, when it is off), "Save 2 of 3" once something is left out.
 */
export const saveLabel = (kept: number, of: number): string =>
  kept === 0 || kept === of ? 'Save' : `Save ${String(kept)} of ${String(of)}`

/** What a Save came to: "Saved", or the counts when not everything was ("Saved 1 · 1 failed"). */
export function savedLine(done: number, failed: number, left: number): string {
  if (failed === 0 && left === 0) return 'Saved'
  return [
    done === 0 ? 'Nothing saved' : `Saved ${String(done)}`,
    ...(failed > 0 ? [`${String(failed)} failed`] : []),
    ...(left > 0 ? [`${String(left)} left out`] : []),
  ].join(' · ')
}

/** The mark that stands where an item's box was once the plan is saved, by how it went. */
export const RESULT_MARKS = { done: '✓', bad: '✕', left: '–' } as const

/**
 * The longest result that sits beside an item's heading ("Done", "Left out", "Already saved").
 * A longer one, the action's own line or a failure in core's words, gets a line of its own under
 * the heading: beside it, it took the row and squeezed the heading to a letter a line.
 */
export const BESIDE_CHARS = 24

export const cost = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`

/** "14:05", in this machine's zone and its own way of writing a time. */
export const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/**
 * The portals in the order Silas first asked of each, with their items. Each group keeps its
 * portal's id: two names can be one text (the assistant's name is the owner's to choose).
 */
export function byPortal(
  items: readonly PlanItem[],
): { portal: string; name: string; items: PlanItem[] }[] {
  const groups = new Map<string, { portal: string; name: string; items: PlanItem[] }>()
  for (const item of items) {
    const group = groups.get(item.portal) ?? {
      portal: item.portal,
      name: item.portalName,
      items: [],
    }
    group.items.push(item)
    groups.set(item.portal, group)
  }
  return [...groups.values()]
}

export function PlanView({
  plan,
  onTick,
  onOk,
  onSave,
  onCancel,
  onDismiss,
}: {
  plan: PlanState
  onTick?: (n: number, ticked: boolean) => void
  /** An item's "Without asking" box ticked or unticked (ADR-0082). */
  onOk?: (n: number, ticked: boolean) => void
  onSave?: () => void
  onCancel?: () => void
  /** For a plan that is gone: takes it off the page. */
  onDismiss?: () => void
}) {
  const { results } = plan
  const open = results === null && !plan.gone
  const kept = plan.ticked.length
  const done = results === null ? 0 : [...results.values()].filter((r) => r.ok).length
  const failed = results === null ? 0 : results.size - done
  const total = waiting(plan.items).length
  const left = total - (results?.size ?? 0)
  // One item needs no number: there is no "second one" to name.
  const numbered = plan.items.length > 1
  return (
    <section
      className={styles.plan}
      aria-label={results === null ? 'Silas’s plan' : 'What was saved'}
    >
      <div className={styles.planItems}>
        {byPortal(plan.items).map((group) => (
          <div
            key={group.portal}
            role="group"
            aria-label={group.name}
            className={styles.portalGroup}
          >
            <h3 className={styles.cap}>{group.name}</h3>
            {group.items.map((item) => {
              const result = results?.get(item.n)
              const ran = item.done === true
              const ticked = ran || plan.ticked.includes(item.n)
              const went =
                ran || result?.ok === true ? 'done' : result === undefined ? 'left' : 'bad'
              // How it went in words: beside the heading when short, under it when long.
              const said = ran
                ? RAN_BEFORE
                : results === null
                  ? null
                  : result === undefined
                    ? LEFT_OUT
                    : result.message
              const beside = said !== null && said.length <= BESIDE_CHARS
              return (
                <div key={item.n} className={styles.item} data-ticked={ticked}>
                  <label className={styles.itemHead}>
                    {results === null ? (
                      <input
                        type="checkbox"
                        checked={ticked}
                        disabled={ran || !open || plan.saving}
                        onChange={(e) => {
                          onTick?.(item.n, e.currentTarget.checked)
                        }}
                      />
                    ) : (
                      // Saved: nothing is left to tick, so a mark says how it went, as its words do.
                      <span className={styles.itemMark} data-tone={went} aria-hidden="true">
                        {RESULT_MARKS[went]}
                      </span>
                    )}
                    {/* Its number, so "leave the second one out" names something on screen. */}
                    {numbered && <span className={styles.itemN}>{item.n}</span>}
                    {/* Core's heading or the portal's line in place of the label (#1351, #1117). */}
                    <span className={styles.itemLabel}>{shownOf(item)(headingOf(item))}</span>
                    {/* Core's mark (#306), in the warning tone until the plan is saved. */}
                    {item.outside === true && !ran && results === null && (
                      <span className={`${styles.itemResult} ${styles.waits}`}>{OUTSIDE_MARK}</span>
                    )}
                    {beside && (
                      <span className={styles.itemResult} data-tone={went}>
                        {said}
                      </span>
                    )}
                  </label>
                  {said !== null && !beside && (
                    <p className={styles.itemSaid} data-tone={went}>
                      {said}
                    </p>
                  )}
                  <ItemInput
                    item={item}
                    // Only while it can still be saved: a tick is the owner's, and only theirs.
                    {...(results === null && !plan.gone && okBoxOf(item) !== null
                      ? {
                          ok: {
                            ticked: (plan.ok ?? []).includes(item.n),
                            disabled: !ticked || plan.saving,
                            onChange: (on: boolean) => {
                              onOk?.(item.n, on)
                            },
                          },
                        }
                      : {})}
                  />
                </div>
              )
            })}
          </div>
        ))}
      </div>
      {plan.gone ? (
        <div className={styles.planFoot}>
          <p className={styles.waits} role="alert">
            {GONE_LINE}
          </p>
          <Button onClick={onDismiss}>Close</Button>
        </div>
      ) : results === null ? (
        <div className={styles.planFoot}>
          {plan.error !== null && (
            <p className={styles.error} role="alert">
              {plan.error}
            </p>
          )}
          {/* What the owner needs to know, quietly: nothing has happened, and until when it waits. */}
          <span className={styles.planNote}>
            Nothing is saved yet · waits until {clock(plan.expires)}
          </span>
          <span className={styles.planButtons}>
            <Button disabled={plan.saving} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="primary"
              title="Save (Ctrl+Enter)"
              disabled={kept === 0 || plan.saving}
              onClick={onSave}
            >
              {plan.saving ? 'Saving…' : saveLabel(kept, total)}
            </Button>
          </span>
        </div>
      ) : (
        <p className={styles.planDone} role="status" data-tone={failed > 0 ? 'bad' : 'done'}>
          {savedLine(done, failed, left)}
        </p>
      )}
    </section>
  )
}

/** The tiles a change would leave, in order, with "new" or "removed" beside the ones that change. */
function Tiles({ show }: { show: TilesShow }) {
  if (show.tiles.length === 0) return <p className={styles.note}>No tiles.</p>
  return (
    <ol className={styles.tiles} aria-label="The tiles after this change">
      {show.tiles.map((t) => (
        <li key={t.portal} data-mark={t.mark ?? 'same'}>
          <span className={styles.tileName}>{t.portalName}</span>
          <span className={styles.tileView}>{t.viewTitle}</span>
          {t.mark !== null && <span className={styles.tileMark}>{TILE_MARKS[t.mark]}</span>}
        </li>
      ))}
    </ol>
  )
}

/** Core's words for a change, a line each, and in amber why it can't be saved. */
function Words({ show }: { show: TextShow }) {
  return (
    <div className={styles.words}>
      {show.lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {show.problem !== undefined && (
        <p className={styles.waits} role="alert">
          {show.problem}
        </p>
      )}
    </div>
  )
}

/**
 * What an item would change, then its input, every field shown: a long value wraps and is never
 * cut. The words above the rows are core's or the portal's; the rows are what runs.
 */
function ItemInput({
  item,
  ok,
}: {
  item: PlanItem
  /** Its "Without asking" box, while the plan can still be saved (ADR-0082). */
  ok?: { ticked: boolean; disabled: boolean; onChange: (on: boolean) => void }
}) {
  // The tiles read better as tiles than as rows of ids; they are the same list.
  if (item.show !== undefined && 'tiles' in item.show) return <Tiles show={item.show} />
  // The line is the item's heading; the rows stay unless it, or core's words below it, say all
  // they hold (#1117, #1351). An item that may come from text the owner didn't type (#306)
  // always shows them.
  const said = item.covers === true || wholeWords(item)
  const rows = said && item.outside !== true ? [] : inputRows(item.input)
  const shown = shownOf(item)
  const box = ok === undefined ? null : okBoxOf(item)
  // Ticked, the need's "Saved switched off" line is no longer what the Save does.
  const hidden = new Set(box !== null && ok?.ticked === true ? box.hides : [])
  const words =
    item.show === undefined
      ? undefined
      : {
          lines: item.show.lines.filter((l) => !hidden.has(l)).map(shown),
          ...(item.show.problem === undefined ? {} : { problem: shown(item.show.problem) }),
        }
  return (
    <>
      {words !== undefined && <Words show={words} />}
      {box !== null && ok !== undefined && (
        <label className={styles.words}>
          <input
            type="checkbox"
            checked={ok.ticked}
            disabled={ok.disabled}
            onChange={(e) => {
              ok.onChange(e.currentTarget.checked)
            }}
          />{' '}
          {box.text}
        </label>
      )}
      {rows.length > 0 && (
        <dl className={styles.input}>
          {rows.map((row, i) => (
            <div key={i} className={styles.inputRow} style={{ paddingLeft: row.depth * 14 }}>
              <dt>{shown(row.field)}:</dt>
              {row.value !== null && <dd>{shown(row.value)}</dd>}
            </div>
          ))}
        </dl>
      )}
    </>
  )
}
