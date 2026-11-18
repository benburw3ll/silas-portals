// Red Light's bulbs and rules, direction B "the ring of bulbs": prototype.html?bulbs=ring. The
// house's bulbs are lamps on a string round the inside of the disc, an arc per room; the middle
// reads the rules, or the one lamp picked. Static: the data is invented (data.ts), the picking,
// the box, Change time and Delete keep local state, nothing calls core. The hash sets the view:
// #place=ring|page|widget&count=8|22|40&state=empty|mixed|red|picking|waiting. Dev only.
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react'
import {
  byGoal,
  byRoom,
  COUNTS,
  drafted,
  house,
  isOpen,
  isRuled,
  ruleLine,
  SCENES,
  SCORE,
  stateWords,
  viewOf,
  type Count,
  type House,
  type Scene,
  type View,
} from './data.ts'
import { List } from './List.tsx'
import { BulbCard, DeleteAsk, Dot, RedCard, Score, Week, type Act } from './parts.tsx'
import { Ring } from './Ring.tsx'
import s from './ring.module.css'

const PLACES = ['ring', 'page', 'widget'] as const
type Place = (typeof PLACES)[number]

/** The gate's window, and the disc it shows (the brief's sizes). */
const WINDOW = { width: 584, height: 544 }
const DISC = 544

interface Route {
  place: Place
  count: Count
  scene: Scene
}

function parse(hash: string): Route {
  const q = new URLSearchParams(hash.slice(1))
  const count = Number(q.get('count'))
  return {
    place: PLACES.find((p) => p === q.get('place')) ?? 'ring',
    count: COUNTS.find((c) => c === count) ?? 22,
    scene: SCENES.find((x) => x === q.get('state')) ?? 'mixed',
  }
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

const onResize = (cb: () => void) => {
  window.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('resize', cb)
  }
}

export function RedLightRing() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const route = useMemo(() => parse(hash), [hash])
  return <Body key={hash} {...route} />
}

interface PlaceProps {
  h: House
  views: readonly View[]
  hot: string | null
  act: Act
  focus: boolean
}

function Body({ place, count, scene }: Route) {
  const [h, setH] = useState(() => house(count, scene))
  const [hot, setHot] = useState<string | null>(null)
  // True once a bulb was picked here (not by the hash): the rule box then takes the caret.
  const [focus, setFocus] = useState(false)
  const views = useMemo(() => h.bulbs.map((b) => viewOf(h, b)), [h])
  const without = <T,>(map: Readonly<Record<string, T>>, id: string) =>
    Object.fromEntries(Object.entries(map).filter(([key]) => key !== id))
  const act: Act = {
    pick: (id) => {
      setFocus(true)
      setH((was) => ({ ...was, picked: id }))
    },
    hot: setHot,
    draft: (id, line) => {
      setH((was) => ({
        ...was,
        drafts: { ...was.drafts, [id]: { line, failed: drafted(was, line) === null } },
      }))
    },
    retime: (goal, time) => {
      setH((was) => ({
        ...was,
        goals: was.goals.map((g) => (g.id === goal ? { ...g, time } : g)),
      }))
    },
    remove: (id) => {
      setH((was) => ({ ...was, rules: without(was.rules, id), red: without(was.red, id) }))
    },
    removeRoom: (room) => {
      setH((was) => ({ ...was, roomRules: was.roomRules.filter((r) => r.room !== room) }))
    },
  }
  const shared = { h, views, hot, act, focus }
  // Draft, Save and Delete remove the control that had the focus. It then goes to the picked
  // bulb's lamp (or the ring's tab stop), never to nowhere.
  const root = useRef<HTMLDivElement>(null)
  const last = useRef<Element | null>(null)
  useEffect(() => {
    const was = last.current
    if (was === null || was.isConnected || document.activeElement !== document.body) return
    last.current = null
    const lamp = h.picked === null ? '[data-lamp][tabindex="0"]' : `button[data-lamp="${h.picked}"]`
    const to =
      root.current?.querySelector<HTMLElement>(lamp) ??
      root.current?.querySelector<HTMLElement>('button')
    to?.focus()
  })
  return (
    <div
      ref={root}
      className={s.root}
      data-place={place}
      data-wb-family="glass"
      onFocus={(e) => {
        last.current = e.target
      }}
    >
      {place === 'ring' ? (
        <Disc {...shared} />
      ) : place === 'page' ? (
        <Page {...shared} />
      ) : (
        <Narrow {...shared} />
      )}
    </div>
  )
}

/** One bulb in a line: what the middle says while a lamp is pointed at. */
const pointed = (v: View) =>
  `${v.bulb.name} · ${v.room} · ${v.goal === null ? stateWords(v).toLowerCase() : `${ruleLine(v.goal)}, ${stateWords(v).toLowerCase()}`}`

/** The counts, which are also the key to the lamps. */
function Counts({ views }: { views: readonly View[] }) {
  const waiting = views.filter((v) => v.state === 'waiting').length
  return (
    <p className={s.counts}>
      <span>
        <Dot state="armed" />
        {views.filter(isRuled).length} ruled
      </span>
      {waiting > 0 && (
        <span>
          <Dot state="waiting" />
          {waiting} waiting
        </span>
      )}
      <span>
        <Dot state="free" />
        {views.filter(isOpen).length} free
      </span>
      <span>
        <Dot state="cant" />
        {views.filter((v) => v.state === 'cant').length} can&apos;t show red
      </span>
    </p>
  )
}

/** The next deadline among the rules that are on, in words. */
function nextLine(h: House, views: readonly View[]): string {
  const next = byGoal(
    h,
    views.filter((v) => v.state === 'armed'),
  )[0]
  return next === undefined ? 'No rule is on.' : `Next deadline ${next.next}`
}

/** In the gate: the whole disc. The ring round the edge, the rules or one bulb in the middle. */
function Disc({ h, views, hot, act, focus }: PlaceProps) {
  const disc = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [score, setScore] = useState(false)
  // More rules than the middle holds: it scrolls, and fades out at the bottom while there is more.
  const [more, setMore] = useState(false)
  const measure = () => {
    const el = body.current
    if (el !== null) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 2)
  }
  useEffect(() => {
    const el = body.current
    const inner = el?.firstElementChild
    if (el === null || inner === null || inner === undefined) return
    const watch = new ResizeObserver(() => {
      setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 2)
    })
    watch.observe(inner)
    return () => {
      watch.disconnect()
    }
  }, [])
  const frees = byRoom(views.filter(isOpen))
  const rooms = useMemo(() => byRoom(views), [views])
  const picked = views.find((v) => v.bulb.id === h.picked) ?? null
  const hotView = views.find((v) => v.bulb.id === hot) ?? null
  const goals = byGoal(h, views)
  const waiting = views.filter((v) => v.state === 'waiting')
  const back = () => {
    const id = h.picked
    setScore(false)
    act.pick(null)
    if (id !== null) disc.current?.querySelector<HTMLElement>(`[data-lamp="${id}"]`)?.focus()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (picked !== null || score)) back()
  }
  const chip = (v: View) => (
    <button
      key={v.bulb.id}
      type="button"
      className={s.chip}
      data-hot={hot === v.bulb.id ? '' : undefined}
      onClick={() => {
        act.pick(v.bulb.id)
      }}
      onMouseEnter={() => {
        act.hot(v.bulb.id)
      }}
      onMouseLeave={() => {
        act.hot(null)
      }}
      onFocus={() => {
        act.hot(v.bulb.id)
      }}
      onBlur={() => {
        act.hot(null)
      }}
    >
      <Dot state={v.state} />
      {v.bulb.name}
      {v.state !== 'armed' && v.state !== 'waiting' && !isOpen(v) && (
        <span className={s.chipState}>{stateWords(v).toLowerCase()}</span>
      )}
    </button>
  )
  return (
    <div className={s.stage} style={WINDOW}>
      {/* Escape is the way back from a lamp's card or the score, wherever the focus is. */}
      <div ref={disc} className={s.disc} style={{ width: DISC, height: DISC }} onKeyDown={onKey}>
        <header className={s.head}>
          <button type="button" className={s.icon} aria-label="Pop out to the hub screen">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d="M9 2h5v5M14 2 8 8M6 3H2v11h11v-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
          <h1>Red Light</h1>
          <button type="button" className={s.icon} aria-label="Close">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M3 3l10 10M13 3 3 13" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        </header>
        <Ring
          size={DISC}
          rooms={rooms}
          picked={h.picked}
          hot={hot}
          onPick={(id) => {
            setScore(false)
            act.pick(id)
          }}
          onHot={act.hot}
        />
        <div ref={body} className={s.body} data-more={more ? '' : undefined} onScroll={measure}>
          <div className={s.bodyIn}>
            {picked !== null ? (
              <>
                <p className={s.pointer} aria-live="polite">
                  {hotView !== null && hotView !== picked ? pointed(hotView) : ' '}
                </p>
                <BulbCard key={picked.bulb.id} v={picked} h={h} act={act} focus={focus} />
              </>
            ) : score ? (
              <Score scored={h.scored} columns={2} />
            ) : (
              <>
                <RedCard views={views} />
                <Counts views={views} />
                <p className={s.pointer} aria-live="polite">
                  {hotView !== null ? pointed(hotView) : nextLine(h, views)}
                </p>
                {goals.length === 0 && waiting.length === 0 && (
                  <>
                    <p className={s.hint}>Pick a bulb to give it a rule.</p>
                    {frees.length <= 4 && (
                      <div className={s.chips}>{frees.flatMap((r) => r.views).map(chip)}</div>
                    )}
                    <p className={s.hint}>
                      Goals a rule can use: {h.goals.map((g) => g.name).join(', ')}.
                    </p>
                  </>
                )}
                {goals.map((g) => (
                  <section key={g.goal.id} className={s.midGoal} aria-label={ruleLine(g.goal)}>
                    <h2>
                      {ruleLine(g.goal)} <span>{g.next.split(' ')[0]}</span>
                    </h2>
                    <div className={s.chips}>{g.views.map(chip)}</div>
                  </section>
                ))}
                {waiting.length > 0 && (
                  <section className={s.midGoal} data-waiting="" aria-label="Waiting for your OK">
                    <h2>Waiting for your OK</h2>
                    <div className={s.chips}>{waiting.map(chip)}</div>
                  </section>
                )}
                {goals.length > 0 && frees.length <= 4 && (
                  <section className={s.midGoal} aria-label="Free bulbs">
                    <h2>
                      <span>Free</span>
                    </h2>
                    <div className={s.chips}>{frees.flatMap((r) => r.views).map(chip)}</div>
                  </section>
                )}
                {h.roomRules.map((r) => {
                  const goal = h.goals.find((g) => g.id === r.goal)
                  return (
                    <p key={r.room} className={s.midOld}>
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
              </>
            )}
          </div>
        </div>
        <footer className={s.foot}>
          {picked !== null || score ? (
            <button type="button" className={s.btn} onClick={back}>
              Back to the rules
            </button>
          ) : h.scored ? (
            <button
              type="button"
              className={s.scoreStrip}
              aria-label={`Score: ${String(SCORE.dodged)} dodged this week. Open the score.`}
              onClick={() => {
                setScore(true)
              }}
            >
              <Week letters={false} />
              <span>{SCORE.dodged} dodged</span>
              <span aria-hidden="true">›</span>
            </button>
          ) : (
            <p className={s.muted}>Nothing to count yet</p>
          )}
        </footer>
      </div>
    </div>
  )
}

/** Popped out on the hub screen: the ring as the map, the list beside it, the score under the map. */
function Page({ h, views, hot, act, focus }: PlaceProps) {
  const width = useSyncExternalStore(onResize, () => window.innerWidth)
  const height = useSyncExternalStore(onResize, () => window.innerHeight)
  const wide = width >= 1280 && height >= 860
  const size = wide ? 520 : Math.max(280, Math.min(360, height - 264))
  const rooms = useMemo(() => byRoom(views), [views])
  const shown = views.find((v) => v.bulb.id === (hot ?? h.picked)) ?? null
  const next = byGoal(
    h,
    views.filter((v) => v.state === 'armed'),
  )[0]?.next
  return (
    <div className={s.page} data-wide={wide ? '' : undefined}>
      <header className={s.pageHead}>
        <h1>Red Light</h1>
        <p className={s.muted}>{nextLine(h, views)}</p>
        <button type="button" className={s.btn}>
          Back to the door
        </button>
      </header>
      <RedCard views={views} />
      <div
        className={s.pageGrid}
        style={{ gridTemplateColumns: `${String(size)}px minmax(0, 1fr)` }}
      >
        <div className={s.mapCol}>
          <div className={s.map} style={{ width: size, height: size }}>
            <Ring
              size={size}
              rooms={rooms}
              picked={h.picked}
              hot={hot}
              onPick={act.pick}
              onHot={act.hot}
              fontSize={13}
            />
            <div className={s.mapMid} style={{ width: size * (wide ? 0.5 : 0.44) }}>
              <Counts views={views} />
              <p className={s.mapNow} aria-live="polite">
                {shown === null ? (
                  <>
                    <span className={s.muted}>Next deadline</span>
                    <strong>{next ?? 'No rule is on'}</strong>
                    <span className={s.muted}>{' '}</span>
                  </>
                ) : (
                  <>
                    <span className={s.muted}>{shown.room}</span>
                    <strong>{shown.bulb.name}</strong>
                    <span className={s.state} data-state={shown.state}>
                      {shown.goal === null ? '' : `${ruleLine(shown.goal)} · `}
                      {stateWords(shown)}
                    </span>
                  </>
                )}
              </p>
              {wide && h.scored && (
                <p className={s.mapWeek}>
                  <Week letters />
                  <span className={s.muted}>{SCORE.dodged} dodged this week</span>
                </p>
              )}
            </div>
          </div>
          <Score scored={h.scored} columns={3} week={!wide} />
        </div>
        <List
          h={h}
          views={views}
          hot={hot}
          act={act}
          shape={wide ? 'wide' : 'page'}
          focus={focus}
        />
      </div>
    </div>
  )
}

/** The plain widget window, 340 px: the ring does not fit, so the list alone. */
function Narrow({ h, views, hot, act, focus }: PlaceProps) {
  return (
    <div className={s.narrow}>
      <header className={s.narrowHead}>
        <h1>Red Light</h1>
        <p className={s.muted}>{nextLine(h, views)}</p>
      </header>
      <RedCard views={views} />
      <Score scored={h.scored} columns={2} />
      <Counts views={views} />
      <List h={h} views={views} hot={hot} act={act} shape="widget" focus={focus} />
    </div>
  )
}
