// Silas's wiring (#1154): core's questions and their kinds, the proposals inbox and its kinds, the
// owner's findings, Silas's memory (#151), Silas's own actions, the plans and the assistant itself. Silas's actions are
// handed to the host, and the assistant is built on the host, so wireAssistant() returns the
// second half as a later step for core.ts to call once the host and the engines exist. A new
// kind of question, a new proposal kind or a new tool of Silas's own is wired here.
import { ownerOf, type PluginMemory } from '@silas/sdk'
import type { AiService } from '../ai/service.ts'
import { AssistantActions, DESKTOP_CHAT } from '../assistant/actions.ts'
import { Assistant, type Channel } from '../assistant/assistant.ts'
import {
  automationPlanHooks,
  isChoicesAction,
  readChoices,
  registerAutomationChange,
  type AutomationChanges,
} from '../assistant/automation-change.ts'
import { listKept, portalLists } from '../assistant/catalog-read.ts'
import { desktopPlanHooks, desktopTools } from '../assistant/desktop.ts'
import { ChatMemory } from '../assistant/memory.ts'
import { ASSISTANT_PLUGIN, AUTOMATIONS_ACTION, RULES_ACTION } from '../assistant/prompt.ts'
import { registerRuleChange, rulePlanHooks } from '../assistant/rule-change.ts'
import { registerMemoryForget } from '../assistant/memory-forget.ts'
import { TurnMarks } from '../assistant/marks.ts'
import { TurnHistory } from '../assistant/turns.ts'
import type { AutomationEngine } from '../automations/engine.ts'
import { CatalogService } from '../catalog/service.ts'
import { BriefMark, WeeklyBrief } from '../coach/brief.ts'
import { MayTrust, type TrustChecks } from '../coach/trust.ts'
import { ownOf, Plans } from '../confirm/plan.ts'
import { ConfirmService } from '../confirm/service.ts'
import type { CoreBase } from '../core.ts'
import type { DailySummary } from '../daily/summary.ts'
import { memoryClassDefault } from '../data-catalog/read.ts'
import { FindingsStore } from '../findings/store.ts'
import { nudgeViews } from '../http/routes/nudges.ts'
import { publishScene, scenePortals } from '../layout/scene.ts'
import { Notices } from '../notices/service.ts'
import { NudgeStatsReader } from '../nudges/stats.ts'
import { BlobService } from '../plugins/blobs.ts'
import type { PluginHost } from '../plugins/host.ts'
import { memoryOn } from '../masters/masters.ts'
import { portalMemory } from '../memory/portal.ts'
import { aboutOwnerFacts } from '../memory/recall.ts'
import { MemoryStore } from '../memory/store.ts'
import {
  automationKind,
  checkinKind,
  goalKind,
  mayKind,
  memoryKind,
  nudgeKind,
  reminderKind,
  ruleKind,
} from '../proposals/appliers.ts'
import { ProposalService } from '../proposals/service.ts'
import { ProposalStore } from '../proposals/store.ts'
import { clockTime, dayKey } from '../time.ts'
import type { Timeline } from '../timeline/timeline.ts'
import type { LightReads } from './automations.ts'
import type { DoorsWiring } from './doors.ts'
import type { PluginsWiring } from './plugins.ts'
import type { Stores } from './storage.ts'

/** Silas, once the host and the engines exist. */
export interface Silas {
  /** Counts the owner's answers to held calls, and asks to stop asking (#515). */
  trust: MayTrust
  /** The chats' open plans (ADR-0049, ADR-0050). */
  plans: Plans
  /** The record of every turn (ADR-0065). */
  turns: TurnHistory
  assistant: Assistant
  /** The weekly report (#147, #110): the one turn Silas starts himself, ticked by core.coach. */
  brief: WeeklyBrief
  /** What Silas notices (ADR-0095), looked for nightly by core.notices. */
  notices: Notices
}

export interface AssistantWiring {
  /** Core's questions (#86, #290): Telegram's buttons, the hub's presses and Silas's changes. */
  confirms: ConfirmService
  /** The proposals inbox (#148): Silas and the portals propose into it; only the doors approve. */
  proposals: ProposalService
  /** The owner's findings (#505), their captures in core's own blob folder. */
  findings: FindingsStore
  /** Silas's memory facts (#151): the hub's routes, the `memory` proposals and ctx.memory. */
  memory: MemoryStore
  /** ctx.memory for one portal (#151): its own facts, read-only, while its memory is on. */
  portalMemory: (portal: string) => PluginMemory
  /** Silas's own actions, which the host runs beside the portals'. */
  actions: AssistantActions
  /** The weekly report's mark (#147): the week sent and the desktop's unread flag. */
  briefMark: BriefMark
  /** The inbox's kinds and its sweep, then the trust count, the plans and the assistant. */
  finish: (made: {
    host: PluginHost
    daily: DailySummary
    automations: AutomationEngine
  }) => Promise<Silas>
}

export function wireAssistant(
  base: CoreBase,
  deps: {
    portals: Pick<PluginsWiring, 'compiled' | 'registry' | 'widgets'>
    stores: Pick<
      Stores,
      'profile' | 'timeZone' | 'assistantStore' | 'masters' | 'layout' | 'consent'
    >
    ai: AiService
    doors: Pick<DoorsWiring, 'telegramClient' | 'telegramStore'>
    /** What a light's lock rule reads (wire/automations.ts). */
    lights: LightReads
    /** Made after this step: each is read at call time, never while wiring. */
    host: () => PluginHost
    daily: () => DailySummary
    automations: () => AutomationEngine
    assistant: () => Assistant
    /** The shared timeline (#105), for Silas's query tools (#107). */
    timeline: () => Timeline
  },
): AssistantWiring {
  const { paths, db, log, bus, scrubber } = base
  const { compiled, registry, widgets } = deps.portals
  const { profile, timeZone, assistantStore, masters, layout, consent } = deps.stores
  const { telegramClient, telegramStore } = deps.doors
  const { lights } = deps

  const confirms = new ConfirmService({
    db,
    client: telegramClient,
    log,
    owner: async () => (await telegramStore.get()).chatId,
  })
  // An automation the owner asks Silas for (#293): the engine and `may`, read at call time.
  // Its question's Confirm and a plan's Save both end in the one apply step.
  const automationChanges: AutomationChanges = {
    engine: deps.automations,
    mayFor: (name) => deps.host().mayFor(name),
    clock: (at) => clockTime(at, timeZone(), new Date()),
    log,
    // A choice by its label on the card (#1351), read as the hub's Automations page reads it.
    choices: (action) => readChoices(deps.host(), action),
    portalName: (id) => registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id,
  }
  // The kinds of question core asks, one line each: a new kind registers here. One that needs the
  // host or an engine reads it at call time (`deps.host()`), as the automation's does. (The held
  // tool call's kind is registered with the bot, in telegram/setup.ts.)
  registerRuleChange(confirms, assistantStore, log)
  registerAutomationChange(confirms, automationChanges)

  const proposals = new ProposalService({
    store: new ProposalStore(db),
    log,
    timeZone,
    // The change line names an action by its label (#812), as an automation's summary does.
    actionLabel: (name) => registry.action(name)?.contract.label,
  })
  // Every turn, apart from chat memory (ADR-0065), and the marks on those that look wrong (#1201).
  const turns = new TurnHistory(db)
  const marks = new TurnMarks(db)
  const findings = new FindingsStore({
    db,
    // A finding marks the turn it is likely about (#1201).
    saved: (finding, chat) => marks.linkFinding(finding, chat),
    blobs: new BlobService({ dir: paths.blobs, log }).forCore(),
    log,
  })
  // Silas's memory (#151): filed under a running portal or `general`. A fact's class defaults to
  // its portal's most sensitive text class in the data catalog (#106); where each class may go is
  // the owner's consent (#112).
  const memory = new MemoryStore({
    db,
    log,
    secrets: scrubber,
    portals: () => registry.plugins.map((p) => p.manifest.id),
    classOf: (portal) => memoryClassDefault(registry.plugins, portal),
    policy: consent.memoryPolicy,
  })
  // A portal reads its own facts while its memory is on, read afresh as `may` and wants are.
  const portalMemoryOf = (portal: string): PluginMemory =>
    portalMemory(
      {
        store: memory,
        learns: async (id) => {
          await masters.refresh()
          const master = registry.plugins.find((p) => p.manifest.id === id)?.manifest.master
          return memoryOn(master, masters.values(id))
        },
      },
      portal,
    )
  // Recall (#153): once the owner has turned "about me" into facts, ctx.ai's `aboutOwner` sends
  // their name and the pinned general facts the AI may see instead of the text.
  deps.ai.useOwnerFacts(async () =>
    assistantStore.get().aboutMeConverted ? await aboutOwnerFacts(memory) : null,
  )
  // Silas's memory tool (#152): forgetting a fact waits in a question of its own for the owner's
  // Confirm, as a rule's removal does.
  registerMemoryForget(confirms, memory, log)
  // Silas's desktop tools (#977) and the plan's picture of them.
  const desktop = desktopTools({
    store: () => layout,
    plugins: () => registry.plugins,
    widgets,
    publish: (scene) => {
      publishScene(bus, scene, new Date())
    },
    log,
  })
  // The weekly report's mark (#147): a change of its unread flag publishes the scene again, so the
  // strip's ticker and the chat's row read it at once.
  const briefMark = new BriefMark(db, () => {
    void layout
      .scene(scenePortals(registry.plugins, widgets))
      .then((scene) => {
        publishScene(bus, scene, new Date(), true)
      })
      .catch((err: unknown) => {
        log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'scene not published')
      })
  })
  // What Silas notices by himself (ADR-0095): the nightly look, his tool, the report and the hub.
  const notices = new Notices({
    db,
    timeline: deps.timeline,
    host: deps.host,
    masters,
    plugins: () => registry.plugins,
    daily: deps.daily,
    timeZone,
    log,
  })
  const actions = new AssistantActions({
    store: assistantStore,
    noticed: { notices, log },
    assistant: deps.assistant,
    proposals,
    desktop,
    // Silas reads back every portal's days (#1000).
    days: {
      daily: deps.daily,
      off: () =>
        new Map(
          compiled
            .filter((p) => !registry.plugins.includes(p))
            .map((p) => [p.manifest.id, p.manifest.name]),
        ),
      log,
    },
    ruleChanges: { confirms, log },
    // Lists, adds on the owner's "remember …" and asks to forget (#152).
    memory: { store: memory, confirms, log },
    // Reads the shared timeline and works out trends and links, no AI (#107), only for the
    // classes the owner lets reach the AI and the turn's door (#112).
    timeline: {
      timeline: deps.timeline,
      today: () => dayKey(new Date(), timeZone()),
      consent,
      log,
    },
    nudgeStats: new NudgeStatsReader({ db, timeZone }),
    // Read and switched by asking Silas (#292).
    automations: {
      engine: deps.automations,
      mayFor: (name) => deps.host().mayFor(name),
      // What an automation may name (#291), as the hub's route reads it.
      catalog: () =>
        new CatalogService({
          registry,
          statuses: () => deps.assistant().portals.all(),
          mayFor: (name) => deps.host().mayFor(name),
          engine: deps.automations(),
        }).catalog(),
      // A portal's lists in its catalog read (#1352, ADR-0036), read as the hub reads them and
      // only where the owner's consent lets their class reach the AI and this turn's door.
      lists: (catalog, portal) =>
        portalLists(catalog, portal, {
          isList: (name) => isChoicesAction(deps.automations().targets, name),
          choices: (name) => readChoices(deps.host(), name),
          kept: (name, id) => {
            const refusal = consent.forList(name, id, consent.model())
            if (refusal === null) return null
            consent.refused(refusal, { action: name }, 'a list was kept back from the catalog')
            return listKept(refusal.to)
          },
          log,
        }),
      // A rule's runs say when its checks held (ADR-0088): the consent that keeps a check's
      // answers from Silas keeps those runs from him too.
      keptCheck: (check) => {
        const name = registry.resolveAction(check)
        const refusal = consent.forList(name, ownerOf(name), consent.model())
        if (refusal === null) return null
        consent.refused(refusal, { action: name }, "a rule's runs were kept back from the AI")
        return listKept(refusal.to)
      },
      changes: { confirms, deps: automationChanges },
    },
    // Reads only (#671): the tools file a proposal and never reach the masters' writes.
    lightRules: {
      plugins: () => registry.plugins,
      lights: lights.lights,
      lock: lights.lock,
      // One view per owner goal (ADR-0094): Silas reads them, and sets none.
      nudges: () =>
        nudgeViews(
          {
            db,
            plugins: () => registry.plugins,
            masters: {
              refresh: () => masters.refresh(),
              values: (id) => masters.values(id),
            },
            timeZone,
          },
          { goals: true },
        ),
      pending: () => proposals.pending(),
      // The one write here (ADR-0097): the home's pause of the lock rules, never a master.
      pause: lights.pause,
    },
  })

  const finish: AssistantWiring['finish'] = async ({ host, daily, automations }) => {
    // The inbox's kinds (#148), one line each: a new kind registers here. Each kind's applier
    // runs only on the owner's Approve.
    proposals.register('rule', ruleKind(assistantStore))
    proposals.register(
      'automation',
      automationKind({ engine: automations, mayFor: (a) => host.mayFor(a) }),
    )
    proposals.register('nudge', nudgeKind({ plugins: () => registry.plugins, masters, ...lights }))
    // The quiet check's question (#513): its own buttons; Pause it switches a master's nudges off.
    proposals.register('checkin', checkinKind({ plugins: () => registry.plugins, masters }))
    // A memory fact (#151): Approve saves it through the store's checks.
    proposals.register('memory', memoryKind(memory))
    // The two fixes of what Silas noticed (#305): a goal's new value, a reminder switched off.
    proposals.register('goal', goalKind({ plugins: () => registry.plugins, masters }))
    proposals.register('reminder', reminderKind({ plugins: () => registry.plugins, masters }))
    await proposals.sweep()
    // After repeated approvals, Silas asks to do it without asking (#515): the never-list reads
    // the running portals, the owner's values and what Silas may do now.
    const checks: TrustChecks = {
      action: (name) => host.action(name),
      plugin: (id) => registry.plugins.find((p) => p.manifest.id === id),
      values: (id) => masters.values(id),
      may: (name) => deps.assistant().may(name),
    }
    proposals.register('may', mayKind({ checks, masters }))
    const trust = new MayTrust({
      db,
      log,
      checks,
      propose: (input) => proposals.propose(input, 'core'),
    })
    // The chats' open plans (ADR-0049, ADR-0050): held by a plan turn, changed by talking, run on
    // the owner's Save. One engine for the desktop prompt's chat and each Telegram chat. Made
    // before the assistant, which adds to them; its own calls back reach the assistant later.
    // A plan's answer is kept on the turns that joined it (#1200).
    const plans = new Plans({
      db,
      settled: (plan, answer) => turns.settlePlan(plan, answer, new Date()),
      host,
      may: (action) => deps.assistant().may(action),
      portalName: (id) =>
        id === ASSISTANT_PLUGIN
          ? assistantStore.get().name
          : (registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id),
      log,
      trust,
      noted: (chat, what, lines) =>
        deps.assistant().notePlan(chat.channel as Channel, chat.chat, what, lines),
      ...desktopPlanHooks(desktop),
      // A portal's own line for a held call (#992), so an input that is only an id can be read.
      describe: (action, input) => host.describe(action, input),
      // A rule's change and an automation's are applied by the Save itself (#1054, #293).
      own: ownOf(
        rulePlanHooks(RULES_ACTION, assistantStore, log),
        automationPlanHooks(AUTOMATIONS_ACTION, automationChanges),
      ),
    })
    const chatMemory = new ChatMemory(db)
    const assistant = new Assistant({
      store: assistantStore,
      masters,
      daily,
      memory: chatMemory,
      // Recall (#153): each message carries the facts picked for it.
      facts: memory,
      turns,
      marks,
      plans,
      bus,
      host,
      ai: deps.ai,
      log,
      profile: () => profile.get(),
      // A tool whose result carries a class the owner keeps from the AI or the turn's door (#112).
      consent,
    })
    // The weekly report (#147, #110): off until the owner switches it on in the hub. One AI call
    // with no tools, charged as core:coach; into the Telegram chat and the desktop chat.
    const brief = new WeeklyBrief({
      db,
      mark: briefMark,
      ai: deps.ai,
      settings: assistantStore,
      ownerName: () => profile.get().name,
      timeZone,
      notices,
      proposals,
      confirms,
      memory: chatMemory,
      telegram: { client: telegramClient, state: () => telegramStore.get() },
      desktopChat: DESKTOP_CHAT,
      log,
    })
    return { trust, plans, assistant, turns, brief, notices }
  }
  return {
    confirms,
    proposals,
    findings,
    memory,
    portalMemory: portalMemoryOf,
    actions,
    briefMark,
    finish,
  }
}
