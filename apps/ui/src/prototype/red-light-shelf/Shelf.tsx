// Red Light's bulbs and rules, direction A, "the switchboard": prototype.html?bulbs=shelf. A tidy
// ledger: the ruled bulbs lifted out under their goal (the time is the goal's, shown once at the
// group's head, a thin rail tying its bulbs), the free bulbs below as chips by room, the bulbs
// that can't show red as one quiet line. Static: the house is invented (data.ts), picking, the
// box, Change time and Delete keep local state, nothing calls core. The hash sets the scene:
// #place=ring|page|widget&count=8|22|40&state=empty|mixed|red|picking|waiting. Dev only.
import { Button, Card, Stat } from '@silas/ui'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  cantShowRed,
  draftOf,
  duration,
  freeByRoom,
  groupsOf,
  modelFor,
  needsFilter,
  SCORE,
  SHOWS,
  type Bulb,
  type Count,
  type Model,
  type Place,
  type RuleGroup,
  type RuleRow,
  type State,
} from './data.ts'
import s from './shelf.module.css'

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

interface Route {
  place: Place
  count: Count
  state: State
}

const PLACES: readonly Place[] = ['ring', 'page', 'widget']
const COUNTS: readonly Count[] = [8, 22, 40]
const STATES: readonly State[] = ['empty', 'mixed', 'red', 'picking', 'waiting']

function parse(hash: string): Route {
  const q = new URLSearchParams(hash.slice(1))
  return {
    place: PLACES.find((p) => p === q.get('place')) ?? 'ring',
    count: COUNTS.find((c) => String(c) === q.get('count')) ?? 22,
    state: STATES.find((v) => v === q.get('state')) ?? 'mixed',
  }
}

/** What the owner can do to the ledger; all of it local state here. */
interface Act {
  pick: (bulb: string | null) => void
  /** Drafts a rule for a bulb; the plain line to show when the draft failed, else null. */
  draft: (bulb: string, text: string) => string | null
  setTime: (goal: string, time: string) => void
  free: (bulb: string) => void
  dropOld: (id: string) => void
}

interface View {
  m: Model
  act: Act
  place: Place
}

type MarkKind = RuleRow['state'] | 'free' | 'waiting' | 'plain'

/** The bulb mark: the one place a state gets a shape and a colour; a word always goes with it. */
function Mark({ kind }: { kind: MarkKind }) {
  return (
    <svg
      className={s.mark}
      data-kind={kind}
      viewBox="0 0 16 20"
      width="14"
      height="18"
      aria-hidden="true"
    >
      <path d="M8 1.5a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.2 1.1 2.2h5c0-1 .4-1.6 1.1-2.2A6 6 0 0 0 8 1.5Z" />
      <rect x="5.5" y="15.6" width="5" height="3" rx="1" />
    </svg>
  )
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={s.chevron}
      data-open={open ? '' : undefined}
      viewBox="0 0 10 10"
      width="10"
      height="10"
      aria-hidden="true"
    >
      <path d="M3 1.5 7 5 3 8.5" />
    </svg>
  )
}

function IconButton({ label, icon }: { label: string; icon: 'page' | 'door' | 'close' }) {
  return (
    <button type="button" className={s.icon} aria-label={label} title={label}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        {icon === 'close' ? (
          <path d="M4 4l8 8M12 4l-8 8" />
        ) : icon === 'page' ? (
          <path d="M9 3h4v4M13 3 8 8M6 4H3v9h9v-3" />
        ) : (
          <path d="M7 13H3V9M3 13l5-5M10 12h3V3H4v3" />
        )}
      </svg>
    </button>
  )
}

function Head({ place }: { place: Place }) {
  if (place === 'ring') {
    return (
      <header className={s.ringHead}>
        <IconButton label="Open as a page" icon="page" />
        <h1 className={s.title}>Red Light</h1>
        <IconButton label="Close" icon="close" />
      </header>
    )
  }
  return (
    <header className={s.pageHead}>
      <h1 className={s.title}>Red Light</h1>
      <IconButton
        label={place === 'page' ? 'Back to the door' : 'Open as a page'}
        icon={place === 'page' ? 'door' : 'page'}
      />
      <IconButton label="Close" icon="close" />
    </header>
  )
}

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

/** The week's string of lights; `small` is the strip's, dots only. */
function Week({ small = false }: { small?: boolean }) {
  return (
    <span className={small ? s.dots : s.week} aria-label={small ? undefined : 'This week'}>
      {SCORE.week.map((bulb, i) => (
        <span key={String(i)} className={s.day}>
          <i data-bulb={bulb} />
          {!small && DAY_LETTERS[i]}
        </span>
      ))}
    </span>
  )
}

/** The score as one line where the bulbs need the room (the disc, the widget); it opens the panels. */
function ScoreStrip({
  m,
  open,
  toggle,
  red = false,
}: {
  m: Model
  open: boolean
  toggle: () => void
  /** In the disc, while a light is red: the strip is the red card, and still opens the score. */
  red?: boolean
}) {
  if (!m.scored) return <p className={s.strip}>Nothing to count yet</p>
  const more = (
    <span className={s.more}>
      {open ? 'Bulbs' : 'Score'} <Chevron open={open} />
    </span>
  )
  if (red) {
    return (
      <button type="button" className={s.strip} data-red="" aria-expanded={open} onClick={toggle}>
        <span className={s.nums}>
          <Mark kind="red" />
          <b>A light is red</b> {duration(m.redFor)}
        </span>
        <span className={s.stripLine}>Example Portal · Example Goal {more}</span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={s.strip}
      aria-expanded={open}
      aria-label={`Score: ${String(SCORE.dodged)} dodged this week, ${String(SCORE.redMinutes)} red minutes, ${String(SCORE.fixed)} fixed. ${open ? 'Back to the bulbs' : 'Show the whole score'}`}
      onClick={toggle}
    >
      <span className={s.nums}>
        <b>{SCORE.dodged}</b> dodged <b>{SCORE.redMinutes}</b> red min <b>{SCORE.fixed}</b> fixed
      </span>
      <span className={s.stripLine}>
        This week <Week small />
        {more}
      </span>
    </button>
  )
}

function Stats() {
  return (
    <>
      <Stat label="Dodged this week" value={SCORE.dodged} sub={SCORE.record} />
      <Stat
        label="Red minutes"
        value={SCORE.redMinutes}
        sub={`last week ${String(SCORE.lastWeekRedMinutes)}`}
      />
      <Stat label="Turned off" value={SCORE.fixedAllTime} sub="all time" />
      <Stat label="Dodged" value={SCORE.dodgedAllTime} sub="all time" />
      <Stat label="Fastest fix" value={SCORE.fastest} sub="ever" />
      <Stat label="Red over 4 h" value={SCORE.longRed} sub="all time" />
    </>
  )
}

const WEEK_LINE = `This week: fixed ${String(SCORE.fixed)} · gave up ${String(SCORE.gaveUp)} · clean weeks ${String(SCORE.cleanWeeks)}`

/** The score's panels as the portal has them today, for the disc and the widget. */
function ScorePanels() {
  return (
    <section className={s.section} aria-label="Score">
      <div className={s.panels}>
        <Stats />
      </div>
      <Week />
      <p className={s.note}>{WEEK_LINE}</p>
    </section>
  )
}

/** On the page the score is one strip across the top: the six panels and the week in a row. */
function ScoreRow({ m }: { m: Model }) {
  if (!m.scored) return <p className={s.note}>Nothing to count yet</p>
  return (
    <section className={s.scoreRow} aria-label="Score">
      <Stats />
      <div className={s.weekCell}>
        <Week />
        <p className={s.note}>
          fixed {SCORE.fixed} · gave up {SCORE.gaveUp} · clean weeks {SCORE.cleanWeeks}
        </p>
      </div>
    </section>
  )
}

function RedCard({ m }: { m: Model }) {
  return (
    <Card title="A light is red" accent="bad" aside={duration(m.redFor)}>
      <p className={s.redGoal}>Example Portal · Example Goal</p>
    </Card>
  )
}

const STATE_WORD: Record<RuleRow['state'], string> = {
  armed: 'Armed',
  red: 'Red now',
  off: 'Switched off',
  unreachable: 'Unreachable',
}

const listed = (names: readonly string[]): string =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`

/** One ruled bulb: its mark, name, room and state in words; Delete asks once more in the row. */
function Row({ r, m, act }: { r: RuleRow; m: Model; act: Act }) {
  const [asking, setAsking] = useState(false)
  if (asking) {
    return (
      <li className={s.row} data-asking="">
        <Mark kind={r.state} />
        <span className={s.ask}>Delete {r.bulb.name}’s rule?</span>
        <button
          type="button"
          className={s.quiet}
          data-strong=""
          onClick={() => {
            act.free(r.bulb.id)
          }}
        >
          Yes, delete
        </button>
        <button
          type="button"
          className={s.quiet}
          autoFocus
          onClick={() => {
            setAsking(false)
          }}
        >
          Keep it
        </button>
      </li>
    )
  }
  return (
    <li className={s.row} data-state={r.state}>
      <Mark kind={r.state} />
      <span className={s.name}>{r.bulb.name}</span>
      <span className={s.room}>{r.bulb.room ?? 'No room'}</span>
      <span className={s.state}>
        {STATE_WORD[r.state]}
        {r.state === 'red' && ` · ${duration(m.redFor)}`}
      </span>
      <button
        type="button"
        className={s.quiet}
        data-reveal=""
        aria-label={`Delete ${r.bulb.name}’s rule`}
        onClick={() => {
          setAsking(true)
        }}
      >
        Delete
      </button>
    </li>
  )
}

/** A goal and its bulbs. The time sits once, at the head, with Change time: it is the goal's. */
function Group({ g, m, act }: { g: RuleGroup; m: Model; act: Act }) {
  const [editing, setEditing] = useState(false)
  const [time, setTime] = useState(g.time)
  const n = g.rows.length
  return (
    <div className={s.group} role="group" aria-label={`${g.goal.name} by ${g.time}`}>
      <div className={s.head}>
        <i className={s.knot} aria-hidden="true" />
        <h3 className={s.goal}>{g.goal.name}</h3>
        <span className={s.tally}>{n === 1 ? '1 bulb' : `${String(n)} bulbs`}</span>
        {editing ? (
          <form
            className={s.edit}
            onSubmit={(e) => {
              e.preventDefault()
              if (time !== '') act.setTime(g.goal.id, time)
              setEditing(false)
            }}
          >
            <label className={s.by}>
              by
              <input
                type="time"
                className={s.field}
                autoFocus
                aria-label={`New time for ${g.goal.name}`}
                value={time}
                onChange={(e) => {
                  setTime(e.target.value)
                }}
              />
            </label>
            <button type="submit" className={s.quiet} data-strong="">
              Save
            </button>
            <button
              type="button"
              className={s.quiet}
              onClick={() => {
                setEditing(false)
              }}
            >
              Cancel
            </button>
          </form>
        ) : (
          <>
            <span className={s.due}>
              <b>by {g.time}</b>
              {g.day}
            </span>
            <button
              type="button"
              className={s.quiet}
              data-end=""
              aria-label={`Change time for ${g.goal.name}, now ${g.time}`}
              onClick={() => {
                setTime(g.time)
                setEditing(true)
              }}
            >
              Change time
            </button>
          </>
        )}
      </div>
      {editing && (
        <p className={s.moves}>
          {n === 1
            ? `Moves ${g.rows[0]?.bulb.name ?? ''}.`
            : `The time is the goal’s: ${listed(g.rows.map((r) => r.bulb.name))} move together.`}
        </p>
      )}
      <ul className={s.rows}>
        {g.rows.map((r) => (
          <Row key={r.bulb.id} r={r} m={m} act={act} />
        ))}
      </ul>
    </div>
  )
}

/** The ledger's top: the drafts waiting for the OK first, then every ruled bulb under its goal. */
function Rules({ m, act }: View) {
  const groups = groupsOf(m)
  const waiting = m.bulbs.filter((b) => b.id in m.waiting)
  const total = groups.reduce((sum, g) => sum + g.rows.length, 0)
  return (
    <section className={s.section} aria-labelledby="shelf-rules">
      <h2 id="shelf-rules" className={s.heading}>
        Rules <span className={s.count}>{total}</span>
      </h2>
      {total === 0 && waiting.length === 0 && (
        <p className={s.note}>No rule is on. Pick a free bulb and type its rule.</p>
      )}
      {waiting.length > 0 && (
        <div className={s.group} data-waiting="" role="group" aria-label="Waiting for your OK">
          <div className={s.head}>
            <i className={s.knot} aria-hidden="true" />
            <h3 className={s.goal}>Waiting for your OK</h3>
            <span className={s.where}>Approve in the hub’s inbox or on Telegram</span>
          </div>
          <ul className={s.rows}>
            {waiting.map((b) => (
              <li key={b.id} className={s.row} data-state="waiting">
                <Mark kind="waiting" />
                <span className={s.name}>{b.name}</span>
                <span className={s.room}>{b.room ?? 'No room'}</span>
                <span className={s.line}>{m.waiting[b.id]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {groups.map((g) => (
        <Group key={g.goal.id} g={g} m={m} act={act} />
      ))}
    </section>
  )
}

/** The box for the picked bulb: one typed line and a gold Draft; a goal's button fills the line. */
function RuleBox({ bulb, m, act }: { bulb: Bulb; m: Model; act: Act }) {
  const [text, setText] = useState('')
  const [failed, setFailed] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus({ preventScroll: true })
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div ref={box} className={s.box} role="group" aria-label={`Rule for ${bulb.name}`}>
      <div className={s.boxHead}>
        <strong>Rule for {bulb.name}</strong>
        <button
          type="button"
          className={s.quiet}
          onClick={() => {
            act.pick(null)
          }}
        >
          Cancel
        </button>
      </div>
      <form
        className={s.boxLine}
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim() !== '') setFailed(act.draft(bulb.id, text))
        }}
      >
        <input
          ref={input}
          type="text"
          className={s.field}
          aria-label={`Rule for ${bulb.name}`}
          placeholder="Example Goal by 10:00"
          maxLength={200}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
          }}
        />
        <Button variant="primary" type="submit" className={s.draft}>
          Draft
        </Button>
      </form>
      <div className={s.fills}>
        <span>Goals:</span>
        {m.goals.map((g) => (
          <button
            key={g.id}
            type="button"
            className={s.fill}
            onClick={() => {
              setText(`${g.name} by ${g.time ?? ''}`)
              input.current?.focus()
            }}
          >
            {g.name}
            <span>{g.time === null ? 'no time yet' : `by ${g.time}`}</span>
          </button>
        ))}
      </div>
      {failed !== null && (
        <p className={s.failed} role="alert">
          {failed}
        </p>
      )}
    </div>
  )
}

function DullToggle({ n, open, toggle }: { n: number; open: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      className={s.quiet}
      data-dull=""
      aria-expanded={open}
      aria-controls="shelf-dull"
      onClick={toggle}
    >
      {n === 1 ? '1 bulb can’t show red' : `${String(n)} bulbs can’t show red`}
      <Chevron open={open} />
    </button>
  )
}

/** The bulbs that take no rule, each with what it can show; opened from the quiet line. */
function DullList({ m, scroll = false }: { m: Model; scroll?: boolean }) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (scroll) list.current?.scrollIntoView({ block: 'nearest' })
  }, [scroll])
  return (
    <ul ref={list} id="shelf-dull" className={s.dull} aria-label="Bulbs that can’t show red">
      {cantShowRed(m).map((b) => (
        <li key={b.id}>
          <Mark kind="plain" />
          <span className={s.name}>{b.name}</span>
          <span className={s.room}>{b.room ?? 'No room'}</span>
          <span className={s.state}>{SHOWS[b.kind]}</span>
        </li>
      ))}
    </ul>
  )
}

interface FreeProps extends View {
  filter: string
  setFilter: (v: string) => void
  dull: boolean
  setDull: (v: boolean) => void
}

/** The ledger's lower half: free bulbs as chips by room; the picked chip's box opens in place. */
function Free({ m, act, place, filter, setFilter, dull, setDull }: FreeProps) {
  const rooms = freeByRoom(m, filter)
  const total = freeByRoom(m).reduce((sum, g) => sum + g.bulbs.length, 0)
  const plain = cantShowRed(m).length
  return (
    <section className={s.section} aria-labelledby="shelf-free">
      <div className={s.headingRow}>
        <h2 id="shelf-free" className={s.heading}>
          Free bulbs <span className={s.count}>{total}</span>
        </h2>
        {needsFilter(m) && (
          <input
            type="search"
            className={s.find}
            placeholder="Find a bulb or room"
            aria-label="Find a free bulb by its name or room"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
            }}
          />
        )}
      </div>
      {total === 0 ? (
        <p className={s.note}>Every colour bulb has its rule.</p>
      ) : (
        rooms.length === 0 && <p className={s.note}>No free bulb matches.</p>
      )}
      <div className={s.rooms}>
        {rooms.map((g) => {
          const open = g.bulbs.find((b) => b.id === m.picked)
          const room = g.room ?? 'No room'
          return (
            <Fragment key={room}>
              <div className={s.roomRow} role="group" aria-label={room}>
                <h3 className={s.roomName}>{room}</h3>
                <div className={s.chips}>
                  {g.bulbs.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={s.chip}
                      aria-pressed={b.id === m.picked}
                      title={`Give ${b.name} a rule`}
                      onClick={() => {
                        act.pick(b.id === m.picked ? null : b.id)
                      }}
                    >
                      <Mark kind="free" />
                      {b.name}
                    </button>
                  ))}
                </div>
              </div>
              {open !== undefined && <RuleBox key={open.id} bulb={open} m={m} act={act} />}
            </Fragment>
          )
        })}
      </div>
      {place !== 'ring' && plain > 0 && (
        <div className={s.dullWrap}>
          <DullToggle
            n={plain}
            open={dull}
            toggle={() => {
              setDull(!dull)
            }}
          />
          {dull && <DullList m={m} />}
        </div>
      )}
    </section>
  )
}

/** A rule from before the bulbs (a whole room turns red): one quiet row with its Delete. */
function OldRules({ m, act }: { m: Model; act: Act }) {
  const [asking, setAsking] = useState<string | null>(null)
  return (
    <>
      {m.oldRules.map((o) =>
        asking === o.id ? (
          <p key={o.id} className={s.old}>
            Delete the {o.room} rule?
            <button
              type="button"
              className={s.quiet}
              data-strong=""
              onClick={() => {
                act.dropOld(o.id)
              }}
            >
              Yes, delete
            </button>
            <button
              type="button"
              className={s.quiet}
              autoFocus
              onClick={() => {
                setAsking(null)
              }}
            >
              Keep it
            </button>
          </p>
        ) : (
          <p key={o.id} className={s.old}>
            <span>
              Old room rule · {o.room} · {o.goal} by {o.time}
            </span>
            <button
              type="button"
              className={s.quiet}
              aria-label={`Delete the old ${o.room} rule`}
              onClick={() => {
                setAsking(o.id)
              }}
            >
              Delete
            </button>
          </p>
        ),
      )}
    </>
  )
}

function Body({ place, count, state }: Route) {
  const [m, setM] = useState(() => modelFor(count, state))
  const [score, setScore] = useState(false)
  const [dull, setDull] = useState(false)
  const [filter, setFilter] = useState('')
  // In the disc: whether the ledger is longer than its band, so the way down to Free bulbs shows
  // only when they can be out of sight.
  const band = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = band.current
    if (el !== null) setLong(el.scrollHeight > el.clientHeight + 1)
  }, [m, score, filter, place])
  const act: Act = {
    pick: (picked) => {
      setM((was) => ({ ...was, picked }))
    },
    draft: (bulb, text) => {
      const read = draftOf(m, text)
      if (read === null) {
        return 'No goal and time found in that line. A rule reads like: Example Goal by 10:00.'
      }
      setM((was) => ({
        ...was,
        picked: null,
        waiting: { ...was.waiting, [bulb]: `${read.goal.name} by ${read.time}` },
      }))
      return null
    },
    setTime: (goal, time) => {
      setM((was) => ({
        ...was,
        goals: was.goals.map((g) => (g.id === goal ? { ...g, time } : g)),
      }))
    },
    free: (bulb) => {
      setM((was) => ({
        ...was,
        rules: Object.fromEntries(Object.entries(was.rules).filter(([id]) => id !== bulb)),
      }))
    },
    dropOld: (id) => {
      setM((was) => ({ ...was, oldRules: was.oldRules.filter((o) => o.id !== id) }))
    },
  }
  const red = Object.values(m.rules).some((r) => r.state === 'red')
  const plain = cantShowRed(m).length
  const view = { m, act, place }
  const free = (
    <Free {...view} filter={filter} setFilter={setFilter} dull={dull} setDull={setDull} />
  )
  const strip = (
    <ScoreStrip
      m={m}
      open={score}
      toggle={() => {
        setScore(!score)
      }}
    />
  )

  if (place === 'page') {
    return (
      <div className={s.root} data-place="page" data-wb-family="glass">
        <Head place={place} />
        <div className={s.pageBody}>
          {red && <RedCard m={m} />}
          <ScoreRow m={m} />
          <div className={s.cols}>
            <div className={s.col}>
              <Rules {...view} />
              <OldRules m={m} act={act} />
            </div>
            {free}
          </div>
        </div>
      </div>
    )
  }

  if (place === 'widget') {
    return (
      <div className={s.root} data-place="widget" data-wb-family="glass">
        <div className={s.window}>
          <Head place={place} />
          {red && <RedCard m={m} />}
          {strip}
          {score && <ScorePanels />}
          <Rules {...view} />
          <OldRules m={m} act={act} />
          {free}
        </div>
      </div>
    )
  }

  // The disc: a cap shaped to the top of the circle (the header, the score in one line), the
  // ledger scrolling across the wide middle, and a cap shaped to the bottom (the two ways down
  // the ledger, then the next deadline). Nothing but the middle band moves.
  const next = groupsOf(m).find((g) => !g.red) ?? groupsOf(m)[0]
  const freeCount = freeByRoom(m).reduce((sum, g) => sum + g.bulbs.length, 0)
  const toFree = () => {
    setScore(false)
    // After the ledger is back in the band: bring Free bulbs up and put the keyboard in it.
    requestAnimationFrame(() => {
      const section = document.getElementById('shelf-free')?.closest('section')
      section?.scrollIntoView({ block: 'start' })
      section?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
    })
  }
  return (
    <div className={s.root} data-place="ring" data-wb-family="glass">
      <div className={s.disc}>
        <div className={s.capTop}>
          <Head place={place} />
          <ScoreStrip
            m={m}
            open={score}
            red={red}
            toggle={() => {
              setScore(!score)
            }}
          />
        </div>
        <div ref={band} className={s.band}>
          {score ? (
            <ScorePanels />
          ) : (
            <>
              <div className={s.col}>
                <Rules {...view} />
                <OldRules m={m} act={act} />
              </div>
              {free}
              {dull && <DullList m={m} scroll />}
            </>
          )}
        </div>
        <div className={s.capBottom}>
          <div className={s.jumps}>
            {long && freeCount > 0 && (
              <button type="button" className={s.quiet} onClick={toFree}>
                {freeCount === 1 ? '1 free bulb' : `${String(freeCount)} free bulbs`}
                <Chevron open />
              </button>
            )}
            {long && freeCount > 0 && plain > 0 && <i aria-hidden="true">·</i>}
            {plain > 0 && (
              <DullToggle
                n={plain}
                open={dull && !score}
                toggle={() => {
                  setDull(score ? true : !dull)
                  setScore(false)
                }}
              />
            )}
          </div>
          {next !== undefined && (
            <p className={s.next}>
              Next deadline {next.day} {next.time}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

export function Shelf() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const route = useMemo(() => parse(hash), [hash])
  // A new scene starts from its own stand-in state.
  return <Body key={hash} {...route} />
}
