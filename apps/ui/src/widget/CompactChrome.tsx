import { WidgetChromeContext, WidgetCompactContext, type WidgetCompact } from '@silas/ui'
import { useCore } from '@silas/sdk/react'
import { useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'

/** The mouse rests this long on the window before the body shows, and away before it folds. */
export const EXPAND_DELAY_MS = 150
export const FOLD_DELAY_MS = 600

const OnOff = z.enum(['on', 'off'])
/**
 * GET /v1/layout/<widget>/compact: the widget's saved choice and the home's default. The widget's
 * own token may read it (all of /v1/layout is the shell's and the hub's). Both fields optional,
 * so an older core's answer reads as the defaults.
 */
const CompactRead = z.object({
  setting: OnOff.nullable().optional(),
  default: OnOff.optional(),
})

/** The route this widget reads its compact setting from. */
export const compactPath = (plugin: string) => `/v1/layout/${encodeURIComponent(plugin)}/compact`

const REDUCED = '(prefers-reduced-motion: reduce)'

/**
 * Whether the mouse is over `root`, after the enter and leave delays; timers die with the page.
 * `onEnter` runs as the mouse comes in, before the expand delay ends.
 */
export function useHover(root: HTMLElement, onEnter?: () => void): boolean {
  const [hover, setHover] = useState(false)
  const entered = useRef(onEnter)
  useEffect(() => {
    entered.current = onEnter
  }, [onEnter])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const after = (ms: number, value: boolean) => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        setHover(value)
      }, ms)
    }
    const enter = () => {
      entered.current?.()
      after(EXPAND_DELAY_MS, true)
    }
    const leave = () => {
      after(FOLD_DELAY_MS, false)
    }
    root.addEventListener('mouseenter', enter)
    root.addEventListener('mouseleave', leave)
    return () => {
      clearTimeout(timer)
      root.removeEventListener('mouseenter', enter)
      root.removeEventListener('mouseleave', leave)
    }
  }, [root])
  return hover
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia(REDUCED).matches)
  useEffect(() => {
    const query = matchMedia(REDUCED)
    const change = () => {
      setReduced(query.matches)
    }
    query.addEventListener('change', change)
    return () => {
      query.removeEventListener('change', change)
    }
  }, [])
  return reduced
}

/**
 * Gives the widget's WidgetFrame its compact state (#295): its saved choice and the home's
 * default from core, and whether the mouse is over the window. The setting is read on mount and
 * again each time the mouse comes in, so a change made in the hub applies on the next hover.
 * While the widgets are being arranged, every widget shows its body, so the owner sees what they
 * drag.
 */
export function CompactChrome({
  plugin,
  root,
  children,
}: {
  plugin: string
  root: HTMLElement
  children: ReactNode
}) {
  const client = useCore()
  const path = compactPath(plugin)
  // Before any answer: the defaults (no saved choice, compact on). A refused or failed read keeps
  // the last answer, since the query keeps its data through an error.
  const read = useQuery({
    queryKey: ['wb-core', path],
    queryFn: ({ signal }) => client.request('GET', path, CompactRead, { signal }),
    retry: false,
  })
  const { refetch } = read
  const hover = useHover(root, () => {
    void refetch()
  })
  const reducedMotion = useReducedMotion()
  const editing = useContext(WidgetChromeContext)?.editing === true
  const setting = read.data?.setting ?? null
  const defaultOn = (read.data?.default ?? 'on') === 'on'
  const value = useMemo<WidgetCompact>(
    () => ({ setting, defaultOn, expanded: hover || editing, reducedMotion }),
    [setting, defaultOn, hover, editing, reducedMotion],
  )
  return <WidgetCompactContext.Provider value={value}>{children}</WidgetCompactContext.Provider>
}
