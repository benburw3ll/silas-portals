// A body's portal tabs (ADR-0068 decision 7, #1258; docs/design/desktop-console.md section 8): a
// portal whose manifest says `tabOf` sits under another in the console, one rail row for the two
// and, over the body in the pane, a strip with a tab per portal, the main one first. Each tab is
// that portal's own body in its own window with its own token: the tab chosen is always this
// body's portal, and a press on another asks the scene to open that portal's body in its place
// (focus.ts, openPortal). The strip is the shared `Tabs` on the console's surface.
import { Tabs } from '@silas/ui'
import styles from './focus.module.css'

/** A tab over a body: a portal of the rail row, by its id and its name. */
export interface BodyTab {
  id: string
  name: string
}

export function BodyTabStrip({
  tabs,
  plugin,
  ids,
  onTab,
}: {
  /** The row's portals, the main one first; its name names the list. */
  tabs: readonly BodyTab[]
  /** This body's portal: the tab chosen. */
  plugin: string
  /** The prefix of the tabs' and the panel's element ids (`useId()`). */
  ids: string
  onTab: (plugin: string) => void
}) {
  return (
    <div className={styles.tabs} data-body-tabs="">
      {/* Its own family's colours: the strip sits outside the body's frame. */}
      <div data-wb-family="console">
        <Tabs
          items={tabs.map((t) => ({ id: t.id, parts: [{ word: t.name }], label: t.name }))}
          tab={plugin}
          onTab={onTab}
          label={tabs[0]?.name ?? ''}
          ids={ids}
        />
      </div>
    </div>
  )
}
