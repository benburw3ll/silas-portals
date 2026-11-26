import {
  browserActHostsProblems,
  browserDrawnHostsProblems,
  browserHostProblem,
} from './browser.ts'
import { isNamedEvent } from './event.ts'
import { GLANCE_VIEW_ID, sceneProblems, type SceneDeclaration } from './glance.ts'
import type { PortalMaster } from './master.ts'
import { MAX_NAME_LENGTH, ownerOf, PLUGIN_ID, QUALIFIED_NAME } from './names.ts'

/** The plugin API this SDK implements. Core refuses plugins built for another one. */
export const SDK_API_VERSION = 1

export interface PluginManifest {
  /** Stable id: the prefix of every action, event and job name, and of the plugin's tables. */
  id: string
  /** Display name. */
  name: string
  /** The plugin's own version (SemVer). */
  version: string
  /** One sentence on what it does. */
  description: string
  apiVersion: number
  /**
   * Examples and half-finished portals: off in a home until switched on there (the hub, or
   * `cli plugins enable <id>`), and on by default when core runs with SILAS_DEV_PLUGINS=1.
   */
  devOnly?: boolean
  /**
   * Off in every home until the owner switches it on, dev homes included; for portals whose
   * service talks to the network (the Echo bridge, ADR-0034 decision 4).
   */
  offByDefault?: boolean
  /**
   * Fixed loopback ports for OAuth callbacks (`ctx.loopback`, ADR-0016), such as 8767 for
   * WHOOP's registered redirect URI. Each port belongs to one plugin.
   */
  callbackPorts?: readonly number[]
  /**
   * The exact https hosts whose signed-in pages the portal reads through the owner's own browser
   * (`ctx.browser`, ADR-0051), such as "shop.example.com": lower-case, no wildcard, path or
   * port. Nothing is read until the owner linked a browser and allowed the host there.
   */
  browserHosts?: readonly string[]
  /**
   * Which of `browserHosts` the portal reads after the owner's browser drew the page
   * (`ctx.browser.getDrawn`, ADR-0052), for sites whose pages fill in with their own scripts:
   * exact hosts, each one also in `browserHosts`. Nothing is drawn until the owner turns drawn
   * reading on for the site in the extension; it ships off.
   */
  browserDrawnHosts?: readonly string[]
  /**
   * Which of `browserDrawnHosts` the portal clicks and types on in the owner's browser
   * (`ctx.browser.act`, ADR-0054): exact hosts, each one also in `browserDrawnHosts`. Nothing is
   * clicked or typed until the owner turns "Let Silas click and type on this site" on for the
   * site in the extension; it ships off. An act runs only in a chain the owner started.
   */
  browserActHosts?: readonly string[]
  /**
   * Set when the plugin depends on something unofficial that can break without notice (Ring's
   * private API): one sentence on why, shown wherever plugins are listed.
   */
  experimental?: string
  /**
   * Generic words for this portal besides its name, such as "light", "lamp" and "scene": a
   * message with one of them gets this portal's tools (#140). Lowercase, one to three words
   * each. Words from the owner's own data (room or habit names) come from `terms` instead.
   */
  keywords?: readonly string[]
  /**
   * The portal master (ADR-0025), built with `defineMaster()`: what the portal knows, wants,
   * watches, nudges, may do and learns. Every portal that isn't `devOnly` has one, with a
   * `knows.dailyLine` hook in definePlugin(); `pnpm check` refuses one without.
   */
  master?: PortalMaster
  /**
   * Set only when the portal declares no named event (ADR-0026, #205): one sentence on why
   * nothing happens in it that another portal, an automation or a nudge would wait for.
   * `pnpm check` asks every plugin for a named event or this.
   */
  noNamedEvents?: string
  /**
   * Other portals' events this one listens to (ADR-0026, #156): exact topics such as
   * "ring.ding", or events core declares. No wildcards and none of its own. A listener
   * (`defineListener`) may name only these or the plugin's own events, and a widget token
   * `plugin:<id>` may subscribe to them too. `pnpm check` refuses a topic no plugin declares.
   */
  listens?: readonly string[]
  /**
   * Other portals' actions this one calls with `ctx.call` (ADR-0026, #157): exact names such as
   * "hue.lightFor". None of its own (call its own code), none of `assistant.*` or `core.*`, no
   * wildcards. A widget token `plugin:<id>` may call them too. `pnpm check` refuses a name no
   * plugin declares.
   */
  uses?: readonly string[]
  /**
   * Its face in the desktop scene (#388, ADR-0030): the orb's glyph and the glance views it
   * offers, each with a `glance` hook in definePlugin(). Left out: the `generic` glyph, and a
   * portal with a widget still gets the free `line` view. `pnpm check` refuses an unknown glyph or
   * shape and a view id used twice.
   */
  scene?: SceneDeclaration
  /**
   * The largest size, in logical pixels, its body takes when kept open on the desktop (ADR-0046).
   * Left out: the console's pane, KEPT_DEFAULT. Between KEPT_DEFAULT and KEPT_LARGEST, whole
   * pixels; the shell also keeps it inside the screen. For a portal whose body is a wide list.
   */
  kept?: { width: number; height: number }
  /**
   * How big its body and its tile are on the desktop (ADR-0069). Every portal with a body
   * declares it: `pnpm check` refuses one without.
   */
  sizes?: PortalSizes
  /**
   * One key on the portal's row in the console's rail (#1249), the first quick control there
   * (ADR-0040 point 11): `label` is the key's word, one to twelve characters, and `view` the
   * view of its body the key opens, an id as a glance view's. A press keeps `view` as the body's
   * remembered view (`bodyViewKey`) and opens the body, as the row itself does. A body with such
   * views reads and keeps its view under that key. One key per portal; left out, the row has none.
   */
  railKey?: { label: string; view: string }
}

/** A portal's sizes on the desktop, in logical pixels (ADR-0069, decision 6). */
export interface PortalSizes {
  /**
   * The compact body, in the console's pane and kept open: the least width it lays out at with
   * nothing cut off or scrolling sideways. From SIZES_COMPACT.least to the pane's width.
   */
  compact: { width: number }
  /**
   * The wide body, while the console is grown: the pane it asks for. The shell gives the whole
   * grid columns that hold it, inside the screen. A body with nothing more to show asks for the
   * pane's width and only more height. Between SIZES_WIDE.least and SIZES_WIDE.most.
   */
  wide: { width: number; height: number }
  /** Its glance tile's width, in grid columns. */
  tile: 1 | 2
}

/** The bounds of `sizes.compact.width`: a narrow body, up to the console's pane. */
export const SIZES_COMPACT = { least: 280, most: 656 } as const
/** The bounds of `sizes.wide`: the pane itself, up to the largest grown console. */
export const SIZES_WIDE = {
  least: { width: 656, height: 632 },
  most: { width: 1600, height: 1000 },
} as const

/** Problems with a manifest's `sizes`: whole pixels inside the bounds, and a tile of 1 or 2. */
export function sizesProblems(sizes: PluginManifest['sizes']): string[] {
  if (sizes === undefined) return []
  // Read loosely: a manifest that skipped the types still gets the message, not a TypeError.
  const given = sizes as {
    compact?: { width?: unknown }
    wide?: { width?: unknown; height?: unknown }
    tile?: unknown
  }
  const problems: string[] = []
  const whole = (v: unknown, least: number, most: number): boolean =>
    typeof v === 'number' && Number.isInteger(v) && v >= least && v <= most
  if (!whole(given.compact?.width, SIZES_COMPACT.least, SIZES_COMPACT.most)) {
    problems.push(
      `sizes.compact.width must be a whole number from ${String(SIZES_COMPACT.least)} to ${String(SIZES_COMPACT.most)}`,
    )
  }
  for (const side of ['width', 'height'] as const) {
    if (!whole(given.wide?.[side], SIZES_WIDE.least[side], SIZES_WIDE.most[side])) {
      problems.push(
        `sizes.wide.${side} must be a whole number from ${String(SIZES_WIDE.least[side])} to ${String(SIZES_WIDE.most[side])}`,
      )
    }
  }
  if (given.tile !== 1 && given.tile !== 2) problems.push('sizes.tile must be 1 or 2')
  return problems
}

/**
 * Where a portal's body keeps the view it last showed (localStorage, one origin for every
 * window): the console's rail key writes it before it opens the body.
 */
export const bodyViewKey = (pluginId: string): string => `silas.${pluginId}.view`

/** Problems with a manifest's `railKey`: a short one-line label and a view id. */
export function railKeyProblems(railKey: PluginManifest['railKey']): string[] {
  if (railKey === undefined) return []
  const problems: string[] = []
  const { label, view } = railKey
  if (label.trim() !== label || label.length < 1 || label.length > 12 || /[\r\n]/.test(label)) {
    problems.push('railKey.label must be one to twelve characters on one line')
  }
  if (!GLANCE_VIEW_ID.test(view)) {
    problems.push(`railKey.view "${view}" must be a view id like "board"`)
  }
  return problems
}

/** A kept body's largest size unless its manifest says more: the console's pane (ADR-0046). */
export const KEPT_DEFAULT = { width: 656, height: 632 } as const
/** The most a manifest's `kept` may ask for (ADR-0046). */
export const KEPT_LARGEST = { width: 1280, height: 1000 } as const

/** Problems with a manifest's `kept`: whole pixels between KEPT_DEFAULT and KEPT_LARGEST. */
export function keptProblems(kept: PluginManifest['kept']): string[] {
  if (kept === undefined) return []
  const problems: string[] = []
  for (const side of ['width', 'height'] as const) {
    const v = kept[side]
    if (!Number.isInteger(v) || v < KEPT_DEFAULT[side] || v > KEPT_LARGEST[side]) {
      problems.push(
        `kept.${side} must be a whole number from ${String(KEPT_DEFAULT[side])} to ${String(KEPT_LARGEST[side])}`,
      )
    }
  }
  return problems
}

/** Prefixes no `uses` may name: core's own actions and Silas's (ADR-0026). */
const NOT_USABLE = new Set(['assistant', 'core'])

/** Problems with a manifest's `uses`: each entry another plugin's exact action name, once. */
export function usesProblems(id: string, uses: readonly string[]): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const name of uses) {
    if (!QUALIFIED_NAME.test(name) || name.length > MAX_NAME_LENGTH) {
      problems.push(`"${name}" in uses must be an exact action name like "hue.lightFor"`)
    } else if (ownerOf(name) === id) {
      problems.push(`"${name}" in uses is its own action; call its own code instead`)
    } else if (NOT_USABLE.has(ownerOf(name))) {
      problems.push(`"${name}" in uses is core's or Silas's; a portal can't call it`)
    } else if (seen.has(name)) {
      problems.push(`"${name}" is in uses twice`)
    }
    seen.add(name)
  }
  return problems
}

/** Problems with a manifest's `listens`: each entry another plugin's exact topic, once. */
export function listensProblems(id: string, listens: readonly string[]): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const topic of listens) {
    if (!QUALIFIED_NAME.test(topic) || topic.length > MAX_NAME_LENGTH) {
      problems.push(`"${topic}" in listens must be an exact topic like "ring.ding", no wildcards`)
    } else if (ownerOf(topic) === id) {
      problems.push(`"${topic}" in listens is its own event; listen to it without listing it`)
    } else if (!isNamedEvent(topic)) {
      // "<id>.updated" serves its own portal's widget and may carry what that shows (ADR-0026).
      problems.push(`"${topic}" in listens is a widget event; listen to a named event instead`)
    } else if (seen.has(topic)) {
      problems.push(`"${topic}" is in listens twice`)
    }
    seen.add(topic)
  }
  return problems
}

/** Problems with a manifest's `browserHosts`: each an exact lower-case host name, once. */
export function browserHostsProblems(hosts: readonly string[]): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const host of hosts) {
    const why = browserHostProblem(host)
    if (why !== null) {
      problems.push(
        `"${host}" in browserHosts has ${why}; give an exact host like "shop.example.com"`,
      )
    } else if (seen.has(host)) {
      problems.push(`"${host}" is in browserHosts twice`)
    }
    seen.add(host)
  }
  return problems
}

export function defineManifest(manifest: PluginManifest): PluginManifest {
  if (!PLUGIN_ID.test(manifest.id)) {
    throw new Error(
      `Plugin id "${manifest.id}" must be lowercase words joined by "-", like "weight" or "hue-lights".`,
    )
  }
  const problems = [
    ...listensProblems(manifest.id, manifest.listens ?? []),
    ...usesProblems(manifest.id, manifest.uses ?? []),
    ...sceneProblems(manifest.scene),
    ...keptProblems(manifest.kept),
    ...sizesProblems(manifest.sizes),
    ...railKeyProblems(manifest.railKey),
    ...browserHostsProblems(manifest.browserHosts ?? []),
    ...browserDrawnHostsProblems(manifest.browserDrawnHosts ?? [], manifest.browserHosts ?? []),
    ...browserActHostsProblems(manifest.browserActHosts ?? [], manifest.browserDrawnHosts ?? []),
  ]
  if (problems.length > 0) throw new Error(`Plugin "${manifest.id}": ${problems.join('; ')}`)
  return manifest
}
