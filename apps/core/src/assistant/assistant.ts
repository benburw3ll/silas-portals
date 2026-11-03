// The assistant (ADR-0011): what it would be told right now, built from its settings, the owner
// profile and every action core offers. The hub's Assistant tab shows exactly this, and the tool
// loop sends exactly this.
import type Anthropic from '@anthropic-ai/sdk'
import type { OwnerProfile } from '@widgetbutler/sdk'
import type { LegacyGroup } from '../legacy/bridge.ts'
import type { PluginHost } from '../plugins/host.ts'
import {
  buildSystem,
  claudeTools,
  coreRules,
  toolGroups,
  userTurn,
  type ToolGroup,
} from './prompt.ts'
import type { AssistantSettings } from './settings.ts'
import type { AssistantStore } from './store.ts'

export interface AssistantPrompt {
  groups: ToolGroup[]
  /** The system prompt exactly as it is sent. */
  system: string
  /** The tool definitions exactly as they are sent, in order. */
  tools: Anthropic.Tool[]
}

export interface AssistantView extends AssistantPrompt {
  settings: AssistantSettings
  updatedAt: string | null
  /** The built-in rules as the prompt states them (one drops out while its tool is off). */
  coreRules: string[]
  /** How a message reaches Claude, shown with the time now and a placeholder. */
  userTurn: string
}

export interface AssistantDeps {
  store: AssistantStore
  host: PluginHost
  /** v0.1's areas, from the bridge; null without a legacy root or before the hub answered. */
  legacyGroups: () => readonly LegacyGroup[] | null
  profile: () => OwnerProfile
  now?: () => Date
}

export class Assistant {
  readonly store: AssistantStore
  readonly #host: PluginHost
  readonly #legacyGroups: () => readonly LegacyGroup[] | null
  readonly #profile: () => OwnerProfile
  readonly #now: () => Date

  constructor(deps: AssistantDeps) {
    this.store = deps.store
    this.#host = deps.host
    this.#legacyGroups = deps.legacyGroups
    this.#profile = deps.profile
    this.#now = deps.now ?? (() => new Date())
  }

  /** The prompt and tools for these settings, as of now. */
  prompt(settings: AssistantSettings = this.store.get()): AssistantPrompt {
    const groups = toolGroups({
      plugins: this.#host.registry.plugins,
      actions: this.#host.actions(),
      legacyGroups: this.#legacyGroups(),
      settings,
    })
    return {
      groups,
      system: buildSystem(groups, settings, this.#profile()),
      tools: claudeTools(groups, (name) => this.#host.action(name)),
    }
  }

  view(): AssistantView {
    const settings = this.store.get()
    const profile = this.#profile()
    return {
      settings,
      updatedAt: this.store.updatedAt,
      coreRules: coreRules(profile),
      ...this.prompt(settings),
      userTurn: userTurn('<the message>', this.#now(), profile.timeZone),
    }
  }
}
