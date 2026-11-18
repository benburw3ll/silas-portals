// The list beside the map on the page, and the whole of the narrow widget: the rules under their
// goal (the time is the goal's, so Change time sits on the goal), the drafts waiting for an OK,
// the free bulbs by room with the rule box opening under the picked one, the bulbs that can't
// show red in one quiet sentence, and any older room rule apart from them all.
import { useEffect, useRef, useState } from 'react'
import {
  byGoal,
  byRoom,
  isOpen,
  listed,
  ruleLine,
  type Goal,
  type House,
  type View,
} from './data.ts'
import { DeleteAsk, Dot, RuleBox, StateWord, TimeEditor, type Act } from './parts.tsx'
import s from './ring.module.css'

/** Past this many bulbs the list offers a box to narrow it. */
export const FILTER_PAST = 24

export interface ListProps {
  h: House
  views: readonly View[]
  hot: string | null
  act: Act
  /** Two columns and one-line rows on the wide page; one column in the widget. */
  shape: 'wide' | 'page' | 'widget'
  /** True once the owner picked a bulb here: the rule box takes the caret. */
  focus: boolean
}

export function List({ h, views, hot, act, shape, focus }: ListProps) {
  const [find, setFind] = useState('')
  const [retiming, setRetiming] = useState<string | null>(null)
  // Closing the editor hands the focus back to that goal's Change time.
  const list = useRef<HTMLDivElement>(null)
  const retimed = useRef<string | null>(null)
  useEffect(() => {
    if (retiming === null && retimed.current !== null)
      list.current?.querySelector<HTMLElement>(`[data-retime="${retimed.current}"]`)?.focus()
    retimed.current = retiming
  }, [retiming])
  const needle = find.trim().toLowerCase()
  const shown = views.filter(
    (v) =>
      needle === '' ||
      v.bulb.name.toLowerCase().includes(needle) ||
      v.room.toLowerCase().includes(needle),
  )
  const goals = byGoal(h, shown)
  const waiting = shown.filter((v) => v.state === 'waiting')
  // The rooms in the ring's order, each with its free bulbs.
  const rooms = byRoom(views)
    .map((r) => ({ room: r.room, views: r.views.filter((v) => isOpen(v) && shown.includes(v)) }))
    .filter((r) => r.views.length > 0)
  const cant = shown.filter((v) => v.state === 'cant')
  const whites = cant.filter((v) => v.bulb.kind === 'white').map((v) => v.bulb.name)
  const dims = cant.filter((v) => v.bulb.kind === 'dim').map((v) => v.bulb.name)
  const goalOf = (id: string): Goal | undefined => h.goals.find((g) => g.id === id)
  const point = (id: string) => ({
    'data-hot': hot === id ? '' : undefined,
    'data-picked': h.picked === id ? '' : undefined,
    onMouseEnter: () => {
      act.hot(id)
    },
    onMouseLeave: () => {
      act.hot(null)
    },
    onFocus: () => {
      act.hot(id)
    },
    onBlur: () => {
      act.hot(null)
    },
  })

  return (
    <div ref={list} className={s.list} data-shape={shape}>
      <div className={s.listCol}>
        <h2 className={s.listTitle}>
          Rules <span>{views.filter((v) => v.goal !== null).length}</span>
        </h2>
        {goals.length === 0 && waiting.length === 0 && (
          <p className={s.muted}>
            {needle === '' ? 'No rule is on. Pick a free bulb to give it one.' : 'No rule matches.'}
          </p>
        )}
        {goals.map((g) => (
          <section key={g.goal.id} className={s.goal} aria-label={ruleLine(g.goal)}>
            <header>
              <div>
                <h3>{ruleLine(g.goal)}</h3>
                <p className={s.muted}>next {g.next}</p>
              </div>
              {retiming !== g.goal.id && (
                <button
                  type="button"
                  className={s.btn}
                  data-retime={g.goal.id}
                  aria-label={`Change time of ${g.goal.name}`}
                  onClick={() => {
                    setRetiming(g.goal.id)
                  }}
                >
                  Change time
                </button>
              )}
            </header>
            {retiming === g.goal.id && (
              <TimeEditor
                goal={g.goal}
                moves={h.bulbs.filter((b) => h.rules[b.id]?.goal === g.goal.id).map((b) => b.name)}
                act={act}
                done={() => {
                  setRetiming(null)
                }}
              />
            )}
            <ul>
              {g.views.map((v) => (
                <li key={v.bulb.id} className={s.rule} {...point(v.bulb.id)}>
                  <button
                    type="button"
                    className={s.ruleName}
                    aria-pressed={h.picked === v.bulb.id}
                    onClick={() => {
                      act.pick(h.picked === v.bulb.id ? null : v.bulb.id)
                    }}
                  >
                    <Dot state={v.state} />
                    {v.bulb.name}
                  </button>
                  <span className={s.ruleMeta}>
                    <span className={s.muted}>{v.room}</span>
                    <StateWord v={v} plain />
                  </span>
                  <DeleteAsk
                    what={`the rule on ${v.bulb.name}`}
                    onDelete={() => {
                      act.remove(v.bulb.id)
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {waiting.length > 0 && (
          <section className={s.goal} data-waiting="" aria-label="Waiting for your OK">
            <header>
              <h3>Waiting for your OK</h3>
            </header>
            <ul>
              {waiting.map((v) => (
                <li key={v.bulb.id} className={s.rule} {...point(v.bulb.id)}>
                  <button
                    type="button"
                    className={s.ruleName}
                    aria-pressed={h.picked === v.bulb.id}
                    onClick={() => {
                      act.pick(h.picked === v.bulb.id ? null : v.bulb.id)
                    }}
                  >
                    <Dot state={v.state} />
                    {v.bulb.name}
                  </button>
                  <span className={s.ruleMeta}>
                    <span className={s.muted}>{v.room}</span>
                    <span>{v.draft?.line}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className={s.muted}>
              Approve in the hub&apos;s inbox or in Telegram. Nothing is on until then.
            </p>
          </section>
        )}
        {h.roomRules.length > 0 && needle === '' && (
          <section className={s.old} aria-label="Older room rules">
            <h3>Older room rules</h3>
            {h.roomRules.map((r) => {
              const goal = goalOf(r.goal)
              return (
                <p key={r.room}>
                  <span>
                    All of {r.room}
                    {goal === undefined ? '' : ` · ${ruleLine(goal)}`}
                  </span>
                  <DeleteAsk
                    what={`the room rule on ${r.room}`}
                    onDelete={() => {
                      act.removeRoom(r.room)
                    }}
                  />
                </p>
              )
            })}
          </section>
        )}
      </div>
      <div className={s.listCol}>
        <h2 className={s.listTitle}>
          Free bulbs <span>{views.filter(isOpen).length}</span>
          {views.length > FILTER_PAST && (
            <input
              type="search"
              className={s.input}
              value={find}
              placeholder="Find a bulb or a room"
              aria-label="Find a bulb or a room"
              onChange={(e) => {
                setFind(e.target.value)
              }}
            />
          )}
        </h2>
        {rooms.length === 0 && (
          <p className={s.muted}>No free bulb{needle === '' ? '' : ' matches'}.</p>
        )}
        {rooms.map((r) => {
          const open = r.views.find((v) => v.bulb.id === h.picked)
          return (
            <section key={r.room} className={s.room} aria-label={r.room}>
              <h3>{r.room}</h3>
              <div className={s.chips}>
                {r.views.map((v) => (
                  <button
                    key={v.bulb.id}
                    type="button"
                    className={s.chip}
                    aria-pressed={h.picked === v.bulb.id}
                    {...point(v.bulb.id)}
                    onClick={() => {
                      act.pick(h.picked === v.bulb.id ? null : v.bulb.id)
                    }}
                  >
                    <Dot state={v.state} />
                    {v.bulb.name}
                  </button>
                ))}
              </div>
              {open !== undefined && <RuleBox v={open} h={h} act={act} focus={focus} />}
            </section>
          )
        })}
        {cant.length > 0 && (
          <section className={s.cant} aria-label="Can't show red">
            <h3>
              <Dot state="cant" />
              Can&apos;t show red <span>{cant.length}</span>
            </h3>
            <p>
              {whites.length > 0 && `Whites only: ${listed(whites)}. `}
              {dims.length > 0 && `Brightness only: ${listed(dims)}. `}
              No rule fits these.
            </p>
          </section>
        )}
      </div>
    </div>
  )
}
