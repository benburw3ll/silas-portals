// Extra food (#1344): what the owner ate that isn't on the plan. Under the list of the day
// shown (#1348), the day in progress or one already ended: a box to type the food, a reason to
// tap while something is typed (never asked for), and that day's extras with a remove button
// each. A day with any ends as a fail day, and the line under the list says so; one added to a
// day already ended makes it a fail day at once. Silas logs the same from chat (meal.add_extra).
import { useAction } from '@silas/sdk/react'
import { Num } from '@silas/ui'
import { useRef, useState } from 'react'
import {
  addExtra,
  dashboard,
  day as dayAction,
  EXTRA_REASONS,
  failDaysRead,
  recent,
  removeExtra,
  type Day,
  type Extra,
  type ExtraReason,
} from '../contract.ts'
import {
  BAD,
  ellipsis,
  field,
  label,
  MUTED,
  pill,
  PRIMARY,
  Quiet,
  WARN,
  WEEKDAY,
} from './styles.tsx'

/** A reason as its chip and the list show it. */
export const REASON: Record<ExtraReason, string> = {
  craving: 'Craving',
  hungry: 'Hungry',
  social: 'Social',
  stress: 'Stress',
  bored: 'Bored',
}

/** A day's extras, one a row: the food, then its time and reason; `onRemove` adds the button. */
export function ExtraList(props: {
  extras: readonly Extra[]
  busy?: boolean
  onRemove?: (e: Extra) => void
}) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 3 }}>
      {props.extras.map((e) => (
        <li key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <span
            aria-hidden="true"
            style={{
              width: 5,
              height: 5,
              borderRadius: '50%',
              flex: 'none',
              background: BAD,
              opacity: 0.6,
            }}
          />
          <span style={ellipsis} title={e.food}>
            {e.food}
          </span>
          {(e.time !== null || e.reason !== null) && (
            <span style={{ ...label, flex: 'none' }}>
              {e.time !== null && <Num>{e.time}</Num>}
              {e.time !== null && e.reason !== null && ' · '}
              {e.reason !== null && REASON[e.reason]}
            </span>
          )}
          {props.onRemove !== undefined && (
            <Quiet
              label={`Remove ${e.food}`}
              hot={BAD}
              disabled={props.busy}
              onClick={() => {
                props.onRemove?.(e)
              }}
            >
              ✕
            </Quiet>
          )}
        </li>
      ))}
    </ul>
  )
}

/**
 * The Extra food box and a day's extras: `date` is the day shown, and `today` says it is the
 * meal day in progress (an extra is then logged with no date, as eaten now).
 */
export function Extras(props: {
  date: string
  day: Day
  today: boolean
  extras: readonly Extra[]
  failed: boolean
}) {
  const invalidates = [dashboard, recent, dayAction, failDaysRead]
  const add = useAction(addExtra, { invalidates })
  const remove = useAction(removeExtra, { invalidates })
  const [food, setFood] = useState('')
  const [reason, setReason] = useState<ExtraReason | null>(null)
  const box = useRef<HTMLInputElement>(null)
  const busy = add.isPending || remove.isPending
  const error = add.error ?? remove.error
  const typed = food.trim() !== ''
  const n = props.extras.length
  return (
    <section aria-label="Extra food" style={{ marginTop: 14 }}>
      <div style={{ ...label, margin: '0 2px 6px' }}>
        Extra food
        {n > 0 && (
          <>
            {' · '}
            <Num>{n}</Num>
          </>
        )}
      </div>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          const text = food.trim()
          if (text === '' || busy) return
          add.mutate({
            food: text,
            ...(reason === null ? {} : { reason }),
            ...(props.today ? {} : { date: props.date }),
          })
          setFood('')
          setReason(null)
        }}
      >
        <input
          ref={box}
          aria-label="Extra food eaten"
          placeholder="Ate something off the plan?"
          value={food}
          maxLength={200}
          onChange={(e) => {
            setFood(e.currentTarget.value)
          }}
          style={field}
        />
        <button type="submit" disabled={busy || !typed} style={pill()}>
          + Add
        </button>
      </form>
      {typed && (
        <div
          role="group"
          aria-label="Why"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 6 }}
        >
          <span style={{ ...label, marginRight: 2 }}>Why?</span>
          {EXTRA_REASONS.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={reason === r}
              onClick={() => {
                setReason(reason === r ? null : r)
                // Back to the box, so Enter adds the food instead of pressing the chip again.
                box.current?.focus()
              }}
              style={reason === r ? pill(PRIMARY, 'var(--wb-control-primary-text)') : pill()}
            >
              {REASON[r]}
            </button>
          ))}
        </div>
      )}
      {n > 0 && (
        <div style={{ margin: '8px 2px 0' }}>
          <ExtraList
            extras={props.extras}
            busy={busy}
            onRemove={(e) => {
              remove.mutate({ id: e.id })
            }}
          />
          {(props.failed || props.today) && (
            <p style={{ ...label, color: props.failed ? MUTED : WARN, margin: '6px 0 0' }}>
              {props.failed
                ? `${WEEKDAY[props.day]} is a fail day`
                : `${WEEKDAY[props.day]} counts as a fail day when it ends`}
            </p>
          )}
        </div>
      )}
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {error.message}
        </p>
      )}
    </section>
  )
}
