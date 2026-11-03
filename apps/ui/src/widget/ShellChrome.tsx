import { WidgetChromeContext, type WidgetChrome } from '@widgetbutler/ui'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { setLocked, startDrag, watchLayout, type WindowLayout } from '../shell.ts'

/**
 * Gives the widget's WidgetFrame its window's pin and dragging, from the shell. Outside the app
 * there's no shell, so the frame gets none.
 */
export function ShellChrome({ children }: { children: ReactNode }) {
  const [layout, setLayout] = useState<WindowLayout | null>(null)
  useEffect(() => watchLayout(setLayout), [])
  const chrome = useMemo<WidgetChrome | null>(
    () =>
      layout === null
        ? null
        : {
            ...layout,
            onToggleLock: () => {
              setLocked(!layout.locked)
            },
            onDragStart: startDrag,
          },
    [layout],
  )
  return <WidgetChromeContext.Provider value={chrome}>{children}</WidgetChromeContext.Provider>
}
