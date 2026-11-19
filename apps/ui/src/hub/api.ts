// The core endpoints the hub reads with its admin token, and their shapes. Actions go through
// the SDK's hooks; these are core's own routes (apps/core/README.md, "API").
import { useQuery } from '@tanstack/react-query'
import { GLANCE_SHAPES, OwnerProfile } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { z } from 'zod'

/** The home's AI caps (GET and PATCH /v1/ai/caps, admins only). */
export const AiCaps = z.object({
  dailyUsd: z.number(),
  monthlyUsd: z.number(),
  /** null: no total cap. */
  totalUsd: z.number().nullable(),
  callerDailyUsd: z.number(),
  warnPct: z.number(),
})
export type AiCaps = z.output<typeof AiCaps>

export const AiUsage = z.object({
  ledger: z.string(),
  spend: z.object({
    today: z.number(),
    month: z.number(),
    total: z.number(),
    calls: z.number(),
    todayBySource: z.record(z.string(), z.number()),
  }),
  caps: AiCaps,
  reservedUsd: z.number(),
})

export const Profile = z.object({
  profile: OwnerProfile,
  /** The export folders core uses now: the saved ones or the default (admins only). */
  exportFoldersInUse: z.array(z.string()).optional(),
  updatedAt: z.string().nullable(),
})

/** GET /v1/health: core's version and the build it runs (apps/core/src/version.ts). */
export const Health = z.object({
  version: z.string(),
  /** Missing from a core older than the stamp. */
  build: z
    .object({
      /** A commit's first 10 characters, plus "-dirty" for a dirty tree; "unknown" or "dev". */
      id: z.string(),
      commitTime: z.string().nullable(),
    })
    .optional(),
  /** The Telegram poller's state, its cause and since when (#193, #195); missing from older cores. */
  telegram: z.string().optional(),
  telegramReason: z.string().nullable().optional(),
  telegramSince: z.string().nullable().optional(),
})

/** GET /v1/plugins: the plugins core loaded. */
export const Plugins = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      widget: z.boolean(),
      /** One sentence on why it may break without notice (an unofficial API). */
      experimental: z.string().optional(),
    }),
  ),
})

/**
 * GET /v1/plugins/switches (#201): every compiled-in portal, whether it's on in this home and
 * whether this core runs it. While those differ, core is about to restart to apply them.
 */
export const PortalSwitches = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      devOnly: z.boolean(),
      experimental: z.string().optional(),
      widget: z.boolean(),
      /** The orb's glyph (#614); an older core sends none. */
      glyph: z.string().default('generic'),
      on: z.boolean(),
      running: z.boolean(),
    }),
  ),
  restarting: z.boolean(),
})
export type PortalSwitches = z.output<typeof PortalSwitches>

export const Actions = z.object({
  actions: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      mutates: z.boolean(),
      tool: z.boolean(),
    }),
  ),
})

export const Jobs = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      schedule: z.string(),
      running: z.boolean(),
      nextRunAt: z.string().nullable(),
      lastStatus: z.string().nullable(),
      lastFinishedAt: z.string().nullable(),
    }),
  ),
})

/** A widget's cluster on the desktop (#294; core's apps/core/src/layout/settings.ts). */
export const CLUSTERS = ['home', 'body', 'mind'] as const
export const Cluster = z.enum(CLUSTERS)
export type Cluster = z.infer<typeof Cluster>

/** The dock (#294): which monitor and edge the widgets stack down, and the gap between them. */
export const Dock = z.object({
  monitor: z.string(),
  edge: z.enum(['left', 'right']),
  gap: z.number(),
})
export type Dock = z.infer<typeof Dock>

/** Compact widgets (#295): the default, and each widget's override (missing: the default). */
export const CompactValue = z.enum(['on', 'off'])
export type CompactValue = z.infer<typeof CompactValue>
export const Compact = z.object({
  default: CompactValue,
  widgets: z.record(z.string(), CompactValue),
})
export type Compact = z.infer<typeof Compact>

/**
 * The desktop scene (#387, ADR-0030; core's apps/core/src/layout/settings.ts): the mode and the
 * gate here; the belt, the slots and the focus get their controls in their own issues.
 */
export const SCENE_MODES = ['windows', 'scene'] as const
export const SceneMode = z.enum(SCENE_MODES)
export type SceneMode = z.infer<typeof SceneMode>
/**
 * The gate's style (#593): the tower door, the classic ring, or the console (#694); a core from
 * before #593 has none.
 */
export const GATE_STYLES = ['door', 'classic', 'console'] as const
export type GateStyle = (typeof GATE_STYLES)[number]
export const Gate = z.object({
  monitor: z.string(),
  corner: z.literal('bottom-left'),
  style: z.enum(GATE_STYLES).default('door'),
  doorScale: z.number().default(1),
  idleSize: z.number(),
  entryScale: z.number(),
})
export type Gate = z.infer<typeof Gate>
/** What the hub sends to PATCH /v1/layout/scene/gate: only the fields that changed. */
export type GatePatch = Partial<Pick<Gate, 'monitor' | 'style' | 'doorScale' | 'idleSize'>>
export const Scene = z.object({
  mode: SceneMode,
  gate: Gate,
  belt: z.object({ limit: z.number(), order: z.array(z.string()) }),
  slots: z.object({
    count: z.number(),
    views: z.array(z.object({ portal: z.string(), view: z.string() }).nullable()),
  }),
  focus: z.object({ open: z.enum(['hover', 'click']) }),
  // The portals whose bodies are kept open beside the console (#700); none from an older core.
  kept: z.object({ ids: z.array(z.string()) }).optional(),
})
export type Scene = z.infer<typeof Scene>
/** What PATCH /v1/layout/<portal>/kept answers (#700): the kept ids after the change. */
export const KeptSaved = z.object({ kept: z.object({ ids: z.array(z.string()) }) })
export type KeptSaved = z.infer<typeof KeptSaved>
/** The most bodies kept open beside the console; core refuses a fifth. */
export const MAX_KEPT = 4
/** What PATCH /v1/layout/scene/<part> answers, for the parts the hub saves here. */
export const SceneSaved = z.union([
  z.object({ mode: SceneMode }),
  z.object({ gate: Gate }),
  z.object({ belt: z.object({ limit: z.number(), order: z.array(z.string()).nullable() }) }),
])
/** What the hub sends to PATCH /v1/layout/scene/belt (#390): a new limit or a new order. */
export type BeltPatch = { limit: number } | { order: string[] }
export type SceneSaved = z.infer<typeof SceneSaved>

/**
 * The command bar's keys (#504) and the finding box's (#505; optional so a core from before it
 * still parses). PATCH /v1/layout/hotkeys answers `{ hotkeys }`.
 */
export const Hotkeys = z.object({ bar: z.string(), finding: z.string().optional() })
/** What the shell reported for a hotkey: registered, or another app holds it. */
export const HotkeyState = z.enum(['ok', 'taken'])

/** GET /v1/layout, the parts the hub shows: clusters, the dock and the shell's monitors. */
export const Layout = z.object({
  widgets: z.array(z.object({ widget: z.string(), cluster: Cluster })),
  dock: Dock,
  monitors: z
    .object({
      monitors: z.array(
        z.object({
          key: z.string(),
          primary: z.boolean(),
          work: z.object({ w: z.number(), h: z.number() }),
        }),
      ),
    })
    .nullable(),
  defaultClusters: z.record(z.string(), Cluster),
  /** #295; optional so a core from before it still parses. */
  compact: Compact.optional(),
  /** #387; optional so a core from before it still parses. */
  scene: Scene.optional(),
  /** #504: the command bar's keys, and whether the shell could register each hotkey. */
  hotkeys: Hotkeys.optional(),
  hotkeyStatus: z
    .object({
      bar: HotkeyState.nullable(),
      toggle: HotkeyState.nullable(),
      finding: HotkeyState.nullable().optional(),
    })
    .optional(),
})
export type Layout = z.infer<typeof Layout>

export const DockSaved = z.object({ dock: Dock })
export type DockSaved = z.infer<typeof DockSaved>
export const ClusterSaved = z.object({ cluster: Cluster })
export type ClusterSaved = z.infer<typeof ClusterSaved>
export const CompactSaved = z.object({ compact: Compact })
export type CompactSaved = z.infer<typeof CompactSaved>

export const coreKey = (path: string) => ['wb-core', path] as const

/** GETs one of core's routes, cached like any query. */
export function useCoreGet<S extends z.ZodType>(
  path: string,
  schema: S,
  opts: { refetchMs?: number } = {},
) {
  const client = useCore()
  return useQuery<z.output<S>, CoreError>({
    queryKey: coreKey(path),
    queryFn: ({ signal }) => client.request('GET', path, schema, { signal }),
    refetchInterval: opts.refetchMs ?? false,
  })
}

export const usd = (n: number): string => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`

/** The coach's tones (#144), as core's `COACH_TONES` in settings.ts has them. */
export const COACH_TONES = ['gentle', 'steady', 'direct'] as const
export type CoachTone = (typeof COACH_TONES)[number]

/** The assistant's settings (core's apps/core/src/assistant/settings.ts). */
export const AssistantSettings = z.object({
  name: z.string(),
  voice: z.string(),
  coach: z.object({ tone: z.enum(COACH_TONES) }),
  rules: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      on: z.boolean(),
      // `silas`: an approved proposal (#148).
      from: z.enum(['default', 'hub', 'chat', 'silas']),
      added: z.string(),
    }),
  ),
  tools: z.record(z.string(), z.literal(false)),
  limits: z.object({ asksPerDay: z.number(), memoryTurns: z.number() }),
  model: z.object({
    chat: z.string(),
    escalation: z.string(),
    effort: z.string(),
    maxTokens: z.number(),
  }),
  escalation: z.object({
    on: z.boolean(),
    words: z.array(z.string()),
    longChars: z.number(),
    sticky: z.boolean(),
  }),
  aboutMe: z.boolean(),
})
export type AssistantSettings = z.output<typeof AssistantSettings>

/** GET /v1/assistant: the settings, and exactly what Claude is told. */
export const AssistantView = z.object({
  settings: AssistantSettings,
  updatedAt: z.string().nullable(),
  coreRules: z.array(z.string()),
  groups: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      about: z.string(),
      /** A plugin on an unofficial API: one sentence on why it may break. */
      experimental: z.string().optional(),
      tools: z.array(
        z.object({
          action: z.string(),
          tool: z.string(),
          label: z.string(),
          description: z.string(),
          on: z.boolean(),
        }),
      ),
    }),
  ),
  system: z.string(),
  tools: z.array(z.looseObject({ name: z.string() })),
  userTurn: z.string(),
})
export type AssistantView = z.output<typeof AssistantView>

/** GET /v1/telegram: whether core runs the bot, never its token or chat. */
export const TelegramView = z.object({
  mode: z.enum(['off', 'on']),
  chatSet: z.boolean(),
  bot: z.object({ key: z.enum(['live', 'dev']), client: z.enum(['telegram', 'fake']) }),
  state: z.string(),
  reason: z.string().nullable(),
  lastUpdateAt: z.string().nullable(),
  lastErrorCode: z.number().nullable(),
  /** While a pairing code is live (#297), when it expires: never the code. */
  pairing: z.object({ expires: z.string() }).nullable().catch(null),
})

/** POST /v1/telegram/pair: the one-time code for the private /start, in this answer only. */
export const TelegramPair = z.object({ code: z.string(), expires: z.string() })
export type TelegramPair = z.output<typeof TelegramPair>

/** What an alert raised in quiet hours does: goes anyway, waits until they end, or is dropped. */
export const QUIET_MODES = ['send', 'hold', 'drop'] as const
export type QuietMode = (typeof QUIET_MODES)[number]

/** One alert (GET /v1/alerts, ADR-0015): its switch, options and their JSON Schema. */
export const AlertView = z.object({
  name: z.string(),
  owner: z.string(),
  title: z.string(),
  description: z.string(),
  on: z.boolean(),
  defaultOn: z.boolean(),
  options: z.record(z.string(), z.union([z.number(), z.boolean()])),
  schema: z.object({
    properties: z
      .record(
        z.string(),
        z.object({
          type: z.string().optional(),
          minimum: z.number().optional(),
          maximum: z.number().optional(),
          description: z.string().optional(),
        }),
      )
      .optional(),
  }),
  active: z.number(),
  /** What it does when raised in quiet hours (#209). */
  quiet: z.enum(QUIET_MODES),
})
export type AlertView = z.output<typeof AlertView>

/** Quiet hours, the most alerts an hour and a failed alert's retry window (#209). */
export const AlertDelivery = z.object({
  quietHours: z.object({ start: z.string(), end: z.string() }).nullable(),
  perHour: z.number().nullable(),
  expiryMinutes: z.number(),
})
export type AlertDelivery = z.output<typeof AlertDelivery>

/** One portal master with the owner's values (ADR-0025), as /v1/masters shows it. */
export const MasterView = z.object({
  id: z.string(),
  name: z.string(),
  experimental: z.string().optional(),
  wants: z.array(
    z.object({
      field: z.string(),
      describe: z.string(),
      value: z.unknown(),
      kind: z.enum(['number', 'switch', 'time', 'enum']),
      options: z.array(z.string()).optional(),
    }),
  ),
  may: z.array(
    z.object({ action: z.string(), may: z.enum(['auto', 'ask', 'never']), mutates: z.boolean() }),
  ),
  nudges: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      on: z.boolean(),
      share: z.number().nullable(),
    }),
  ),
  memory: z.boolean(),
  catalog: z.array(z.string()),
})
export type MasterView = z.output<typeof MasterView>
export const MastersView = z.object({ masters: z.array(MasterView) })

/** One nudge with the owner's values (GET /v1/nudges, admins only, #145): never its text. */
export const NudgeView = z.object({
  name: z.string(),
  title: z.string(),
  portal: z.string(),
  on: z.boolean(),
  share: z.number().nullable(),
  lock: z.object({ on: z.boolean(), room: z.string().nullable() }),
  /** Whether its ladder has a lock step. */
  lockStep: z.boolean(),
  /** Whether its ladder has a voice step (#495), and the saying's id the owner chose, or null. */
  voiceStep: z.boolean(),
  saying: z.string().nullable(),
  /** Its next start by its want's time, in the owner's day and time; null with no time set. */
  next: z.object({ day: z.string(), time: z.string() }).nullable(),
  nextStart: z.string().nullable(),
})
export type NudgeView = z.output<typeof NudgeView>

/** The nudge settings (#145, #490); PATCH /v1/nudges/settings answers them too. */
export const NudgeSettings = z.object({
  quietHours: z.object({ start: z.string(), end: z.string() }).nullable(),
  daily: z.number(),
  perPortal: z.number(),
  snoozeMinutes: z.number(),
  cueOn: z.boolean(),
  cueAction: z.string(),
  cueRoom: z.string().nullable(),
  lockAction: z.string(),
  unlockAction: z.string(),
  unlockAllAction: z.string(),
  /** The voice step's action (#495), `echo.say` by default. */
  sayAction: z.string(),
  fadeMinutes: z.number(),
  colour: z.string(),
})
export type NudgeSettings = z.output<typeof NudgeSettings>
export const NudgesView = z.object({ nudges: z.array(NudgeView), settings: NudgeSettings })

/** Each tracked nudge's counts (GET /v1/nudges/stats, admins only, #146): the card's line. */
export const NudgeStatsView = z.object({
  nudges: z.array(
    z.object({
      name: z.string(),
      outcomes: z.record(z.string(), z.number()),
      held: z.record(z.string(), z.number()),
    }),
  ),
})
export type NudgeStatsView = z.output<typeof NudgeStatsView>

/** What the release-all action answers through POST /v1/actions/<name> (#490). */
export const ReleasedOutput = z.object({ output: z.object({ released: z.number() }) })

/** A portal's state (#206): ready, needs setup with the one step, or failing with a cause. */
export const PortalStatus = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready') }),
  z.object({ state: z.literal('needs-setup'), step: z.string() }),
  z.object({ state: z.literal('failing'), cause: z.string() }),
])
export type PortalStatus = z.output<typeof PortalStatus>

/** GET /v1/portals/status (admins only, #206): each running portal's state. */
export const PortalStates = z.object({
  portals: z.array(z.object({ id: z.string(), name: z.string(), status: PortalStatus })),
})

export const AlertsView = z.object({
  telegram: z.object({ on: z.boolean(), chatSet: z.boolean() }),
  delivery: AlertDelivery,
  alerts: z.array(AlertView),
})

/** What assistant.ask answers (POST /v1/actions/assistant.ask). */
export const AskOutput = z.object({
  output: z.object({
    text: z.string(),
    tools: z.array(z.string()),
    rounds: z.number(),
    usd: z.number(),
    stop: z.string(),
    /** The model that answered and why (#139); null when no AI ran. */
    model: z.string().nullable(),
    reason: z.string().nullable(),
    /** The portals whose tools the message carried, and why (#140). */
    portals: z.array(z.string()).optional(),
    allPortals: z.boolean().optional(),
    portalReason: z.string().nullable().optional(),
    /** Questions the turn left (#290): a rule's edit or removal, waiting for Confirm. */
    confirms: z
      .array(
        z.object({ id: z.number(), title: z.string(), change: z.string(), detail: z.string() }),
      )
      .optional(),
  }),
})

/** POST /v1/confirms/<id>/press (admins only, #290): what the press did, in words. */
export const ConfirmPressed = z.object({ result: z.string() })

/**
 * GET /v1/daily (admins only, #108): the daily summary, newest day first. Today is live; a day
 * never built has no lines and `builtAt` null.
 */
export const DailyView = z.object({
  today: z.string(),
  days: z.array(
    z.object({
      day: z.string(),
      live: z.boolean(),
      builtAt: z.string().nullable(),
      lines: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          line: z.string(),
          class: z.string().nullable(),
        }),
      ),
    }),
  ),
})

/** A proposal's states, as core's `PROPOSAL_STATES` (apps/core/src/db/schema/core.ts) has them. */
export const PROPOSAL_STATES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'superseded',
  'failed',
] as const

/** One proposal as the hub sees it (core's apps/core/src/proposals/view.ts, #148). */
export const ProposalView = z.object({
  id: z.number(),
  kind: z.string(),
  portal: z.string().nullable(),
  from: z.string(),
  title: z.string(),
  why: z.string(),
  /** The one line every door shows for the change. */
  change: z.string(),
  payload: z.unknown(),
  state: z.enum(PROPOSAL_STATES),
  created: z.string(),
  expires: z.string(),
  decidedAt: z.string().nullable(),
  decidedWhere: z.string().nullable(),
  /** Why an apply failed, or a note on what applying did. */
  reason: z.string().nullable(),
  replaces: z.number().nullable(),
  /** A kind's own buttons in place of Approve, Edit and Decline (#513); pending ones only. */
  buttons: z
    .array(
      z.object({ id: z.string(), text: z.string(), settles: z.enum(['approved', 'rejected']) }),
    )
    .optional(),
})
export type ProposalView = z.output<typeof ProposalView>

/** GET /v1/proposals: the pending ones, soonest-expiring first, and the last 30 days. */
export const ProposalsView = z.object({
  pending: z.array(ProposalView),
  history: z.array(ProposalView),
})

/** What PATCH /v1/proposals/<id> and the approve and reject routes answer. */
export const ProposalAnswer = z.object({ proposal: ProposalView })

/**
 * One of an automation's params, as its spec defines it (packages/sdk's `AutomationParam`). Loose,
 * so a spec sent back whole (the nudge picker's PATCH { spec }, #525) keeps its other fields.
 */
export const AutomationParamDef = z.looseObject({
  type: z.enum(['number', 'boolean', 'time', 'choice']),
  label: z.string(),
  min: z.number().optional(),
  max: z.number().optional(),
  from: z.string().optional(),
  required: z.boolean().optional(),
})
export type AutomationParamDef = z.output<typeof AutomationParamDef>

/** A run's outcomes, as core's `RunOutcome` (apps/core/src/automations/store.ts) has them. */
export const RUN_OUTCOMES = ['done', 'failed', 'loop', 'timeout'] as const
export type RunOutcome = (typeof RUN_OUTCOMES)[number]

/**
 * GET /v1/automations (admins only, #109): each automation with its one-line summary, whether it
 * can run and why not, and its last run (#159).
 */
export const AutomationView = z.object({
  /** The short number Telegram's buttons carry. */
  n: z.number(),
  id: z.string(),
  owner: z.string(),
  /** `owner` and `proposal`: made by the owner, so they can be deleted. */
  source: z.enum(['default', 'owner', 'proposal']),
  title: z.string(),
  description: z.string(),
  /** Null when the stored spec no longer parses. */
  spec: z
    .looseObject({
      trigger: z.record(z.string(), z.unknown()),
      conditions: z.array(z.record(z.string(), z.unknown())).optional(),
      /** Each action as stored: a call, an alert or a nudge to start (#525). */
      actions: z.array(z.record(z.string(), z.unknown())).optional(),
      params: z.record(z.string(), AutomationParamDef),
    })
    .nullable(),
  /** The owner's own values, and the values that apply (theirs that fit, else the defaults). */
  params: z.record(z.string(), z.unknown()),
  values: z.record(z.string(), z.unknown()),
  on: z.boolean(),
  /** A default its portal no longer ships. */
  gone: z.boolean(),
  running: z.boolean(),
  skips: z.record(z.string(), z.number()),
  lastSkipAt: z.string().nullable(),
  lastSkipReason: z.string().nullable(),
  warnings: z.array(z.string()),
  summary: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  lastRun: z.object({ at: z.string(), outcome: z.enum(RUN_OUTCOMES) }).nullable(),
  /** Each choice param's read-only `from` action, as core checked it. */
  choicesFrom: z.record(z.string(), z.string()),
})
export type AutomationView = z.output<typeof AutomationView>
export const AutomationsView = z.object({ automations: z.array(AutomationView) })

/** GET /v1/automations/<id>/runs?limit= (#158): metadata only, newest first. */
export const AutomationRuns = z.object({
  runs: z.array(
    z.object({
      at: z.string(),
      trigger: z.string(),
      topic: z.string().nullable(),
      outcome: z.enum(RUN_OUTCOMES),
      actions: z.array(z.looseObject({ name: z.string(), outcome: z.string() })),
    }),
  ),
})
export type AutomationRuns = z.output<typeof AutomationRuns>

/** POST /v1/automations/<id>/dry-run (#158): what would happen if the trigger came now. */
export const AutomationDryRun = z.object({
  problems: z.array(z.string()),
  conditions: z.array(z.object({ at: z.string(), holds: z.boolean(), why: z.string().optional() })),
  verdict: z.object({
    fires: z.boolean(),
    reason: z.string().optional(),
    warnings: z.array(z.string()),
  }),
})
export type AutomationDryRun = z.output<typeof AutomationDryRun>

/** What a choice param's `from` action answers, through POST /v1/actions/<name>. */
export const ChoicesOutput = z.object({
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
})

const GlanceShape = z.enum(GLANCE_SHAPES)
/** GET /v1/portals/<id>/glance (#388): a portal's glance views, for the slots' picker (#391). */
export const GlanceViews = z.object({
  portal: z.string(),
  glance: z.array(z.object({ id: z.string(), label: z.string(), shape: GlanceShape })),
})
export type GlanceViews = z.infer<typeof GlanceViews>
/** GET /v1/portals/<id>/glance/<view>: one view's answer, for the picker's preview. */
export const GlanceAnswer = z.object({
  shape: GlanceShape,
  state: z.string(),
  updatedAt: z.string(),
  payload: z.unknown(),
})
/** What PATCH /v1/layout/scene/slots answers. */
export const SlotsSaved = z.object({ slots: Scene.shape.slots })
export type SlotsSaved = z.infer<typeof SlotsSaved>
