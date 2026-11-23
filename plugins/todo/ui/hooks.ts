// The widget's hooks: the board (its main read), the shopping list, the actions that change them,
// the clock the timer runs on, the body's width and the chime.
import { useAction, useQuery } from '@silas/sdk/react'
import type { ActionContract } from '@silas/sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { board, days, shopping, shopPrices, updated, type Session } from '../contract.ts'
import { chime } from './chime.ts'

/** The board, read again on every todo.updated and every five minutes besides. */
export function useBoard() {
  return useQuery(board, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
}

/** One day of the plan other than today (`null` reads nothing: today comes from the board). */
export function useDay(day: string | null) {
  return useQuery(days, day === null ? { days: 1 } : { from: day, days: 1 }, {
    refreshOn: [updated],
    enabled: day !== null,
  })
}

/** An action that changes the list: the board and any day being shown are read again once it lands. */
export function useChange<C extends ActionContract>(action: C) {
  return useAction(action, { invalidates: [board, days] })
}

/** The shopping list, read again on every todo.updated. */
export function useShopping() {
  return useQuery(shopping, {}, { refreshOn: [updated], refetchIntervalMs: 5 * 60_000 })
}

/** The shopping list's prices, from Deals at the time; read again on every todo.updated. */
export function usePrices() {
  return useQuery(shopPrices, {}, { refreshOn: [updated], refetchIntervalMs: 15 * 60_000 })
}

/** An action that changes the shopping list: it and its prices are read again once it lands. */
export function useShopChange<C extends ActionContract>(action: C) {
  return useAction(action, { invalidates: [shopping, shopPrices] })
}

/**
 * The clock the countdown reads: every second, and at once when the window shows again. Unlike
 * Red Light's, it keeps running while the window is hidden, so the chime and the card are right
 * the moment it shows; the countdown is always worked out from endsAt, so a slow tick never drifts.
 */
export function useClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = () => {
      setNow(Date.now())
    }
    const timer = setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return now
}

/**
 * An element's own width (the body's, a row's moves'), from its box; 0 until measured (and where
 * there is no ResizeObserver).
 */
export function useWidth(): [number, (el: HTMLElement | null) => void] {
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the body's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(([entry]) => {
      setWidth(Math.round(entry?.contentRect.width ?? 0))
    })
    o.observe(el)
    observer.current = o
  }, [])
  return [width, watch]
}

/**
 * One soft chime when a running block's time runs out while the body is open: once per block,
 * and never for a block that was already over when the body opened.
 */
export function useChime(session: Session | null, now: number, on: boolean): void {
  const last = useRef<{ id: string; over: boolean } | null>(null)
  const chimed = useRef<string | null>(null)
  useEffect(() => {
    if (session === null) {
      last.current = null
      return
    }
    const over = now >= Date.parse(session.endsAt)
    const before = last.current
    last.current = { id: session.id, over }
    if (!on || !over || chimed.current === session.id) return
    if (before?.id !== session.id || before.over) return
    chimed.current = session.id
    chime()
  }, [session, now, on])
}
