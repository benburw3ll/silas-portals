import { WidgetChromeContext, WidgetCompactContext, type WidgetCompact } from '@silas/ui'
import { useCore } from '@silas/sdk/react'
import { useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { z } from 'zod'

/** The mouse rests this long on the window before the body shows, and away before it folds. */
export const EXPAND_DELAY_MS = 150
export const FOLD_DELAY_MS = 600

const OnOff = z.enum(['on', 'off'])
/** Only the part of GET /v1/layout this page reads; core adds `compact` with #295's core part. */
const LayoutCompact = z.object({
  compact: z.object({ default: OnOff, widgets: z.record(z.string(), OnOff) }).optional(),
})

const REDUCED = '(prefers-reduced-motion: reduce)'

/** Whether the mouse is over `root`, after the enter and leave delays; timers die with the page. */
export function useHover(root: HTMLElement): boolean {
  const [hover, setHover] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const after = (ms: number, value: boolean) => () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        setHover(value)
      }, ms)
    }
    const enter = after(EXPAND_DELAY_MS, true)
    const leave = after(FOLD_DELAY_MS, false)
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
 * Gives the widget's WidgetFrame its compact state (#295): the owner's setting and the default
 * from core's layout, and whether the mouse is over the window. While the widgets are being
 * arranged, every widget shows its body, so the owner sees what they drag.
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
  // Core's layout routes are the shell's and the hub's; a widget whose token can't read them
  // gets the defaults (no saved choice, compact on), as it does before the answer comes.
  const layout = useQuery({
    queryKey: ['wb-core', '/v1/layout', 'compact'],
    queryFn: ({ signal }) => client.request('GET', '/v1/layout', LayoutCompact, { signal }),
    retry: false,
  })
  const hover = useHover(root)
  const reducedMotion = useReducedMotion()
  const editing = useContext(WidgetChromeContext)?.editing === true
  const compact = layout.data?.compact
  const setting =
    compact !== undefined && Object.hasOwn(compact.widgets, plugin) ? compact.widgets[plugin] : null
  const value = useMemo<WidgetCompact>(
    () => ({
      setting: setting ?? null,
      defaultOn: (compact?.default ?? 'on') === 'on',
      expanded: hover || editing,
      reducedMotion,
    }),
    [setting, compact?.default, hover, editing, reducedMotion],
  )
  return <WidgetCompactContext.Provider value={value}>{children}</WidgetCompactContext.Provider>
}
