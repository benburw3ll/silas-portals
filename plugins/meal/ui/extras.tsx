// Extra food (#1344): what the owner ate that isn't on the plan. Under the list of the day
// shown (#1348), the day in progress or one already ended: a box to type it in their own words,
// and that day's extras. The words are saved at once; Claude then splits them into foods with
// their calories (meal.estimate_extras), so a failed estimate never loses what was typed. A day
// with any ends as a fail day, unless it is the cheat meal: on the owner's cheat meal day food
// counts as that by itself, and one tap turns any extra into it or back. Silas logs the same from
// chat (meal.add_extra).
import { useAction } from '@silas/sdk/react'
import { Num } from '@silas/ui'
import { useState } from 'react'
import {
  addExtra,
  dashboard,
  day as dayAction,
  estimateExtras,
  EXTRA_MAX_CHARS,
  failDaysRead,
  markCheat,
  recent,
  removeExtra,
  type Day,
  type Extra,
  type ExtraReason,
} from '../contract.ts'
import {
  BAD,
  field,
  GOOD,
  label,
  MUTED,
  pill,
  primaryPill,
  Quiet,
  WARN,
  WEEKDAY,
} from './styles.tsx'

/** A reason Silas heard, as the list shows it. */
const REASON: Record<ExtraReason, string> = {
  craving: 'Craving',
  hungry: 'Hungry',
  social: 'Social',
  stress: 'Stress',
  bored: 'Bored',
}

/** An extra as Claude understood it ("2 × cookie, lemonade"); the owner's words until then. */
export const extraText = (e: Extra): string =>
  e.foods === null || e.foods.length === 0
    ? e.food
    : e.foods.map((f) => (f.amount === 1 ? f.name : `${String(f.amount)} × ${f.name}`)).join(', ')

/** One extra: the foods and their calories, then its time, whether it is the cheat meal, and ✕. */
function Row(props: {
  extra: Extra
  busy: boolean
  estimating: boolean
  onCheat: () => void
  onEstimate: () => void
  onRemove: () => void
}) {
  const { extra: e } = props
  const when = [e.time, e.reason === null ? null : REASON[e.reason]].filter((p) => p !== null)
  return (
    <li style={{ display: 'grid', gap: 3 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13 }}>
        <span
          aria-hidden="true"
          style={{
            width: 5,
            height: 5,
            borderRadius: '50%',
            flex: 'none',
            alignSelf: 'center',
            background: e.cheat ? GOOD : BAD,
            opacity: 0.6,
          }}
        />
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }} title={e.food}>
          {extraText(e)}
        </span>
        <span style={{ ...label, flex: 'none' }}>
          {e.kcal !== null ? (
            e.foods?.length === 0 ? (
              'No food found'
            ) : (
              <>
                about <Num>{e.kcal}</Num> cal
              </>
            )
          ) : props.estimating ? (
            'Estimating…'
          ) : (
            <Quiet label={`Estimate ${e.food}`} onClick={props.onEstimate}>
              Estimate calories
            </Quiet>
          )}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 13 }}>
        <span style={{ ...label, flex: 1 }}>{when.join(' · ')}</span>
        <button
          type="button"
          aria-pressed={e.cheat}
          aria-label={`Cheat meal: ${e.food}`}
          disabled={props.busy}
          onClick={props.onCheat}
          style={{ ...(e.cheat ? primaryPill() : pill()), padding: '2px 9px', fontSize: 11 }}
        >
          Cheat meal
        </button>
        <Quiet label={`Remove ${e.food}`} hot={BAD} disabled={props.busy} onClick={props.onRemove}>
          ✕
        </Quiet>
      </div>
    </li>
  )
}

/**
 * The Extra food box and a day's extras: `date` is the day shown, `today` says it is the meal day
 * in progress (an extra is then logged with no date, as eaten now), and `cheatDay` that food off
 * the plan counts as the cheat meal on it.
 */
export function Extras(props: {
  date: string
  day: Day
  today: boolean
  extras: readonly Extra[]
  failed: boolean
  cheatDay: boolean
}) {
  const invalidates = [dashboard, recent, dayAction, failDaysRead]
  const add = useAction(addExtra, { invalidates })
  const estimate = useAction(estimateExtras, { invalidates })
  const mark = useAction(markCheat, { invalidates })
  const remove = useAction(removeExtra, { invalidates })
  const [food, setFood] = useState('')
  const busy = add.isPending || mark.isPending || remove.isPending
  const error = add.error ?? mark.error ?? remove.error ?? estimate.error
  const kcal = props.extras.reduce((n, e) => n + (e.kcal ?? 0), 0)
  const against = props.extras.some((e) => !e.cheat)
  const day = WEEKDAY[props.day]

  const log = async () => {
    const text = food.trim()
    if (text === '' || busy) return
    try {
      await add.mutateAsync({ food: text, ...(props.today ? {} : { date: props.date }) })
    } catch {
      // The words stay in the box; the error shows under the list.
      return
    }
    setFood((now) => (now.trim() === text ? '' : now))
    estimate.mutate({})
  }

  return (
    <section aria-label="Extra food" style={{ marginTop: 14 }}>
      <div style={{ ...label, margin: '0 2px 6px' }}>
        Extra food
        {kcal > 0 && (
          <>
            {' · about '}
            <Num>{kcal}</Num> cal
          </>
        )}
      </div>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          void log()
        }}
      >
        <input
          aria-label="Extra food eaten"
          placeholder={props.cheatDay ? 'What was the cheat meal?' : 'Ate something off the plan?'}
          value={food}
          maxLength={EXTRA_MAX_CHARS}
          onChange={(e) => {
            setFood(e.currentTarget.value)
          }}
          style={field}
        />
        <button type="submit" disabled={busy || food.trim() === ''} style={pill()}>
          {add.isPending ? 'Saving…' : '+ Add'}
        </button>
      </form>
      {props.extras.length > 0 && (
        <ul
          style={{ listStyle: 'none', margin: '10px 2px 0', padding: 0, display: 'grid', gap: 8 }}
        >
          {props.extras.map((e) => (
            <Row
              key={e.id}
              extra={e}
              busy={busy}
              estimating={estimate.isPending}
              onCheat={() => {
                mark.mutate({ id: e.id, cheat: !e.cheat })
              }}
              onEstimate={() => {
                estimate.mutate({})
              }}
              onRemove={() => {
                remove.mutate({ id: e.id })
              }}
            />
          ))}
        </ul>
      )}
      {/* Nothing on an ended day whose fail day the owner took back. */}
      {(props.extras.length > 0 || (props.cheatDay && !props.failed)) &&
        (props.failed || props.today || !against) && (
          <p
            style={{
              ...label,
              color: against && !props.failed ? WARN : MUTED,
              margin: '8px 2px 0',
            }}
          >
            {props.failed
              ? `${day} is a fail day`
              : against
                ? `${day} counts as a fail day when it ends`
                : `A cheat meal doesn't count against ${day}`}
          </p>
        )}
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {error.message}
        </p>
      )}
    </section>
  )
}
