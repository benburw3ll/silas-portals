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

/** Each class of data against each destination: whether it may go there (#112). */
const ConsentCells = z.record(z.string(), z.record(z.string(), z.boolean()))

/**
 * GET /v1/consent (admins only, #112): where each class of data may go, as the owner set it and as
 * it ships. Secrets go nowhere and are no row of it. PATCH /v1/consent answers the same.
 */
export const ConsentView = z.object({
  classes: z.array(z.string()),
  destinations: z.array(z.string()),
  grid: ConsentCells,
  defaults: ConsentCells,
})
export type ConsentView = z.output<typeof ConsentView>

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
      /** Its glyph and glance views (#388), the first view the default; an older core sends none. */
      scene: z
        .object({
          glyph: z.string().optional(),
          glance: z.array(z.object({ id: z.string(), label: z.string() })),
        })
        .optional(),
    }),
  ),
})
export type Plugins = z.output<typeof Plugins>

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
      /** The portal's glyph (#614); an older core sends none. */
      glyph: z.string().default('generic'),
      /** The portal it sits under as a tab (ADR-0068 decision 7); none from an older core. */
      tabOf: z.string().optional(),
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

/**
 * The desktop scene (#387; core's apps/core/src/layout/settings.ts), the parts the hub shows: the
 * console's monitor, the portals at a glance, the kept bodies and the portal order. The console is
 * the only desktop (ADR-0039), so the rest core may still answer (`mode`, the gate's corner, style
 * and sizes, the belt's limit, `focus`) is optional and unused: a zod object drops a key it does
 * not name, so the scene parses with them or without them.
 */
export const Gate = z.object({ monitor: z.string() })
export type Gate = z.infer<typeof Gate>
export const Scene = z.object({
  gate: Gate,
  // The portals at a glance (#728, ADR-0040): those on and not kept, in the portal order.
  slots: z.object({
    count: z.number(),
    views: z.array(z.object({ portal: z.string(), view: z.string() }).nullable()),
  }),
  // The portals whose bodies are kept open beside the console (#700); none from an older core.
  kept: z.object({ ids: z.array(z.string()) }).optional(),
  // The portal order (ADR-0039, decision 4): every portal on, the saved order first.
  belt: z.object({ order: z.array(z.string()) }).optional(),
})
export type Scene = z.infer<typeof Scene>
/** What PATCH /v1/layout/<portal>/kept answers (#700): the kept ids after the change. */
export const KeptSaved = z.object({ kept: z.object({ ids: z.array(z.string()) }) })
export type KeptSaved = z.infer<typeof KeptSaved>
/** The most bodies kept open beside the console (ADR-0040); core refuses a seventh. */
export const MAX_KEPT = 6
/** Where a portal is on the desktop (ADR-0040): not at all, at a glance (a tile), or its body. */
export const DESKTOP_SHOWS = ['off', 'glance', 'full'] as const
export type DesktopShow = (typeof DESKTOP_SHOWS)[number]
/** What PUT /v1/layout/<portal>/desktop answers (#728): where the portal is now. */
export const DesktopSaved = z.object({
  desktop: z.object({ show: z.enum(DESKTOP_SHOWS), view: z.string().nullish() }),
})
export type DesktopSaved = z.infer<typeof DesktopSaved>
/** What PATCH /v1/layout/scene/belt answers: the saved portal order. */
export const OrderSaved = z.object({ belt: z.object({ order: z.array(z.string()).nullable() }) })
export type OrderSaved = z.infer<typeof OrderSaved>
/** What PATCH /v1/layout/scene/gate answers: the gate, of which the hub reads the monitor. */
export const GateSaved = z.object({ gate: Gate })
export type GateSaved = z.infer<typeof GateSaved>

/**
 * The command bar's keys (#504) and the finding box's (#505; optional so a core from before it
 * still parses). PATCH /v1/layout/hotkeys answers `{ hotkeys }`.
 */
export const Hotkeys = z.object({ bar: z.string(), finding: z.string().optional() })
/** What the shell reported for a hotkey: registered, or another app holds it. */
export const HotkeyState = z.enum(['ok', 'taken'])

/**
 * GET /v1/layout, the parts the hub shows: clusters, the shell's monitors and the scene. The dock
 * and the compact widgets went with the widget windows (ADR-0039): unused, so not named.
 */
export const Layout = z.object({
  widgets: z.array(z.object({ widget: z.string(), cluster: Cluster })),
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

export const ClusterSaved = z.object({ cluster: Cluster })
export type ClusterSaved = z.infer<typeof ClusterSaved>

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

/** The weekly report's days (#147), as core's `BRIEF_DAYS` in settings.ts has them. */
export const BRIEF_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type BriefDay = (typeof BRIEF_DAYS)[number]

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
  // `memoryTokens`: the most recalled facts may add to a message (#153); 0 turns recall off.
  limits: z.object({ asksPerDay: z.number(), memoryTurns: z.number(), memoryTokens: z.number() }),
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
  // The weekly report (#147): off until the owner turns it on, on a day at a time (HH:MM, the
  // owner's zone). An older core sends none, read as the default.
  brief: z
    .object({ on: z.boolean(), day: z.enum(BRIEF_DAYS), at: z.string() })
    .default({ on: false, day: 'sun', at: '18:00' }),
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
  /**
   * How the shown prompt's tools go (ADR-0058): how many Claude sees from the start, and how
   * many are deferred for it to find by search or, where search is off, left out.
   */
  counts: z.object({
    loaded: z.number(),
    deferred: z.number(),
    how: z.enum(['search', 'reads-only']).nullable(),
  }),
  userTurn: z.string(),
  /** The last `<memory>` block a message carried (#153); null when none since core started. */
  recall: z
    .object({ block: z.string(), at: z.string(), ids: z.array(z.string()) })
    .nullable()
    .default(null),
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
  /** The owner took it off the Alerts page (#937): it never sends until restored. */
  removed: z.boolean().catch(false),
})
export type AlertView = z.output<typeof AlertView>

/** The most alerts an hour and a failed alert's retry window (#209). */
export const AlertDelivery = z.object({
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
    z.object({
      action: z.string(),
      may: z.enum(['auto', 'ask', 'never']),
      mutates: z.boolean(),
      /** The action's own few words (#812); a core from before it sends none. */
      label: z.string().optional(),
    }),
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
  /** The nudge's own line for the hub (its MasterNudge `description`): what it is for. */
  description: z.string(),
  portal: z.string(),
  on: z.boolean(),
  share: z.number().nullable(),
  lock: z.object({ on: z.boolean(), room: z.string().nullable() }),
  /** Whether its ladder has a lock step. */
  lockStep: z.boolean(),
  /** Whether its ladder has a voice step (#495), and the saying's id the owner chose, or null. */
  voiceStep: z.boolean(),
  saying: z.string().nullable(),
  /** Whether it starts at a goal's time; any other one its portal starts itself (#1275). */
  startsAtGoal: z.boolean(),
  /** Its next start by its want's time, in the owner's day and time; null with no time set. */
  next: z.object({ day: z.string(), time: z.string() }).nullable(),
  nextStart: z.string().nullable(),
})
export type NudgeView = z.output<typeof NudgeView>

/** The nudge settings (#145, #490); PATCH /v1/nudges/settings answers them too. */
export const NudgeSettings = z.object({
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
export type PortalStates = z.output<typeof PortalStates>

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
  /**
   * The owner's OK for its own calls (ADR-0082): held, lapsed once its spec or a value that
   * applies changed, or none.
   */
  ok: z.enum(['held', 'lapsed', 'none']).catch('none'),
  /** Its calls whose action is set to ask: what the OK lets it do by itself. */
  asks: z.array(z.string()).catch([]),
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
/** GET /v1/portals/<id>/glance/<view>: one view's answer, for the Portals page's values. */
export const GlanceAnswer = z.object({
  shape: GlanceShape,
  state: z.string(),
  updatedAt: z.string(),
  payload: z.unknown(),
})
