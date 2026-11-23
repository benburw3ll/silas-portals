// The pieces Physique's body and its Progress section (#942) share: a photo loaded through
// physique.photo, one photo enlarged, a fold, and the small styles and words they use.
import { useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import { photo, type Photo as PhotoSchema } from '../contract.ts'

export type Photo = z.output<typeof PhotoSchema>

export const muted: CSSProperties = {
  fontSize: 11,
  color: 'var(--wb-text-muted)',
  margin: '4px 2px',
}
export const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }

/** Intl's options for the owner's time zone, or the screen's own until the profile is in. */
export const inZone = (timeZone: string | undefined) => (timeZone === undefined ? {} : { timeZone })

/** "1 photo", "3 photos": the word agrees with its number (#842). */
export const count = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? '' : 's'}`

/** A tall tile in the body's row of three: the column's third, at 4:5. */
export const TALL: CSSProperties = {
  width: '100%',
  aspectRatio: '4 / 5',
  objectFit: 'cover',
  borderRadius: 8,
  background: 'var(--wb-control-bg)',
}

/** One photo, loaded through physique.photo: the thumbnail if there is one, else the larger copy. */
export function Thumb(props: {
  photo: Photo
  size?: 'thumb' | 'tall' | 'view'
  title?: string
  onClick?: () => void
}) {
  const p = props.photo
  const id = props.size === 'view' ? (p.view ?? p.original) : (p.thumb ?? p.view ?? p.original)
  const img = useQuery(photo, { id })
  const style: CSSProperties =
    props.size === 'view'
      ? { maxWidth: '100%', maxHeight: 420, borderRadius: 8 }
      : props.size === 'tall'
        ? { ...TALL, display: 'block', cursor: 'pointer' }
        : { width: 56, height: 70, objectFit: 'cover', borderRadius: 8, cursor: 'pointer' }
  if (img.data === undefined)
    return <div style={{ ...style, background: 'var(--wb-control-bg)' }} />
  return (
    <img
      src={`data:${img.data.type};base64,${img.data.data}`}
      alt={props.title ?? p.name}
      title={props.title ?? p.name}
      style={style}
      onClick={props.onClick}
    />
  )
}

/** One photo enlarged in place, with a Close button. */
export function Enlarged(props: { photo: Photo; onClose: (p: null) => void }) {
  return (
    <div role="dialog" aria-label={props.photo.name} style={{ marginTop: 8 }}>
      <Thumb photo={props.photo} size="view" />
      <Button
        onClick={() => {
          props.onClose(null)
        }}
      >
        Close
      </Button>
    </div>
  )
}

export function Fold(props: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={props.open} style={{ marginTop: 8 }}>
      <summary
        style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, color: 'var(--wb-text-muted)' }}
      >
        {props.title}
      </summary>
      <div style={{ marginTop: 6 }}>{props.children}</div>
    </details>
  )
}

/**
 * The width of the box `watch` is given, from its own layout, and whether it is at least `from`
 * wide (#1075, as Hue's studio measures its body). Once wide it stays wide down to 24 px under
 * `from`, so a scroll bar coming and going can't flip the body back and forth. 0 and narrow until
 * measured: a test DOM without a ResizeObserver stays narrow.
 */
export function useBox(
  from: number,
): [{ width: number; wide: boolean }, (el: HTMLElement | null) => void] {
  const [box, setBox] = useState({ width: 0, wide: false })
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect()
      observer.current = null
      if (el === null || typeof ResizeObserver === 'undefined') return
      const fit = (w: number) => {
        if (w <= 0) return
        const width = Math.floor(w)
        setBox((b) => {
          const wide = width >= (b.wide ? from - 24 : from)
          return b.width === width && b.wide === wide ? b : { width, wide }
        })
      }
      // Measured once before the first paint, then on every change.
      fit(el.getBoundingClientRect().width)
      const o = new ResizeObserver(([entry]) => {
        fit(entry?.contentRect.width ?? 0)
      })
      o.observe(el)
      observer.current = o
    },
    [from],
  )
  return [box, watch]
}

/**
 * A box that tells its child how wide it is, from its own layout, so a chart fits the narrow pane
 * and the wide hub page alike. `fallback` until measured: a test DOM without a ResizeObserver
 * keeps it.
 */
export function ChartBox(props: { fallback: number; children: (width: number) => ReactNode }) {
  const [width, setWidth] = useState(props.fallback)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const fit = (w: number) => {
      if (w > 0) setWidth(Math.floor(w))
    }
    // Measured once before the first paint, then on every change.
    fit(el.getBoundingClientRect().width)
    const o = new ResizeObserver(([entry]) => {
      fit(entry?.contentRect.width ?? 0)
    })
    o.observe(el)
    observer.current = o
  }, [])
  return (
    <div ref={watch} style={{ minWidth: 0, contain: 'inline-size' }}>
      {props.children(width)}
    </div>
  )
}
