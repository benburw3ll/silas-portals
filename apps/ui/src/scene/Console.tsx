// The console (#697, docs/design/desktop-console.md sections 6 to 8, ADR-0038): in the `console`
// gate style the scene page draws a strip that says in one word whether anything needs the owner,
// a rail with a row per portal, the glance slots as tiles and, in the pane while no body is open,
// the summary; under a body's window, until the body has painted, a loading line. Where each part
// goes is the shell's (`console` in its rects, #695): open, closed or grown round a body
// (ADR-0069), every part moving to its new place on one spring (spring.ts). With no shell the
// page places it by the same rule and keeps its own open state. It reads only what the scene
// page reads, writes nothing to core, calls no portal and reads no art slot. A rail row is a
// portal's glyph and name, with no value, dot or key; a portal under another as a tab shares its
// row, red while that tab is (tabs.ts, ADR-0068 decision 7). The status chip, while it counts
// portals, opens a list of them with their reasons (chip.tsx). While all is clear, the ticker
// names an unread weekly report (#147), and its press opens the chat; the chip stays as it is.
import { KeepGlyph, LineText, Num } from '@silas/ui'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { chipLabel, chipListTitle, ChipListPanel, useChipList } from './chip.tsx'
import styles from './Console.module.css'
import { consoleRects } from './console.ts'
import { STATE_WORDS, type BarKeys, type Portal, type SceneData } from './data.ts'
import { useEntry } from './entry.ts'
import { useBodyPainted, useFocusView } from './focus.ts'
import { GlyphIcon } from './glyphs.tsx'
import type { ConsoleRects } from './rects.ts'
import { place, useReducedMotion, type Rects, type SceneShell } from './Scene.tsx'
import { SlotRail, useOwnCore, type Rect } from './slots/SlotRail.tsx'
import { useSlotViews, type SlotCore } from './slots/useSlotViews.ts'
import { MOTION, useBlock, type Motion } from './spring.ts'
import {
  beltSummary,
  clockTime,
  consoleStatus,
  dueOf,
  isDone,
  nextItem,
  reasonOf,
  span,
  wanting,
} from './status.ts'
import { opensTo, railRows, rowOf, useBodyTabs } from './tabs.ts'

const HUB_PAGE = 'portals'
/** How many portals the Overview lists under "Wants something" before it says how many more. */
const WANTS_SHOWN = 6
/** The ticker while core cannot be reached (#835): what is wrong, and that nothing is asked. */
const OFFLINE_LINE = 'Core is not answering. Trying again.'
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
const pad = (n: number) => String(n).padStart(2, '0')
/** "WED 18 NOV", in this machine's zone: the part of the clock a narrow strip drops (#878). */
const dateText = (d: Date) =>
  `${DAYS[d.getDay()] ?? ''} ${String(d.getDate())} ${MONTHS[d.getMonth()] ?? ''}`
/** "21:26:05", in this machine's zone. */
const timeText = (d: Date) => `${clockTime(d)}:${pad(d.getSeconds())}`

/**
 * The prompt control's tooltip (#974): that the prompt is the row below, what it is for and its
 * keys, "Super" said as the Windows key, and where to change them when another app holds them
 * (the owner's finding, 2026-11-20: the `>_` alone didn't say).
 */
export function barHint(bar: BarKeys | null | undefined): string {
  const what = "The prompt is below: tell Silas about your day, or type / for a portal's command"
  if (bar === null || bar === undefined) return what
  const keys = bar.keys.replace(/\bSuper\b/g, 'Win')
  return bar.taken
    ? `${what}. Its keys, ${keys}, are held by another app: change them on the hub's Settings page.`
    : `${what} (${keys})`
}

/**
 * A row's tooltip: the line's value while ready, else its state word ("Set up" for setup). The
 * row itself is its glyph and name alone (the owner, 2026-11-27: "1 person", "1 photo kept" and
 * the dots beside every name were clutter); the status chip still counts what wants the owner.
 */
const rowValue = (p: Portal) =>
  p.value ?? (p.state.word === STATE_WORDS.needsSetup ? 'Set up' : p.state.word)

/** The Overview row's glyph, four panes, so its name starts where every portal's does. */
const OverviewGlyph = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z" />
  </svg>
)

/**
 * The time now, again each second while the page is visible. The clock and the `T` time are
 * information, so they tick under reduced motion too.
 */
function useNow(clock: () => Date): Date {
  const [now, setNow] = useState(clock)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const run = () => {
      clearInterval(timer)
      if (document.visibilityState === 'hidden') return
      setNow(clock())
      timer = setInterval(() => {
        setNow(clock())
      }, 1000)
    }
    run()
    document.addEventListener('visibilitychange', run)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', run)
    }
  }, [clock])
  return now
}

/** The panel's hairline: its parts are placed inside it (layout.rs, `console::BORDER`). */
const HAIRLINE = 1
/** The chip's list sits this far inside the rail's column, as the rail's rows do. */
const CHIP_LIST_INSET = 8

/**
 * A part of the console (the strip, the rail, the pane) inside the panel, which clips it: placed
 * from the panel's top-left as the open (or grown) console has it, under the strip. While the
 * panel moves, its parts ride with its top, so the body slides up out of the strip as the
 * console opens and back under it as it closes; closed, the panel's foot cuts them off.
 */
function inPanel(r: Rect, c: ConsoleRects): Rect {
  return {
    x: r.x - c.panel.x - HAIRLINE,
    y: r.y - c.strip.y - HAIRLINE,
    width: r.width,
    height: r.height,
  }
}

const Chevron = ({ up }: { up: boolean }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d={up ? 'M4 9.5l4-4 4 4' : 'M4 6.5l4 4 4-4'} />
  </svg>
)

export function Console({
  rects,
  data,
  shell,
  core: givenCore,
  clock,
}: {
  /** The shell's rects; their `console` parts are null with no shell, or one it could not read. */
  rects: Pick<Rects, 'focusOpen' | 'focusPlace' | 'hubOpen' | 'motion'> & {
    console: ConsoleRects | null
  }
  data: SceneData
  shell: SceneShell
  core: SlotCore | undefined
  clock: () => Date
}) {
  const core = useOwnCore(givenCore)
  const reduced = useReducedMotion()
  const now = useNow(clock)
  // With no shell, the page's own open state, and how many times it changed (its moves' seq).
  const [local, setLocal] = useState({ open: false, seq: 0 })
  const c = rects.console ?? consoleRects(innerWidth, innerHeight, data.slots.count, local.open)
  const open = c.open
  const setOpen = async (to: boolean) => {
    if (rects.console === null) setLocal((l) => ({ open: to, seq: l.seq + 1 }))
    else await shell.console?.(to)
  }
  // How this change moves (ADR-0069 decision 5): the shell's, or with no shell the page's own
  // once the owner opens or closes it; none (a jump) under reduced motion and for a first layout.
  const motion: Motion | null = reduced
    ? null
    : rects.console === null
      ? local.seq === 0
        ? null
        : { ...MOTION, seq: local.seq }
      : (rects.motion ?? null)
  const surface = motion === null || motion.ms <= 0 ? null : { ms: motion.ms }
  // The console moves as one surface, at once: the panel, and inside it the strip at its top
  // and the rail and the pane under it, which are hidden while it is closed, once it has closed.
  const panel = useBlock<HTMLDivElement>(c.panel, surface)
  const strip = useBlock<HTMLElement>(inPanel(c.strip, c), surface)
  const railAt = useBlock<HTMLElement>(inPanel(c.rail, c), surface, { shut: !open })
  const paneAt = useBlock<HTMLElement>(inPanel(c.pane, c), surface, { shut: !open })
  const painted = useBodyPainted(rects.focusOpen)
  // The rail: every portal that is on, the belt's saved order first, then the rest by name. The
  // scene token cannot read the clusters (GET /v1/layout is the admin's), so it is one list. A
  // portal under another as a tab shares that portal's row (ADR-0068 decision 7, tabs.ts).
  const belt = new Set(data.belt.map((p) => p.id))
  const rest = data.portals.filter((p) => !p.state.off && !belt.has(p.id))
  const on = [...data.belt, ...rest.sort((a, b) => a.name.localeCompare(b.name))]
  const rail = railRows(on)
  const dueViews = on.flatMap((p) => {
    const v = p.views.find((x) => x.shape === 'due')
    return v === undefined ? [] : [{ portal: p.id, view: v.id }]
  })
  const dueRead = useSlotViews(core, dueViews)
  // Each due item counted under its row: a tab's (a red light's time) under its main portal's.
  const dues = dueViews.flatMap((v, i) => {
    const d = dueOf(dueRead[i] ?? null)
    return d === null ? [] : [{ ...d, portal: rowOf(rail, v.portal)?.id ?? v.portal }]
  })
  const status = consoleStatus(rail, dues, data.online, now, data.brief === true)
  // The Overview's Today: a line with no time and no state word ("Nothing left today") is a
  // portal's nothing, not an item, so it is left out as the ticker leaves it out (#1433).
  const today = dues.filter((d) => d.at !== null || d.state !== '')
  const chipRef = useRef<HTMLButtonElement>(null)
  const chipListRef = useRef<HTMLDivElement>(null)
  const chipList = useChipList(status.counted.length, open, chipRef, chipListRef)
  const focus = useFocusView(rects.focusOpen, shell)
  const {
    controlRef,
    onClick: onHub,
    onKeyDown: onHubKey,
  } = useEntry(rects.hubOpen, HUB_PAGE, (p, k) => shell.enter(p, k))
  // A row opens the console when it is closed, then asks for its portal's body in the pane.
  const openRow = async (id: string) => {
    if (!open) await setOpen(true)
    if (rects.focusOpen !== id) focus(id)
  }
  // A row with tabs opens its red tab or the one opened last (tabs.ts); the row of the body
  // already open opens nothing more. Any other id (a tile's, a tab's) opens that portal.
  const shownRow = rowOf(rail, rects.focusOpen)
  const openAt = (id: string) => {
    const row = rail.find((r) => r.id === id)
    if (row === undefined) return openRow(id)
    return openRow(
      shownRow?.id === row.id && rects.focusOpen !== null ? rects.focusOpen : opensTo(row),
    )
  }
  // The open body's tabs, and what a body asks to open: a portal that is on and not kept.
  useBodyTabs(rects.focusOpen, rail, (id) => {
    if (on.some((p) => p.id === id) && !data.kept.includes(id)) void openRow(id)
  })
  // Escape closes the chip's list, back on the chip; else the body, then the console, then the hub.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (chipList.shown) {
        chipList.close()
        chipRef.current?.focus()
      } else if (rects.focusOpen !== null) shell.focus(null)
      else if (open) void setOpen(false)
      else if (rects.hubOpen) void shell.enter(null)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })
  const onRailKey = (e: KeyboardEvent<HTMLElement>) => {
    // Up and Down move a row; Home and End jump to the rail's first and last row (#835).
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-row]')]
    const at = rows.findIndex((r) => r === document.activeElement)
    const last = rows.length - 1
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? last
          : Math.max(0, Math.min(last, at + (e.key === 'ArrowDown' ? 1 : -1)))
    e.preventDefault()
    rows[to]?.focus()
  }
  const { count } = status
  // "Next: " goes before the next due item while all is clear; never before the weekly report.
  const lead = status.level === 'clear' && status.brief !== true ? 'Next: ' : ''
  /** "T+ 00:01:30" since an overdue time, "T− 01:30:00" to the next; '' with nothing to count. */
  const counted =
    count === null
      ? ''
      : `T${count.sign} ${count.sign === '+' ? span(count.at, now) : span(now, count.at)}`
  const ticker = status.name !== '' && (
    <>
      {lead}
      <b>{status.name}</b>
      {status.words !== '' && ` · ${status.words}`}
      {status.time !== null && (
        <>
          {' by '}
          <span className={styles.num}>{clockTime(status.time)}</span>
        </>
      )}
      {counted !== '' && (
        <>
          {' · '}
          <span className={styles.num}>{counted}</span>
        </>
      )}
    </>
  )
  // The ticker's words as one line (#878), the count at its end included: its tooltip, for a
  // strip too narrow to show them all. A ticker that draws nothing has none.
  const tickerTitle =
    status.level === 'offline'
      ? OFFLINE_LINE
      : status.name === ''
        ? undefined
        : `${lead}${status.name}` +
          (status.words === '' ? '' : ` · ${status.words}`) +
          (status.time === null ? '' : ` by ${clockTime(status.time)}`) +
          (counted === '' ? '' : ` · ${counted}`)
  // The chip's dot and words, the same whether it is a button or not.
  const chipFace = (
    <>
      <i className={styles.dot} data-pulse={status.level === 'red' && !reduced} />
      {/* One flex item, so the chip's gap stays between the dot and the words. */}
      <span>
        <LineText text={status.chip} />
      </span>
    </>
  )
  const { parts } = beltSummary(rail)
  // The states line shows only when a portal fails or needs setup (#1433): all ready says nothing.
  const trouble = rail.some((p) => p.state.tone === 'bad' || p.state.setup === true)
  // While core is away every tone is neutral, so nothing is listed as wanting the owner.
  const wants = wanting(rail)
  // "Next" says what the ticker would: a timed item still to come, else the first open one; only
  // when it isn't already one of Today's lines, so no due line shows twice (#1496).
  const next = nextItem(dues, now)
  const nextShown =
    next !== undefined &&
    !today.some(
      (d) =>
        d.portal === next.portal &&
        d.title === next.title &&
        d.state === next.state &&
        d.at?.getTime() === next.at?.getTime(),
    )
  // A body in the console (the pane, or the console grown round it): its window is clear over the
  // pane, so until it has painted the pane says it is on its way, never blank (ADR-0069).
  const inConsole = rects.focusPlace === 'pane' || rects.focusPlace === 'grown'
  const opening =
    rects.focusOpen !== null && inConsole && !painted
      ? (data.portals.find((p) => p.id === rects.focusOpen)?.name ?? '')
      : null
  return (
    <div className={styles.console} data-wb-family="console">
      {/* The panel, never shorter than the strip though the spring takes it past its place; the
          prompt's outline is fixed to the window, outside its clip. */}
      <div
        ref={panel}
        className={styles.root}
        style={{ minHeight: c.strip.height }}
        data-motion={reduced ? 'off' : 'on'}
        data-open={open}
        data-grown={c.grown || undefined}
      >
        {/* With no shell (a browser, the e2e) the prompt's window is not there: its place is drawn. */}
        {rects.console === null && c.prompt !== undefined && (
          <div className={styles.promptPlace} style={place(c.prompt)} aria-hidden="true" />
        )}
        <section ref={strip} className={styles.strip} aria-label="The console">
          <span className={styles.mark}>
            <i className={styles.gem} />
            SILAS
          </span>
          <i className={styles.sep} />
          {/* The status, said again when it changes; while it counts portals the chip is a button
              whose press shows them under it, in the rail's column (chip.tsx). */}
          <span className={styles.status} role="status">
            {status.counted.length === 0 ? (
              <span className={styles.chip} data-level={status.level}>
                {chipFace}
              </span>
            ) : (
              <button
                ref={chipRef}
                type="button"
                className={styles.chip}
                data-level={status.level}
                aria-label={chipLabel(status)}
                title={chipListTitle(status.level)}
                aria-expanded={chipList.shown}
                aria-controls={chipList.shown ? chipList.id : undefined}
                onClick={() => {
                  // Closed, the console opens first: the list sits over the rail's rows.
                  if (!chipList.shown && !open) void setOpen(true)
                  chipList.toggle()
                }}
              >
                {chipFace}
              </button>
            )}
          </span>
          {chipList.shown && (
            <ChipListPanel
              status={status}
              list={chipList}
              listRef={chipListRef}
              kept={data.kept}
              style={{
                top: c.rail.y - c.strip.y + CHIP_LIST_INSET,
                left: c.rail.x - c.strip.x + CHIP_LIST_INSET,
                width: Math.max(0, c.rail.width - 2 * CHIP_LIST_INSET),
                maxHeight: Math.max(0, c.rail.height - 2 * CHIP_LIST_INSET),
              }}
              onOpen={(id) => void openAt(id)}
            />
          )}
          {status.brief === true ? (
            // The weekly report (#147): its press gives the prompt the keyboard, which opens the
            // chat with the brief in it. The brief's coming alone never opens it.
            <button
              type="button"
              className={styles.ticker}
              title={tickerTitle}
              onClick={() => void shell.bar?.()}
            >
              {ticker}
            </button>
          ) : status.portal === null ? (
            <span className={styles.ticker} title={tickerTitle}>
              {status.level === 'offline' ? OFFLINE_LINE : ticker}
            </span>
          ) : (
            <button
              type="button"
              className={styles.ticker}
              title={tickerTitle}
              onClick={() => {
                if (status.portal !== null) void openAt(status.portal.id)
              }}
            >
              {ticker}
            </button>
          )}
          <span className={styles.clock}>
            <span className={styles.date}>{`${dateText(now)} `}</span>
            {timeText(now)}
          </span>
          <button
            type="button"
            className={styles.kbd}
            aria-label="Type in the prompt"
            title={barHint(data.bar)}
            onClick={() => void shell.bar?.()}
          >
            &gt;_
          </button>
          <button
            ref={controlRef}
            type="button"
            className={styles.btn}
            onClick={onHub}
            onKeyDown={onHubKey}
          >
            Open the hub
          </button>
          <button
            type="button"
            className={styles.icon}
            aria-label={open ? 'Close the console' : 'Open the console'}
            title={open ? 'Close the console' : 'Open the console'}
            aria-expanded={open}
            onClick={() => void setOpen(!open)}
          >
            <Chevron up={!open} />
          </button>
        </section>
        {c.rail.height > 0 && (
          <nav
            ref={railAt}
            className={styles.rail}
            aria-label="Portals"
            aria-hidden={!open || undefined}
            inert={!open}
            onKeyDown={onRailKey}
          >
            {/* The rows scroll above the foot, which stays inside the panel at the rail's inset. */}
            <div className={styles.rows} data-rows="">
              {rail.length === 0 && (
                <p className={styles.empty}>No portals yet. Switch one on in the hub.</p>
              )}
              {rail.map((p) => {
                // Kept open beside the console (#700): marked, and its click asks for nothing.
                const kept = data.kept.includes(p.id)
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={styles.row}
                    data-row={p.id}
                    data-kept={kept || undefined}
                    // A tab's red state names the row in red (ADR-0068 decision 7).
                    data-red={(p.from !== undefined && p.state.tone === 'bad') || undefined}
                    aria-disabled={kept || undefined}
                    aria-current={shownRow?.id === p.id || undefined}
                    title={rowValue(p) || undefined}
                    onClick={() => {
                      if (!kept) void openAt(p.id)
                    }}
                  >
                    <GlyphIcon name={p.glyph} size={16} />
                    <span className={styles.name}>{p.name}</span>
                    {kept && (
                      <span
                        className={styles.kept}
                        role="img"
                        aria-label="Kept open"
                        title="Kept open"
                      >
                        <KeepGlyph size={11} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <i className={styles.rule} aria-hidden="true" />
            <button
              type="button"
              className={styles.row}
              data-row=""
              aria-current={rects.focusOpen === null || undefined}
              onClick={() => {
                shell.focus(null)
              }}
            >
              <OverviewGlyph />
              <span className={styles.name}>Overview</span>
            </button>
          </nav>
        )}
        {/* The pane: the Overview, or under a body's window its loading line until it paints. */}
        <section
          ref={paneAt}
          className={styles.pane}
          aria-label={
            rects.focusOpen === null
              ? 'Overview'
              : opening === null
                ? undefined
                : `Opening ${opening}`
          }
          aria-hidden={!open || undefined}
          inert={!open}
        >
          {rects.focusOpen === null && (
            <>
              <header className={styles.paneHead}>
                <h2>Overview</h2>
                <p className={styles.num}>
                  {rail.length} {rail.length === 1 ? 'portal' : 'portals'}
                </p>
              </header>
              {/* Today first (#1433): one line per portal's due view, in rail order, a tick once
                  it is done. Its counts in the number face, as every number (section 3). */}
              <div className={styles.hero} data-level={status.level}>
                <span className={styles.cap}>Today</span>
                {today.length === 0 ? (
                  <h3>Nothing due today</h3>
                ) : (
                  <ul className={styles.today}>
                    {today.map((d, i) => (
                      <li key={`${d.portal}-${String(i)}`} className={styles.line}>
                        <b>
                          <LineText text={d.title} />
                        </b>
                        {d.at !== null && <span className={styles.num}>{clockTime(d.at)}</span>}
                        {d.state !== '' && (
                          <span>
                            <LineText text={d.state} />
                          </span>
                        )}
                        {isDone(d) && (
                          <span data-tone="good" aria-label="done">
                            ✓
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {trouble && parts.length > 0 && (
                <p className={styles.quiet} data-states>
                  <LineText text={parts.join(' · ')} />
                </p>
              )}
              {/* Only while something wants something: a quiet day draws no empty heading. */}
              {wants.length > 0 && <h4 className={styles.cap}>Wants something</h4>}
              {wants.slice(0, WANTS_SHOWN).map((p) => (
                <p key={p.id} className={styles.line}>
                  <b>{p.name}</b>
                  <span data-tone={p.state.tone}>
                    <LineText text={reasonOf(p)} />
                  </span>
                </p>
              ))}
              {wants.length > WANTS_SHOWN && (
                <p className={styles.quiet}>
                  and <Num>{String(wants.length - WANTS_SHOWN)}</Num> more
                </p>
              )}
              {nextShown && (
                <>
                  <h4 className={styles.cap}>Next</h4>
                  <p className={styles.line}>
                    <b>{next.title}</b>
                    {next.at !== null && <span className={styles.num}>{clockTime(next.at)}</span>}
                    {next.state !== '' && <span>{next.state}</span>}
                  </p>
                </>
              )}
            </>
          )}
          {opening !== null && (
            <header className={styles.paneHead}>
              <p className={styles.opening} role="status">
                {opening === '' ? 'Opening…' : `Opening ${opening}…`}
              </p>
            </header>
          )}
        </section>
      </div>
      {/* The tiles, outside the panel and under it in the stack (ADR-0070): while the console
          moves, a tile on its way passes behind it, never over its rows. A tile opens its portal
          in the console as its row does (#1072); a kept one has none. */}
      <SlotRail
        core={core}
        rects={c.tiles}
        slots={data.slots}
        open={{ portal: rects.focusOpen, slot: null }}
        variant="console"
        motion={motion}
        onOpen={(id) => void openRow(id)}
        kept={data.kept}
        reduced={reduced}
      />
    </div>
  )
}
