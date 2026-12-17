// The four glance renderers (#391, docs/design/desktop-scene.md section 5): one per shape, each
// filling its slot's rect exactly in every state. They draw what they are given and fetch nothing,
// so the scene page and the hub's preview draw a view the same way. The one control a slot may
// carry is the urgent event's link, which calls back to whoever drew it (the scene page asks the
// shell for the portal's focus view); nothing in a slot calls a portal.
// A fifth shape, `card` (ADR-0032), is drawn by the portal's own page in a slot window under its
// own token; SlotCardFrame is that page's frame, and GlanceCard the stand-in where it isn't.
// A sixth, `rings` (ADR-0048), is up to three ring gauges side by side, drawn here like the rest.
import type {
  DueGlance,
  GlanceShape,
  GraphGlance,
  LineGlance,
  RingsGlance,
  StillGlance,
} from '@silas/sdk'
import { useState, type ReactNode } from 'react'
import { cx } from '../../cx.ts'
import { Chip } from '../Chip.tsx'
import { Sparkline } from '../Sparkline.tsx'
import { StaleBadge } from '../StaleBadge.tsx'
import styles from './Glance.module.css'
import {
  GLANCE_STATE_TONE,
  GLANCE_STATE_WORD,
  stateWords,
  URGENT_HEADLINE,
  URGENT_LINK,
  type GlanceState,
} from './state.ts'
import { isFigure, LineText } from './text.tsx'

/** A slot's size in logical pixels; the renderer fills it exactly. */
export interface GlanceRect {
  width: number
  height: number
}

type Live = (() => void) | undefined

interface GlanceBase {
  /** Never `offline` from core's answer: the caller knows core can't be reached. */
  state: GlanceState
  /** The portal's name, as the hub shows it. */
  portalName: string
  rect: GlanceRect
  /** When the view's data was built; the age an offline slot shows. Null when never loaded. */
  updatedAt: Date | null
  /** For tests; the current time otherwise. */
  now?: Date | undefined
  className?: string | undefined
  /**
   * The view's own line under an empty headline (its declared `empty`, #838); without one the
   * empty slot says only its headline.
   */
  emptyLine?: string | null | undefined
}

export interface GlanceLineProps extends GlanceBase {
  payload: LineGlance | null
}
export interface GlanceStillProps extends GlanceBase {
  payload: StillGlance | null
  /** The still's image as a URL the page made (an object URL); null while there is none. */
  src: string | null
  /** The urgent event's "Open live view"; left out where the link can't open anything. */
  onOpenLive?: Live
}
export interface GlanceGraphProps extends GlanceBase {
  payload: GraphGlance | null
}
export interface GlanceDueProps extends GlanceBase {
  payload: DueGlance | null
  onOpenLive?: Live
}
export interface GlanceRingsProps extends GlanceBase {
  payload: RingsGlance | null
}

/** "3:05 PM" today, "Nov 4, 3:05 PM" another day, in this machine's zone. */
export function glanceTime(at: Date, now: Date = new Date()): string {
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (at.toDateString() === now.toDateString()) return time
  return `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

/** The slot: the portal's name and the state chip on top, the shape's content under it. */
function Frame({
  shape,
  base,
  note = null,
  children,
}: {
  shape: GlanceShape
  /** A short fact beside the name (a `rings` view's note); cut, never wrapped, whole on hover. */
  note?: string | null
  /** A null rect fills its parent: a card slot's own window (SlotCardFrame). */
  base: Omit<GlanceBase, 'rect'> & { rect: GlanceRect | null }
  children: ReactNode
}) {
  const { state, portalName, rect, updatedAt, now, className } = base
  const word = GLANCE_STATE_WORD[state]
  return (
    <section
      className={cx(
        styles.slot,
        state === 'urgent' && styles.urgent,
        rect === null && styles.fill,
        className,
      )}
      style={rect === null ? undefined : { width: rect.width, height: rect.height }}
      aria-label={`${portalName}: ${word}`}
      data-glance-shape={shape}
      data-glance-state={state}
    >
      <header className={styles.top}>
        <span className={styles.name}>{portalName}</span>
        {note !== null && (
          <span className={styles.note} title={note}>
            {note}
          </span>
        )}
        {state === 'offline' ? (
          // The shared word with the age of the last data: never shown as current.
          <StaleBadge
            updatedAt={updatedAt}
            staleAfterMs={0}
            offline
            {...(now === undefined ? {} : { now })}
          />
        ) : (
          <Chip tone={GLANCE_STATE_TONE[state]} className={cx(styles.chip)}>
            {word}
          </Chip>
        )}
      </header>
      <div className={styles.body}>{children}</div>
    </section>
  )
}

/**
 * A state that isn't the view: the shape's headline and detail line in plain words, or the
 * urgent event's plain headline, its time and the one link.
 */
function StateCard({
  shape,
  base,
  at = null,
  onOpenLive,
}: {
  shape: GlanceShape
  base: Pick<GlanceBase, 'state' | 'portalName' | 'now' | 'emptyLine'>
  at?: Date | null
  onOpenLive?: Live
}) {
  if (base.state === 'ready') return null
  const { headline, detail } =
    base.state === 'urgent'
      ? { headline: URGENT_HEADLINE, detail: null }
      : stateWords(base.state, shape, base.portalName, base.emptyLine ?? null)
  return (
    <>
      <p className={styles.headline}>{headline}</p>
      <p className={styles.detail}>
        {detail}
        {detail === null && at !== null && (
          <time dateTime={at.toISOString()}>{glanceTime(at, base.now)}</time>
        )}
        {detail === null && onOpenLive !== undefined && (
          <button type="button" className={styles.link} onClick={onOpenLive}>
            {URGENT_LINK}
          </button>
        )}
      </p>
    </>
  )
}

/**
 * `line`: the compact line's anatomy, a tone dot, one value and a short state text. A figure
 * ("182.4 lb") sits in the number face with its state beside it; a sentence (a portal's daily
 * line, #749) sits in the UI face on up to two lines, cut between words, the whole on hover.
 */
export function GlanceLine({ payload, ...base }: GlanceLineProps) {
  const figure = payload !== null && isFigure(payload.value)
  return (
    <Frame shape="line" base={base}>
      {base.state === 'ready' && payload !== null ? (
        <p className={styles.line} data-text={figure ? 'figure' : 'sentence'}>
          <span
            className={styles.dot}
            style={{ background: `var(--wb-tone-${payload.tone})` }}
            aria-hidden
          />
          {figure ? (
            <>
              <span className={styles.value}>{payload.value}</span>
              <span className={styles.lineState}>{payload.state}</span>
            </>
          ) : (
            <span
              className={styles.sentence}
              title={payload.state === '' ? payload.value : `${payload.value} · ${payload.state}`}
            >
              <LineText text={payload.value} />
              {payload.state !== '' && <span className={styles.tail}> {payload.state}</span>}
            </span>
          )}
        </p>
      ) : (
        <StateCard shape="line" base={base} />
      )}
    </Frame>
  )
}

/**
 * `still`: the image, its caption and its state word; a still that isn't current isn't drawn.
 * An image that can't be drawn (refused, broken) leaves the empty thumbnail, never its alt text.
 * The picture sits in its own box under the title, as tall as what the tile has left, and its two
 * lines beside it are each cut with an ellipsis, whole on hover: nothing covers the title or runs
 * past the tile's edge (#1280).
 */
export function GlanceStill({ payload, src, onOpenLive, ...base }: GlanceStillProps) {
  // The URL that failed, so a new still tries again.
  const [failed, setFailed] = useState<string | null>(null)
  const empty = src === null || src === failed
  return (
    <Frame shape="still" base={base}>
      {base.state === 'ready' && payload !== null ? (
        <div className={styles.stillRow}>
          <span className={styles.picture} data-still="picture" aria-hidden={empty || undefined}>
            {!empty && (
              <img
                src={src}
                alt={payload.caption}
                onError={() => {
                  setFailed(src)
                }}
              />
            )}
          </span>
          <div
            className={styles.stillText}
            data-still="text"
            title={payload.state === '' ? payload.caption : `${payload.caption} · ${payload.state}`}
          >
            <p className={styles.stillCaption}>{payload.caption}</p>
            <p className={styles.stillState}>{payload.state}</p>
          </div>
        </div>
      ) : (
        <StateCard shape="still" base={base} at={base.updatedAt} onOpenLive={onOpenLive} />
      )}
    </Frame>
  )
}

/** `graph`: a sparkline, one value and one change. */
export function GlanceGraph({ payload, ...base }: GlanceGraphProps) {
  return (
    <Frame shape="graph" base={base}>
      {base.state === 'ready' && payload !== null ? (
        <div className={styles.row}>
          <div className={styles.text}>
            <p className={styles.value}>{payload.value}</p>
            <p className={styles.detail}>{payload.change}</p>
          </div>
          <Sparkline
            values={Array.isArray(payload.points) ? payload.points.map((p) => p.value) : []}
            label={`${base.portalName}: ${payload.value}, ${payload.change}`}
            width={Math.max(40, Math.round(base.rect.width * 0.45))}
            height={40}
          />
        </div>
      ) : (
        <StateCard shape="graph" base={base} />
      )}
    </Frame>
  )
}

/** `due`: what is due next, when, and its state word. */
export function GlanceDue({ payload, onOpenLive, ...base }: GlanceDueProps) {
  const at = payload?.at == null ? null : new Date(payload.at)
  return (
    <Frame shape="due" base={base}>
      {base.state === 'ready' && payload !== null ? (
        <>
          <p className={styles.headline}>{payload.title}</p>
          <p className={styles.detail}>
            {at !== null && <time dateTime={at.toISOString()}>{glanceTime(at, base.now)}</time>}
            {payload.state}
          </p>
        </>
      ) : (
        <StateCard shape="due" base={base} at={at ?? base.updatedAt} onOpenLive={onOpenLive} />
      )}
    </Frame>
  )
}

/** A ring's size in the tile: it fits the 80 px console tile's body beside its value. */
const RING_SIZE = 30
const RING_STROKE = 4
const RING_R = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_R

/**
 * `rings` (ADR-0048): up to three ring gauges side by side, each filled by its fraction in its
 * tone, with its value and label beside it, as a fitness band's app shows its scores. The view's
 * note, when it has one, sits beside the portal's name, so the rings keep their whole row.
 */
export function GlanceRings({ payload, ...base }: GlanceRingsProps) {
  const rings = Array.isArray(payload?.rings) ? payload.rings : []
  const ready = base.state === 'ready' && rings.length > 0
  return (
    <Frame shape="rings" base={base} note={ready ? (payload?.note ?? null) : null}>
      {ready ? (
        <div className={styles.rings}>
          {rings.map((r, i) => {
            const f = r.fraction === null ? 0 : Math.min(1, Math.max(0, r.fraction))
            return (
              <div
                key={i}
                className={styles.ring}
                role="meter"
                aria-label={`${r.label}: ${r.value}`}
                aria-valuemin={0}
                aria-valuemax={100}
                {...(r.fraction === null ? {} : { 'aria-valuenow': Math.round(f * 100) })}
                data-ring-tone={r.tone}
              >
                <svg
                  width={RING_SIZE}
                  height={RING_SIZE}
                  viewBox={`0 0 ${String(RING_SIZE)} ${String(RING_SIZE)}`}
                  aria-hidden
                >
                  <circle
                    className={styles.ringTrack}
                    cx={RING_SIZE / 2}
                    cy={RING_SIZE / 2}
                    r={RING_R}
                    strokeWidth={RING_STROKE}
                  />
                  {f > 0 && (
                    <circle
                      className={styles.ringArc}
                      cx={RING_SIZE / 2}
                      cy={RING_SIZE / 2}
                      r={RING_R}
                      strokeWidth={RING_STROKE}
                      style={{
                        stroke: `var(--wb-tone-${r.tone}-to)`,
                        strokeDasharray: `${String(f * RING_CIRCUMFERENCE)} ${String(RING_CIRCUMFERENCE)}`,
                      }}
                    />
                  )}
                </svg>
                <span className={styles.ringText}>
                  <span className={styles.ringValue}>{r.value}</span>
                  <span className={styles.ringLabel}>{r.label}</span>
                </span>
              </div>
            )
          })}
        </div>
      ) : (
        <StateCard
          shape="rings"
          base={base.state === 'ready' ? { ...base, state: 'empty' } : base}
        />
      )}
    </Frame>
  )
}

/** What a card slot says where the portal's own card isn't running (ADR-0032). */
export const CARD_NOTE = 'Opens in the app'

export interface GlanceCardProps extends GlanceBase {
  /** The line under the name: where the card runs, or why it can't. */
  note?: string | undefined
}

/**
 * `card` (ADR-0032) where its window isn't: the name, the state and one plain line. In the app the
 * portal's own page draws the card in a slot window of its own; this is the browser's and the
 * hub preview's stand-in, and it carries no control.
 */
export function GlanceCard({ note = CARD_NOTE, ...base }: GlanceCardProps) {
  return (
    <Frame shape="card" base={base}>
      {base.state === 'ready' ? (
        <p className={styles.detail}>{note}</p>
      ) : (
        <StateCard shape="card" base={base} />
      )}
    </Frame>
  )
}

export interface SlotCardFrameProps {
  /** The portal's name, as the hub shows it. */
  portalName: string
  state: GlanceState
  /** When the card's data was built; the age an offline card shows. */
  updatedAt?: Date | null | undefined
  /** The card's body; left out, the state's plain words show (a portal that isn't ready). */
  children?: ReactNode
  className?: string | undefined
}

/**
 * A card slot's frame (ADR-0032): the glance slot's name, state chip and body, filling the slot
 * window the shell opened at the slot's rect, so a card slot looks like its neighbours. The body
 * is the portal's own; a state that isn't ready says its words instead.
 */
export function SlotCardFrame({
  portalName,
  state,
  updatedAt = null,
  children,
  className,
}: SlotCardFrameProps) {
  const base = { state, portalName, rect: null, updatedAt, className }
  return (
    <Frame shape="card" base={base}>
      {state === 'ready' && children !== undefined ? (
        children
      ) : (
        <StateCard shape="card" base={base} />
      )}
    </Frame>
  )
}

export interface GlanceProps extends GlanceBase {
  /** The view's own shape: the slot keeps it whatever core's answer is. */
  shape: GlanceShape
  /** The answer's payload, in the view's shape when `state` is ready or urgent. */
  payload: unknown
  src?: string | null | undefined
  onOpenLive?: (() => void) | undefined
  /** A card's line (GlanceCard); the other shapes ignore it. */
  note?: string | undefined
}

/** The renderer for a view's shape, for the scene page and the hub's preview alike. */
export function Glance({ shape, payload, src = null, onOpenLive, note, ...base }: GlanceProps) {
  // Only a ready or urgent state reads the payload, and then core sent it in the view's shape.
  const p = base.state === 'ready' || base.state === 'urgent' ? payload : null
  switch (shape) {
    case 'line':
      return <GlanceLine {...base} payload={p as LineGlance | null} />
    case 'still':
      return (
        <GlanceStill
          {...base}
          payload={p as StillGlance | null}
          src={src}
          onOpenLive={onOpenLive}
        />
      )
    case 'graph':
      return <GlanceGraph {...base} payload={p as GraphGlance | null} />
    case 'due':
      return <GlanceDue {...base} payload={p as DueGlance | null} onOpenLive={onOpenLive} />
    case 'card':
      return <GlanceCard {...base} note={note} />
    case 'rings':
      return <GlanceRings {...base} payload={p as RingsGlance | null} />
  }
}
