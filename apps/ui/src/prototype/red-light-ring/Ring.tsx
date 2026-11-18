// The ring itself: an SVG of the wire, the rooms' names and the lamps' tags, and over it one real
// button per lamp. One tab stop for the whole ring; arrows walk round it, Home and End jump to
// its ends, Enter or Space picks. Under 32 px a slot (a small map with many bulbs) the lamps are
// marks only, and the list beside the map is the way in.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { isRuled, spoken, tagOf, type Room } from './data.ts'
import { arcPath, layout, MIN_HIT, namePath } from './geometry.ts'
import s from './ring.module.css'

export interface RingProps {
  /** The disc's diameter, px. */
  size: number
  rooms: readonly Room[]
  picked: string | null
  /** The bulb pointed at, here or in a list beside the ring. */
  hot: string | null
  onPick: (id: string | null) => void
  onHot: (id: string | null) => void
  /** The place's text size, px: 12 in the gate, 13 on the page. */
  fontSize?: number
}

export function Ring({ size, rooms, picked, hot, onPick, onHot, fontSize = 12 }: RingProps) {
  const uid = useId()
  const group = useRef<HTMLDivElement>(null)
  const views = useMemo(
    () => new Map(rooms.flatMap((r) => r.views.map((v) => [v.bulb.id, v]))),
    [rooms],
  )
  const ring = useMemo(
    () =>
      layout(
        size,
        rooms.map((r) => ({
          room: r.room,
          lamps: r.views.map((v) => ({ id: v.bulb.id, tag: tagOf(v), big: isRuled(v) })),
        })),
        fontSize,
      ),
    [size, rooms, fontSize],
  )
  const [cursor, setCursor] = useState<string | null>(null)
  const order = ring.lamps.map((l) => l.id)
  const tab = cursor !== null && views.has(cursor) ? cursor : (picked ?? order[0] ?? null)
  const buttons = ring.hit >= MIN_HIT

  const onKey = (e: KeyboardEvent) => {
    const at = order.indexOf(tab ?? '')
    const to =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? (at + 1) % order.length
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? (at - 1 + order.length) % order.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? order.length - 1
              : -1
    const id = order[to]
    if (id === undefined) return
    e.preventDefault()
    group.current?.querySelector<HTMLElement>(`[data-lamp="${id}"]`)?.focus()
  }

  return (
    <div className={s.ring} style={{ width: size, height: size }}>
      <svg
        viewBox={`0 0 ${String(size)} ${String(size)}`}
        width={size}
        height={size}
        aria-hidden="true"
      >
        {ring.arcs.map((a) => (
          <path key={a.room} className={s.wire} d={arcPath(ring.c, ring.radius, a.from, a.to)} />
        ))}
        {ring.arcs.map((a, i) =>
          a.name === null ? null : (
            <g key={a.room}>
              <path id={`${uid}n${String(i)}`} d={namePath(ring.c, a.name)} fill="none" />
              <text className={s.roomName}>
                <textPath href={`#${uid}n${String(i)}`} startOffset="50%" textAnchor="middle">
                  {a.room}
                </textPath>
              </text>
            </g>
          ),
        )}
        {ring.tags.map((t) => {
          const first = views.get(t.ids[0] ?? '')
          const lampR = first !== undefined && isRuled(first) ? ring.big : ring.small
          return (
            <g key={t.ids.join(' ')} className={s.tag} data-state={first?.state}>
              {t.ids.length > 1 && (
                <path
                  d={arcPath(ring.c, ring.radius - lampR - 4, t.from, t.to)}
                  className={s.bracket}
                />
              )}
              <rect x={t.x - t.w / 2} y={t.y - t.h / 2} width={t.w} height={t.h} rx={4} />
              <text x={t.x} y={t.y + 4} textAnchor="middle">
                {t.text}
              </text>
            </g>
          )
        })}
      </svg>
      <div
        ref={group}
        role="group"
        aria-label="Every bulb, by room. Arrow keys move round the ring."
        onKeyDown={buttons ? onKey : undefined}
      >
        {ring.lamps.map((l) => {
          const v = views.get(l.id)
          if (v === undefined) return null
          const d = 2 * (l.big ? ring.big : v.state === 'cant' ? ring.small / 2 : ring.small)
          const mark = <i style={{ width: d, height: d }} />
          const shared = {
            className: s.lamp,
            'data-lamp': l.id,
            'data-state': v.state,
            'data-picked': picked === l.id ? '' : undefined,
            'data-hot': hot === l.id ? '' : undefined,
            style: {
              left: l.x - ring.hit / 2,
              top: l.y - ring.hit / 2,
              width: ring.hit,
              height: ring.hit,
            },
          }
          return buttons ? (
            <button
              key={l.id}
              type="button"
              {...shared}
              tabIndex={l.id === tab ? 0 : -1}
              aria-label={spoken(v)}
              aria-pressed={picked === l.id}
              onClick={() => {
                onPick(picked === l.id ? null : l.id)
              }}
              onFocus={() => {
                setCursor(l.id)
                onHot(l.id)
              }}
              onBlur={() => {
                onHot(null)
              }}
              onMouseEnter={() => {
                onHot(l.id)
              }}
              onMouseLeave={() => {
                onHot(null)
              }}
            >
              {mark}
            </button>
          ) : (
            <span key={l.id} {...shared} aria-hidden="true">
              {mark}
            </span>
          )
        })}
      </div>
    </div>
  )
}
