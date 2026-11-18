// The pieces every place shares: the state's word with its small lamp, the rule box, Change time,
// Delete's second ask, a bulb's card, the red card and the score.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  DAY_LETTERS,
  duration,
  isOpen,
  KIND_WORD,
  listed,
  ruleLine,
  SCORE,
  stateWords,
  type Goal,
  type House,
  type LampState,
  type View,
} from './data.ts'
import s from './ring.module.css'

/** What a place can do to the house: all of it local state. */
export interface Act {
  pick: (id: string | null) => void
  hot: (id: string | null) => void
  draft: (id: string, line: string) => void
  retime: (goal: string, time: string) => void
  remove: (id: string) => void
  removeRoom: (room: string) => void
}

/** A lamp as small as a letter, for a key, a chip or a row. */
export function Dot({ state }: { state: LampState }) {
  return <i className={s.dot} data-state={state} aria-hidden="true" />
}

/** The state, never colour alone: the small lamp and its word. */
export function StateWord({ v, plain = false }: { v: View; plain?: boolean }) {
  return (
    <span className={s.state} data-state={v.state}>
      {!plain && <Dot state={v.state} />}
      {stateWords(v)}
    </span>
  )
}

/** The other bulbs with this bulb's goal: they move when its time does. */
export const matesOf = (h: House, v: View) =>
  h.bulbs.filter((b) => b.id !== v.bulb.id && h.rules[b.id]?.goal === v.goal?.id).map((b) => b.name)

/** "Rule for <bulb>": one typed line and the gold Draft; a goal's button fills the line. */
export function RuleBox({ v, h, act, focus }: { v: View; h: House; act: Act; focus: boolean }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [line, setLine] = useState('')
  useEffect(() => {
    if (focus) input.current?.focus()
  }, [focus])
  return (
    <form
      className={s.box}
      onSubmit={(e) => {
        e.preventDefault()
        if (line.trim() !== '') act.draft(v.bulb.id, line.trim())
      }}
    >
      <label htmlFor={id} className={s.boxLabel}>
        Rule for {v.bulb.name}
      </label>
      <div className={s.boxRow}>
        <input
          id={id}
          ref={input}
          type="text"
          className={s.input}
          value={line}
          placeholder={h.goals[0] === undefined ? '' : ruleLine(h.goals[0])}
          onChange={(e) => {
            setLine(e.target.value)
          }}
        />
        <button type="submit" className={s.gold}>
          Draft
        </button>
      </div>
      {v.state === 'failed' && (
        <p className={s.fail} role="status">
          That made no draft: name a goal and a time.
        </p>
      )}
      <p className={s.muted}>Draft asks first: nothing is on until your OK.</p>
      <div className={s.picks} role="group" aria-label="Goals a rule can use">
        <span className={s.muted}>Goals a rule can use</span>
        {h.goals.map((g) => (
          <button
            key={g.id}
            type="button"
            className={s.pickGoal}
            onClick={() => {
              setLine(ruleLine(g))
              input.current?.focus()
            }}
          >
            {g.name} <span>{g.time}</span>
          </button>
        ))}
      </div>
    </form>
  )
}

/** Change time: the time is the goal's, so it says which bulbs move with it. */
export function TimeEditor({
  goal,
  moves,
  act,
  done,
}: {
  goal: Goal
  /** The other bulbs that move, by name. */
  moves: readonly string[]
  act: Act
  done: () => void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [time, setTime] = useState(goal.time)
  useEffect(() => {
    input.current?.focus()
  }, [])
  return (
    <form
      className={s.edit}
      onSubmit={(e) => {
        e.preventDefault()
        if (time !== '') act.retime(goal.id, time)
        done()
      }}
      onKeyDown={(e) => {
        // Escape closes the editor only, not the bulb's card.
        if (e.key !== 'Escape') return
        e.stopPropagation()
        done()
      }}
    >
      <label htmlFor={id}>New time for {goal.name}</label>
      <div className={s.boxRow}>
        <input
          id={id}
          ref={input}
          type="time"
          className={s.input}
          value={time}
          onChange={(e) => {
            setTime(e.target.value)
          }}
        />
        <button type="submit" className={s.gold}>
          Save
        </button>
        <button type="button" className={s.btn} onClick={done}>
          Cancel
        </button>
      </div>
      <p className={s.muted}>
        {moves.length === 0 ? 'No other bulb has this goal.' : `Also moves ${listed(moves)}.`}
      </p>
    </form>
  )
}

/** Delete asks once more, in place. */
export function DeleteAsk({ what, onDelete }: { what: string; onDelete: () => void }) {
  const [asking, setAsking] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const again = useRef<HTMLButtonElement>(null)
  // The second ask puts the focus on Keep; Keep hands it back to Delete.
  const asked = useRef(false)
  useEffect(() => {
    if (asking) keep.current?.focus()
    else if (asked.current) again.current?.focus()
    asked.current = asking
  }, [asking])
  return asking ? (
    <span
      className={s.ask}
      role="group"
      aria-label={`Delete ${what}?`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        setAsking(false)
      }}
    >
      <span>Delete?</span>
      <button type="button" className={s.danger} onClick={onDelete}>
        Yes, delete
      </button>
      <button
        ref={keep}
        type="button"
        className={s.btn}
        onClick={() => {
          setAsking(false)
        }}
      >
        Keep
      </button>
    </span>
  ) : (
    <button
      ref={again}
      type="button"
      className={s.btn}
      aria-label={`Delete ${what}`}
      onClick={() => {
        setAsking(true)
      }}
    >
      Delete
    </button>
  )
}

/** One bulb, read and ruled: the ring's middle while a lamp is picked. */
export function BulbCard({ v, h, act, focus }: { v: View; h: House; act: Act; focus: boolean }) {
  const [retiming, setRetiming] = useState(false)
  // Closing the editor hands the focus back to Change time.
  const change = useRef<HTMLButtonElement>(null)
  const retimed = useRef(false)
  useEffect(() => {
    if (!retiming && retimed.current) change.current?.focus()
    retimed.current = retiming
  }, [retiming])
  const mates = matesOf(h, v)
  let rest: ReactNode
  if (v.goal !== null) {
    const goal = v.goal
    rest = (
      <>
        <p className={s.cardRule}>{ruleLine(goal)}</p>
        <p className={s.cardLine}>
          <StateWord v={v} />
          <span className={s.muted}>next {v.next}</span>
        </p>
        {retiming ? (
          <TimeEditor
            goal={goal}
            moves={mates}
            act={act}
            done={() => {
              setRetiming(false)
            }}
          />
        ) : (
          <>
            {mates.length > 0 && <p className={s.muted}>Same goal and time: {listed(mates)}.</p>}
            <div className={s.cardActs}>
              <button
                ref={change}
                type="button"
                className={s.btn}
                onClick={() => {
                  setRetiming(true)
                }}
              >
                Change time
              </button>
              <DeleteAsk
                what={`the rule on ${v.bulb.name}`}
                onDelete={() => {
                  act.remove(v.bulb.id)
                }}
              />
            </div>
          </>
        )}
      </>
    )
  } else if (v.state === 'cant') {
    rest = (
      <p className={s.cardLine}>
        <StateWord v={v} />
        <span className={s.muted}>so it can&apos;t take a rule.</span>
      </p>
    )
  } else if (v.state === 'waiting') {
    rest = (
      <>
        <p className={s.cardLine}>
          <StateWord v={v} />
        </p>
        <p className={s.cardRule}>{v.draft?.line}</p>
        <p className={s.muted}>
          Approve it in the hub&apos;s inbox or in Telegram. Nothing is on until then.
        </p>
      </>
    )
  } else if (isOpen(v)) {
    rest = <RuleBox v={v} h={h} act={act} focus={focus} />
  }
  return (
    <section className={s.card} aria-label={v.bulb.name}>
      <h2 className={s.cardName}>{v.bulb.name}</h2>
      <p className={s.muted}>
        {v.room} · {KIND_WORD[v.bulb.kind]}
        {v.state === 'free' || v.state === 'failed' ? ' · free' : ''}
      </p>
      {rest}
    </section>
  )
}

/** First while a light is red: how many, how long, and which goal turned them. */
export function RedCard({ views }: { views: readonly View[] }) {
  const reds = views.filter((v) => v.state === 'red')
  if (reds.length === 0) return null
  const longest = Math.max(...reds.map((v) => v.minutes ?? 0))
  const goals = [...new Set(reds.map((v) => v.goal?.name ?? ''))]
  return (
    <section className={s.redCard} aria-label="A light is red">
      <p>
        <strong>
          {reds.length === 1 ? 'A light is red' : `${String(reds.length)} lights are red`}
        </strong>
        <span>{duration(longest)}</span>
      </p>
      <p>
        {listed(reds.map((v) => v.bulb.name))} · {listed(goals)}
      </p>
    </section>
  )
}

/** The week's string of lights. */
export function Week({ letters }: { letters: boolean }) {
  return (
    <span className={s.week} role="img" aria-label="This week: three warm days, one red">
      {SCORE.week.map((b, i) => (
        <span key={String(i)}>
          <i data-bulb={b} />
          {letters && <span>{DAY_LETTERS[i]}</span>}
        </span>
      ))}
    </span>
  )
}

const STATS: readonly (readonly [string, string | number, string])[] = [
  ['Dodged this week', SCORE.dodged, `record ${String(SCORE.record)}`],
  ['Red minutes', SCORE.redMinutes, `last week ${String(SCORE.lastWeekRedMinutes)}`],
  ['Turned off', SCORE.fixedAllTime, 'all time'],
  ['Dodged', SCORE.dodgedAllTime, 'all time'],
  ['Fastest fix', SCORE.fastestFix, 'ever'],
  ['Red over 4 h', SCORE.longRed, 'all time'],
]

/** The score's panels and the week. `columns` is 2 in a narrow place, 3 beside the map. */
export function Score({
  scored,
  columns,
  week = true,
}: {
  scored: boolean
  columns: 2 | 3
  /** False where the week's lights are drawn elsewhere (inside the map on the wide page). */
  week?: boolean
}) {
  if (!scored) return <p className={s.muted}>Nothing to count yet.</p>
  return (
    <section className={s.score} aria-label="Score">
      <div
        className={s.stats}
        style={{ gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))` }}
      >
        {STATS.map(([label, value, sub]) => (
          <p key={label} className={s.stat}>
            <span>{label}</span>
            <strong>{value}</strong>
            <span>{sub}</span>
          </p>
        ))}
      </div>
      {week && <Week letters />}
    </section>
  )
}
