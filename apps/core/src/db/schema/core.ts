// Core's own tables. Plugins keep theirs in plugins/<id>/ with a "<plugin>_" prefix (ADR-0003).
// After changing this file run `pnpm --filter @silas/core db:generate` and commit the
// new folder under migrations/core/. Never edit a migration that has been merged.
import type { DataUnit } from '@silas/sdk'
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

/** Small JSON settings, namespaced by owner ("core" or a plugin id). */
export const settings = sqliteTable(
  'settings',
  {
    owner: text('owner').notNull(),
    key: text('key').notNull(),
    value: text('value', { mode: 'json' }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.key] })],
)

/**
 * Secrets, AES-256-GCM encrypted with the master key (ADR-0004). The name is bound in as
 * additional authenticated data, so a row copied under another name fails to decrypt.
 */
export const secrets = sqliteTable('secrets', {
  name: text('name').primaryKey(),
  nonce: blob('nonce', { mode: 'buffer' }).notNull(),
  /** Ciphertext followed by the 16-byte GCM tag. */
  ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** API tokens. Only a SHA-256 hash is stored; the token itself is shown once, at creation. */
export const tokens = sqliteTable('tokens', {
  id: text('id').primaryKey(),
  /** Who holds it, e.g. "cli" or "widget:usage"; a paired device's name (#75). */
  name: text('name').notNull(),
  hash: text('hash').notNull().unique(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: text('created_at').notNull(),
  /**
   * `api` for a token an admin made (every row from before #75), `device` for a paired screen's,
   * `child` for one a device minted (a window of the Mac app, #76).
   */
  kind: text('kind', { enum: ['api', 'device', 'child'] })
    .notNull()
    .default('api'),
  /** A child's device; null for the other kinds. */
  parentId: text('parent_id'),
  /** A device's end, 90 days after its last use; null for the other kinds (a child ends with it). */
  expiresAt: text('expires_at'),
  /** When a device or child was last used, to the hour at most (no write per request). */
  lastUsedAt: text('last_used_at'),
})

/**
 * One-time pairing codes (#75): an admin makes one for a named device, and the device trades it
 * for its own token on the screens listener. Only a SHA-256 hash of the code is kept; a code works
 * once, for five minutes.
 */
export const pairingCodes = sqliteTable('pairing_codes', {
  hash: text('hash').primaryKey(),
  deviceName: text('device_name').notNull(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  /** Set once, by the one request that traded it. */
  usedAt: text('used_at'),
})

export const JOB_STATUSES = ['ok', 'error', 'timeout', 'aborted'] as const

/** Scheduler state, kept so a run missed while the PC slept or was off is caught up once. */
export const jobs = sqliteTable('jobs', {
  /** "core.backup" or "<plugin>.<job>". */
  name: text('name').primaryKey(),
  /** Every scheduled time up to here has been run or skipped; the next run comes after it. */
  coveredUntil: text('covered_until').notNull(),
  lastStartedAt: text('last_started_at'),
  lastFinishedAt: text('last_finished_at'),
  lastStatus: text('last_status', { enum: JOB_STATUSES }),
  lastDurationMs: integer('last_duration_ms'),
  /** The error message with known secrets masked. */
  lastError: text('last_error'),
})

/** Every Claude call core made, with what it cost. Holds token counts only, never content. */
export const aiUsage = sqliteTable(
  'ai_usage',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    /** The owner's calendar day at the time (YYYY-MM-DD), for the daily and monthly caps. */
    day: text('day').notNull(),
    /** "core:<plugin>", or the name a line v0.1's ledger import brought in had there. */
    source: text('source').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    cacheReadTokens: integer('cache_read_tokens').notNull(),
    cacheWriteTokens: integer('cache_write_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    usd: real('usd').notNull(),
    /** Claude's stop reason, or "aborted" / "failed". */
    stop: text('stop').notNull(),
    /** The usage is the worst case, because the call ended before Claude reported it. */
    estimated: integer('estimated', { mode: 'boolean' }).notNull(),
    /** What the call was for, such as "route" (#140, #137); null for rows that don't say. */
    feature: text('feature'),
  },
  (t) => [index('ai_usage_day').on(t.day)],
)

// The widget windows' places and locks (`layout_positions`, `layout_locks`) went with the widget
// windows (ADR-0039); the fossils migration drops them.

/**
 * The assistant's chat memory (ADR-0011): the last few questions and answers per chat, as text
 * only, so a restart keeps the conversation. Tool calls and thinking are never kept. Trimmed to
 * the assistant's memoryTurns after every answer, and cleared by /reset.
 */
export const assistantMessages = sqliteTable(
  'assistant_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "telegram", "hub" or "desktop" (the prompt, ADR-0049). */
    channel: text('channel').notNull(),
    /** The chat within the channel: a Telegram chat id, or "hub". */
    chat: text('chat').notNull(),
    /** A question, an answer, or a note of what Silas sent outside a turn (#208). */
    role: text('role', { enum: ['user', 'assistant', 'note'] }).notNull(),
    text: text('text').notNull(),
    at: text('at').notNull(),
    /**
     * On an answer: the portal ids its turn used (#140), so a short follow-up keeps them; on a
     * note, the portal that sent it (#208). Null when it used none, on questions, and on rows
     * from before.
     */
    portals: text('portals', { mode: 'json' }).$type<string[]>(),
    /**
     * On an answer: what each tool call of its turn came to, in order (the tool's name, whether
     * it writes, and done, failed or unsure), so the next turn knows a write went through. Names
     * and outcomes only, never an input or a result. Null when no tool ran, on questions and
     * notes, and on rows from before.
     */
    ran: text('ran', { mode: 'json' }).$type<
      { tool: string; writes: boolean; outcome: 'done' | 'failed' | 'unsure' }[]
    >(),
    /**
     * On a question and its answer: the turn read text the owner didn't type (#306: a voice
     * note's words, a quote, a forwarded message, a photo, an outside action's result). While the
     * chat keeps such a turn, a typed message runs only the changes its own words name. Null for
     * every other turn, on notes, and on rows from before.
     */
    outside: integer('outside', { mode: 'boolean' }),
  },
  (t) => [index('assistant_messages_chat').on(t.channel, t.chat, t.id)],
)

/** One tool call of a kept turn (ADR-0065): its name, whether it writes, its outcome and gist. */
export interface TurnRunRow {
  tool: string
  writes: boolean
  outcome: 'done' | 'failed' | 'unsure'
  gist: string
}

/** One call a kept turn held for the owner's OK (ADR-0065). */
export interface TurnHeldRow {
  tool: string
  gist: string
  outside?: true
}

/**
 * The record of every Silas turn (ADR-0065), apart from chat memory: what the owner said, the
 * answer as sent, and what ran. Never pruned, never sent to Claude, and deleted only by
 * `cli assistant turns forget`; /reset forgets chat memory, not this. Tool inputs are kept only
 * as gists (`inputGist`). The words never go into a log.
 */
export const assistantTurns = sqliteTable(
  'assistant_turns',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "telegram", "hub" or "desktop". */
    channel: text('channel').notNull(),
    chat: text('chat').notNull(),
    startedAt: text('started_at').notNull(),
    at: text('at').notNull(),
    /** The owner's day the turn started on (YYYY-MM-DD). */
    day: text('day').notNull(),
    asked: text('asked').notNull(),
    /** The answer as the door got it, core's own lines included; null when there was none. */
    answer: text('answer'),
    /** The turn's stop (loop.ts `TurnStop`). */
    stop: text('stop').notNull(),
    started: integer('started', { mode: 'boolean' }).notNull(),
    late: integer('late', { mode: 'boolean' }).notNull(),
    outside: integer('outside', { mode: 'boolean' }).notNull(),
    afterOutside: integer('after_outside', { mode: 'boolean' }).notNull(),
    /** The portal ids the message carried; null: every portal. */
    portals: text('portals', { mode: 'json' }).$type<string[]>(),
    /** The portals sent deferred (ADR-0058); null when none. */
    deferred: text('deferred', { mode: 'json' }).$type<string[]>(),
    /** The portals the answer named but the message didn't carry (#1116); null when none. */
    notAttached: text('not_attached', { mode: 'json' }).$type<string[]>(),
    /** Why those portals (select.ts `SelectReason`); null when no AI ran. */
    picked: text('picked'),
    /** Why that model (route.ts `RouteReason`); null when no AI ran. */
    route: text('route'),
    /** The models each try ran on, in order. */
    models: text('models', { mode: 'json' }).$type<string[]>().notNull(),
    rounds: integer('rounds').notNull(),
    ran: text('ran', { mode: 'json' }).$type<TurnRunRow[]>(),
    held: text('held', { mode: 'json' }).$type<TurnHeldRow[]>(),
    /** The plan its held calls joined (ADR-0050), by its row id; null when none. */
    plan: integer('plan'),
    /**
     * The owner's answer to what it held (#1200): `run` or `cancel` on its question, `saved` or
     * `cancel` on its plan, `plan-cancelled` when the plan ended with its chat; null while none.
     */
    heldAnswer: text('held_answer', { enum: ['run', 'cancel', 'saved', 'plan-cancelled'] }),
    heldAnswerAt: text('held_answer_at'),
    searches: integer('searches'),
    usd: real('usd').notNull(),
    ms: integer('ms').notNull(),
  },
  (t) => [
    index('assistant_turns_chat').on(t.channel, t.chat, t.id),
    index('assistant_turns_day').on(t.day),
  ],
)

/**
 * Turns that look wrong (#1201, assistant/marks.ts), marked by core with no AI: an answer that
 * claims a change nothing made, the owner's correction or near repeat, a finding saved just after,
 * a failed write the answer doesn't mention, a portal the message didn't carry. `detail` is a
 * code-made word (a verb, `no`, `repeat`, a tool name, portal ids), never the owner's words. A
 * mark changes nothing and sends nothing; `cli assistant marks done` closes one.
 */
export const MARK_KINDS = ['claim', 'correction', 'finding', 'failure', 'not-attached'] as const
export const MARK_DONE = ['fixed', 'filed', 'fine'] as const

export const assistantMarks = sqliteTable(
  'assistant_marks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The `assistant_turns` row it marks. */
    turn: integer('turn').notNull(),
    kind: text('kind', { enum: MARK_KINDS }).notNull(),
    /** At most 60 characters, made by code. */
    detail: text('detail').notNull(),
    /** The finding that marked it (`findings.id`); null for every other kind. */
    finding: integer('finding'),
    createdAt: text('created_at').notNull(),
    doneAt: text('done_at'),
    done: text('done', { enum: MARK_DONE }),
    /** What closed it: an issue or a PR, as the owner gives it. */
    ref: text('ref'),
  },
  (t) => [
    uniqueIndex('assistant_marks_turn_kind_detail').on(t.turn, t.kind, t.detail),
    index('assistant_marks_turn').on(t.turn),
    index('assistant_marks_done').on(t.doneAt),
  ],
)

/**
 * Where each alert stands (ADR-0015): one row per alert name and key, so a restart never sends
 * an alert twice. "open" waits for a button press or a resolve; "answered" was pressed, and may
 * hold the next message back (snoozed until a time, or muted until resolved); "resolved" is over,
 * and the next raise sends afresh. Button data carries the row id. Keys are plugins' ids (a
 * room's, an event's), never text. Rows untouched for 30 days are pruned.
 */
export const ALERT_STATES = ['open', 'answered', 'resolved'] as const

export const alerts = sqliteTable(
  'alerts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "<plugin>.<alert>", or "core.<alert>" for core's own. */
    name: text('name').notNull(),
    key: text('key').notNull(),
    state: text('state', { enum: ALERT_STATES }).notNull(),
    /** When the last message for this key was sent. */
    sentAt: text('sent_at').notNull(),
    /** After a snooze: no new message before this time. */
    snoozedUntil: text('snoozed_until'),
    /** After a mute: no new message until the alert is resolved. */
    muted: integer('muted', { mode: 'boolean' }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('alerts_name_key').on(t.name, t.key)],
)

/**
 * Questions core asks before it acts (#86): what waits for the owner's press of a `wc:` button.
 * `payload` is the kind's own JSON (held tool calls, a command) and stays in this table: logs
 * hold ids and kinds only. A press claims a pending row before it runs, so it runs once. Rows
 * are pruned 7 days after they were made.
 */
/** `replaced`: a plan's list that a later turn changed (ADR-0050); its new row carries on. */
export const CONFIRM_STATES = ['pending', 'done', 'cancelled', 'replaced'] as const

export const confirms = sqliteTable('confirms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** What it is for, such as "held" (an old message's tool calls) or "command". */
  kind: text('kind').notNull(),
  payload: text('payload').notNull(),
  created: text('created').notNull(),
  /** No press counts after this: 30 minutes after it was sent. */
  expires: text('expires').notNull(),
  state: text('state', { enum: CONFIRM_STATES }).notNull(),
})

/**
 * Every Telegram update core took in, and how far it got (#202): `waiting` until its lane starts
 * it, `running` while it runs, `done` once it ended. After a start, waiting ones are answered and
 * a running one (cut off by a stop or a crash) is reported, never run again. `payload` is the
 * update as Telegram sent it, owner's words included: it stays in this table, and is blanked once
 * the update is done. `ran` is what its action calls came to so far, as JSON (labels, whether
 * they write, outcomes; never their input). Done rows go a day after they came in, any row after
 * 7 days.
 */
export const TELEGRAM_UPDATE_STATES = ['waiting', 'running', 'done'] as const

export const telegramUpdates = sqliteTable(
  'telegram_updates',
  {
    /** Telegram's update_id. */
    id: integer('id').primaryKey(),
    payload: text('payload'),
    received: text('received').notNull(),
    /** It came in a poll that took what waited for core: its presses count as late (#86). */
    backlog: integer('backlog', { mode: 'boolean' }).notNull(),
    state: text('state', { enum: TELEGRAM_UPDATE_STATES }).notNull(),
    ran: text('ran').notNull().default('[]'),
  },
  (t) => [index('telegram_updates_state').on(t.state)],
)

/**
 * The daily summary (#108): one row per owner day, built after the day ends (`core.dailySummary`
 * at 00:15 and again at 05:15, or `cli daily backfill`), with each portal's daily line (ADR-0025). `lines` maps a
 * portal id to its line and its sensitivity class (#112; null when the line has none of its own,
 * so its portal's classes in the data catalog decide, `consent.ts`). A portal with no line that
 * day, or whose hook failed, has no entry. Today is never stored.
 * Rebuilding a day replaces its row. Rows are kept as long as the database: a few hundred bytes a
 * day.
 */
export interface DailyLine {
  line: string
  class: string | null
}

export const dailySummary = sqliteTable('daily_summary', {
  /** The owner's day, YYYY-MM-DD, in their time zone. */
  day: text('day').primaryKey(),
  lines: text('lines', { mode: 'json' }).$type<Record<string, DailyLine>>().notNull(),
  builtAt: text('built_at').notNull(),
})

/**
 * Calls a portal or an automation made to another portal's action (ADR-0026, #157): one row
 * per write and per refused call, never a read that ran. Metadata only: never the input, the
 * output or an error's message. `outcome` is `ok` or the error code. Rows go after 30 days
 * (`core.auditTrim`). The table's class is `general` (ADR-0020 rule 8).
 */
export const callAudit = sqliteTable(
  'call_audit',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    /** `plugin` or `automation`. */
    callerKind: text('caller_kind').notNull(),
    /** The calling plugin's id, or the automation's. */
    callerId: text('caller_id').notNull(),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    ms: integer('ms').notNull(),
    /** The chain's origin id and the call's depth in it. */
    causeId: text('cause_id').notNull(),
    depth: integer('depth').notNull(),
  },
  (t) => [index('call_audit_at').on(t.at)],
)

/**
 * Automations (#109): trigger → conditions → actions, run by core with no AI. A portal's
 * defaults (`source` "default") are upserted at each start: code owns the spec, the owner's
 * switch and params are kept. The owner's own (`core.<slug>`, "owner") come from the API, and
 * approved proposals (#148) add "proposal" ones. Inputs and params are plain JSON and never hold
 * a credential. The table's class is `general` (ADR-0020 rule 8).
 */
export const automations = sqliteTable(
  'automations',
  {
    /** A short number for Telegram buttons (#159). */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "<plugin>.<name>" for a default, "core.<slug>" for the owner's own. */
    key: text('key').notNull(),
    /** The plugin's id, or "core". */
    owner: text('owner').notNull(),
    source: text('source', { enum: ['default', 'owner', 'proposal'] }).notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    spec: text('spec', { mode: 'json' }).notNull(),
    /** The owner's param values; a missing one falls back to its default. */
    params: text('params', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    on: integer('on', { mode: 'boolean' }).notNull().default(false),
    /** A default its portal no longer ships: kept, off. */
    gone: integer('gone', { mode: 'boolean' }).notNull().default(false),
    lastFiredAt: text('last_fired_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /**
     * Triggers skipped, by reason (#158): its conditions were false, inside its cooldown, over
     * its hourly limit, over the limit for all automations, or a run was still going. Skips
     * aren't run-log rows: a trigger on a busy topic would flood the table.
     */
    skipsCondition: integer('skips_condition').notNull().default(0),
    skipsCooldown: integer('skips_cooldown').notNull().default(0),
    skipsHourly: integer('skips_hourly').notNull().default(0),
    skipsGlobal: integer('skips_global').notNull().default(0),
    skipsRunning: integer('skips_running').notNull().default(0),
    lastSkipAt: text('last_skip_at'),
    lastSkipReason: text('last_skip_reason'),
    /**
     * The owner's OK (ADR-0082): a hash of the spec and the param values that applied when the
     * owner gave it, null with none. It holds only while a hash of them now is the same. Written
     * only by the engine's giveOk() and takeOk(), on the owner's own press; never shipped with a
     * default, and a portal's code reaches it no way short of the shared db (as for masters,
     * ADR-0025).
     */
    okStamp: text('ok_stamp'),
  },
  (t) => [uniqueIndex('automations_key').on(t.key)],
)

/** One action of a run, as the run log keeps it: no input, no output, no message. */
export interface AutomationRunAction {
  /** The action's name, or "alert" for an alert action. */
  name: string
  /** `ok`, or the error code. */
  outcome: string
  ms: number
}

/**
 * The automations' run log (#158): one row per run, metadata only (never a payload, an input,
 * an output, alert text or a param's value). Skips stay counters on the automation's row. Rows
 * are kept 30 days and at most 500 per automation (`core.auditTrim`). Class `general`.
 */
export const automationRuns = sqliteTable(
  'automation_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The automation's short number (`automations.id`). */
    automation: integer('automation').notNull(),
    at: text('at').notNull(),
    /** `event`, `schedule`, `at`, `sun` or `answer`. */
    trigger: text('trigger').notNull(),
    /** The event's topic, for event and answer triggers. */
    topic: text('topic'),
    causeId: text('cause_id').notNull(),
    depth: integer('depth').notNull(),
    /** `done`, `failed`, `loop` or `timeout`. */
    outcome: text('outcome').notNull(),
    actions: text('actions', { mode: 'json' }).$type<AutomationRunAction[]>().notNull(),
  },
  (t) => [
    index('automation_runs_automation').on(t.automation, t.id),
    index('automation_runs_at').on(t.at),
  ],
)

/**
 * Runs parked at a `wait` action (ADR-0068 decision 5), at most one per automation. Ids, kinds,
 * outcomes and times only: never a payload, an input or a param's value, since a wait's matches
 * are read from the spec when its event comes. Kept across a restart: one whose time passed while
 * core was down carries on at the first tick. A row goes when its run carries on or ends. Class
 * `general`.
 */
export const automationWaits = sqliteTable(
  'automation_waits',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The automation's short number (`automations.id`). */
    automation: integer('automation').notNull(),
    /** The automation row's `updated_at` when the run parked: a change to the row since ends it. */
    automationAt: text('automation_at').notNull(),
    /** The index of the wait action the run is parked at. */
    step: integer('step').notNull(),
    parkedAt: text('parked_at').notNull(),
    resumeAt: text('resume_at').notNull(),
    /** The awaited event's topic, aliases resolved; null for a plain wait. */
    topic: text('topic'),
    /** When the run started, and its trigger's kind and topic, for its run-log row. */
    startedAt: text('started_at').notNull(),
    trigger: text('trigger').notNull(),
    triggerTopic: text('trigger_topic'),
    /** The run's cause (origin id, kind, depth, chain), so the loop guard holds across a wait. */
    causeId: text('cause_id').notNull(),
    causeKind: text('cause_kind').notNull(),
    depth: integer('depth').notNull(),
    chain: text('chain', { mode: 'json' }).$type<string[]>().notNull(),
    /** The steps done before the wait, as the run log keeps them. */
    done: text('done', { mode: 'json' }).$type<AutomationRunAction[]>().notNull(),
  },
  (t) => [uniqueIndex('automation_waits_automation').on(t.automation)],
)

/**
 * What Silas or a portal suggests (#148): an automation or a rule that waits for the owner's
 * Approve, in Telegram or the hub. Nothing applies without it. `payload` is the kind's checked
 * payload as canonical JSON (sorted keys), so a duplicate is the same text. `reason` is why an
 * apply failed, or a note on what applying did. `chat` and `message` are the Telegram message
 * that shows it, so a decision in the hub or expiry can edit it. Class `general`; the title, why
 * and payload are the owner's words and never go into a log.
 */
export const PROPOSAL_STATES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'superseded',
  'failed',
] as const

export const proposals = sqliteTable(
  'proposals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** `automation` or `rule`; open for `memory`, `goal` and `nudge` (v1.1). */
    kind: text('kind').notNull(),
    /** The portal it is about; null for core's and general ones. */
    portal: text('portal'),
    /** `silas` or `portal:<id>`. */
    from: text('from').notNull(),
    title: text('title').notNull(),
    why: text('why').notNull(),
    payload: text('payload').notNull(),
    state: text('state', { enum: PROPOSAL_STATES }).notNull(),
    created: text('created').notNull(),
    expires: text('expires').notNull(),
    decidedAt: text('decided_at'),
    /** `telegram` or `hub`. */
    decidedWhere: text('decided_where'),
    reason: text('reason'),
    /** When an approved one's apply was recorded, done or failed; null before. */
    settledAt: text('settled_at'),
    /** The pending proposal this one superseded. */
    replaces: integer('replaces'),
    chat: integer('chat'),
    message: integer('message'),
  },
  (t) => [index('proposals_state').on(t.state)],
)

/** Each proposal's audit trail (#148): kept 400 days (`core.proposals`). Metadata only. */
export const proposalEvents = sqliteTable(
  'proposal_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    proposal: integer('proposal').notNull(),
    at: text('at').notNull(),
    /** `created`, `edited`, `approved`, `applied`, `apply-failed`, `rejected` or `expired`. */
    event: text('event').notNull(),
    /** `silas`, `portal`, `telegram`, `hub` or `core`. */
    where: text('where').notNull(),
    detail: text('detail'),
  },
  (t) => [index('proposal_events_proposal').on(t.proposal)],
)

/**
 * Nudges (#145, ADR-0033): one row per nudge started (or dodged) for a key on the owner's day.
 * `step` is the next step of its ladder and `dueAt` when it is due; a step is advanced in the
 * same write that dispatches it, so a restart never repeats one. `lockOpen` is set before a lock
 * action is called and `lockPending` until it answers; every end sets `unlockOwed` when a lock
 * was open, and the `core.nudges` job calls the unlock action until it answers. Names, ids,
 * times and states only: never a nudge's text.
 */
export const NUDGE_STATES = ['open', 'ended'] as const
export const NUDGE_OUTCOMES = ['acted', 'dismissed', 'expired', 'dodged'] as const
export const NUDGE_ENDS = ['event', 'button', 'window', 'quiet', 'off', 'portal'] as const

export const nudges = sqliteTable(
  'nudges',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "<plugin>.<nudge>". */
    name: text('name').notNull(),
    portal: text('portal').notNull(),
    /** An id, as an alert's key: the day for a nudge started at its want's time. */
    key: text('key').notNull(),
    /** The owner's day it started on, which `met` is asked about. */
    day: text('day').notNull(),
    state: text('state', { enum: NUDGE_STATES }).notNull(),
    step: integer('step').notNull(),
    dueAt: text('due_at'),
    startedAt: text('started_at').notNull(),
    /** After Snooze: no step before this time. */
    snoozedUntil: text('snoozed_until'),
    /** Its first step ran, so it counts toward the budget and its events went out. */
    counted: integer('counted', { mode: 'boolean' }).notNull(),
    /** Its ladder has a lock step and the owner's lock was on when it started. */
    locks: integer('locks', { mode: 'boolean' }).notNull(),
    lockOpen: integer('lock_open', { mode: 'boolean' }).notNull(),
    lockPending: integer('lock_pending', { mode: 'boolean' }).notNull(),
    unlockOwed: integer('unlock_owed', { mode: 'boolean' }).notNull(),
    /**
     * The actions, room and lights a lock was asked of: a resend goes there, its release to the
     * unlock. `lockLights` is the light ids as a JSON list (ADR-0037 decision 7), null for none.
     */
    lockAction: text('lock_action'),
    lockRoom: text('lock_room'),
    lockLights: text('lock_lights'),
    unlockAction: text('unlock_action'),
    /**
     * When the lock action answered that it held the lights (#685); null while none did. The end's
     * `lockedSeconds` counts from here, so a run whose lock step was skipped held nothing.
     */
    lockedAt: text('locked_at'),
    outcome: text('outcome', { enum: NUDGE_OUTCOMES }),
    endedBy: text('ended_by', { enum: NUDGE_ENDS }),
    endedAt: text('ended_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('nudges_name_key_day').on(t.name, t.key, t.day),
    index('nudges_state').on(t.state),
  ],
)

/**
 * Nudge tracking (#146, nudges/tracking.ts): a row per owner day of each nudge its master lists in
 * `learns.outcomes`. `outcome` is set once, with the run's end; a run that never sent has `held`
 * instead. Names, days, hours, counts and seconds: never a nudge's text, a key or a room. Kept 400
 * days (`core.auditTrim`). Class `health` (habits, ADR-0020 rule 8).
 */
export const NUDGE_RESULTS = ['acted', 'snoozed', 'dismissed', 'ignored', 'dodged'] as const
export const NUDGE_HOLDS = ['quiet', 'budget', 'off', 'no-telegram'] as const

export const nudgeOutcomes = sqliteTable(
  'nudge_outcomes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** "<plugin>.<nudge>". */
    name: text('name').notNull(),
    portal: text('portal').notNull(),
    /** The owner's day, and its weekday from 1 (Monday) to 7 (Sunday). */
    day: text('day').notNull(),
    weekday: integer('weekday').notNull(),
    /** Its run's `nudges.id`; null while it was only held. */
    run: integer('run'),
    /** When its first step went, and that hour on the owner's clock; null when none went. */
    firstSentAt: text('first_sent_at'),
    hour: integer('hour'),
    steps: integer('steps').notNull().default(0),
    snoozes: integer('snoozes').notNull().default(0),
    outcome: text('outcome', { enum: NUDGE_RESULTS }),
    /** What resolved an acted or dismissed run: `event` or `button`. */
    resolvedBy: text('resolved_by', { enum: ['event', 'button'] }),
    /** Time to act: from the first send to the resolve, for an acted run that sent. */
    seconds: integer('seconds'),
    held: text('held', { enum: NUDGE_HOLDS }),
    /** When the lock action answered, and how long until the unlock's answer (0 until it did). */
    lockedAt: text('locked_at'),
    lockedSeconds: integer('locked_seconds'),
  },
  (t) => [
    uniqueIndex('nudge_outcomes_name_day').on(t.name, t.day),
    index('nudge_outcomes_day').on(t.day),
    index('nudge_outcomes_run').on(t.run),
  ],
)

/**
 * What Silas noticed by himself (ADR-0095): one row per thing, by its key, from the night it first
 * passed the bar (notices/find.ts). Ids, kinds, owner days and numbers only: its words are made
 * when it is read, so no habit's or reminder's name is here. A row stays when the thing no longer
 * holds (`gone`), so what the owner was told, and what they answered, is remembered.
 */
export const notices = sqliteTable(
  'notices',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    key: text('key').notNull(),
    /** One of NOTICE_KINDS (notices/find.ts). */
    kind: text('kind').notNull(),
    strength: text('strength', { enum: ['clear', 'strong'] }).notNull(),
    score: real('score').notNull(),
    /** The kind's numbers (`Facts`). */
    facts: text('facts', { mode: 'json' }).notNull(),
    /** The owner days it has held: the first night of this stretch, and the last. */
    first: text('first').notNull(),
    last: text('last').notNull(),
    /** The owner day it no longer held; null while it does. */
    gone: text('gone'),
    /** When the weekly report last told it. */
    toldAt: text('told_at'),
    /** The owner's answer, and when. */
    answer: text('answer', { enum: ['not-useful'] }),
    answeredAt: text('answered_at'),
    /** The proposal its fix was filed as, last. */
    proposal: integer('proposal'),
  },
  (t) => [uniqueIndex('notices_key').on(t.key)],
)

/**
 * The owner's findings about the app (#505): a line saved from the finding hotkey or Telegram,
 * with the hotkey's capture of the Silas Portals windows as a PNG in core's own blob folder
 * (`blobs\core\`, which every backup carries). Kept until the owner deletes one; written outside
 * the data home only by `cli findings export` to a folder the owner names (ADR-0013).
 */
export const FINDING_SOURCES = ['hotkey', 'telegram'] as const

export const findings = sqliteTable(
  'findings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 1 to 2000 characters, trimmed. */
    text: text('text').notNull(),
    source: text('source', { enum: FINDING_SOURCES }).notNull(),
    /** The capture's blob id (a PNG in `blobs\core\`); null when nothing was showing. */
    capture: text('capture'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('findings_created').on(t.createdAt)],
)

/**
 * The owner's answers to Silas's held calls (#515, coach/trust.ts): one row per distinct action a
 * Run or Cancel press answered, and an `offered` row when core filed a `may` proposal for it. The
 * action's name, the answer and the time: never an input, a label or a chat (ADR-0020). Kept 30
 * days (`core.auditTrim`). Class `general`.
 */
export const MAY_ANSWERS = ['ok', 'cancel', 'offered'] as const

export const mayAnswers = sqliteTable(
  'may_answers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    action: text('action').notNull(),
    answer: text('answer', { enum: MAY_ANSWERS }).notNull(),
    at: text('at').notNull(),
  },
  (t) => [index('may_answers_action_at').on(t.action, t.at), index('may_answers_at').on(t.at)],
)

/**
 * Silas's memory (#150, #151, memory/store.ts): facts kept long term, each filed under one portal
 * or `general`, until the owner forgets them. `confidence` is the stored one; how it ages and
 * whether a fact is stale are worked out on read, never stored. `proposal` is the #148 proposal
 * whose Approve saved it, and `finding` the stats finding's key (#154, #110); both null for the
 * owner's own. The class is per row (`sensitivity`); `secret` is never stored. A fact's text is
 * the owner's and never goes into a log.
 */
export const MEMORY_SOURCES = ['owner', 'chat', 'nudge-stats', 'weekly-review'] as const
export const MEMORY_CLASSES = ['general', 'health', 'finance', 'media'] as const

export const memoryFacts = sqliteTable(
  'memory_facts',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    /** One line, 1 to 300 characters. */
    text: text('text').notNull(),
    /** A plugin id, or `general`. */
    portal: text('portal').notNull(),
    source: text('source', { enum: MEMORY_SOURCES }).notNull(),
    /** From 0 to 1, as it was set or confirmed. */
    confidence: real('confidence').notNull(),
    sensitivity: text('sensitivity', { enum: MEMORY_CLASSES }).notNull(),
    createdAt: text('created_at').notNull(),
    lastConfirmedAt: text('last_confirmed_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    pinned: integer('pinned', { mode: 'boolean' }).notNull(),
    proposal: integer('proposal'),
    finding: text('finding'),
  },
  (t) => [index('memory_facts_portal').on(t.portal), index('memory_facts_pinned').on(t.pinned)],
)

/**
 * The shared timeline's numbers (#105, ADR-0086): one value per portal, metric, subject and owner
 * day, in the unit of the metric's catalog entry (`<portal>.<metric>` in its master's
 * `knows.data`). A copy, never the source of truth: a portal rewrites a day whole from its own
 * tables (timeline/timeline.ts). `subject` is '' or an id, never a name; no row holds text. Kept
 * as long as the database. `updated_at` is when core last wrote the row.
 */
export const timelineMetrics = sqliteTable(
  'timeline_metrics',
  {
    portal: text('portal').notNull(),
    /** The short name: `weight` for the entry `weight.weight`. */
    metric: text('metric').notNull(),
    subject: text('subject').notNull().default(''),
    /** The owner's day, YYYY-MM-DD, as the portal keys it. */
    day: text('day').notNull(),
    value: real('value').notNull(),
    unit: text('unit').$type<DataUnit>().notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.portal, t.metric, t.subject, t.day] }),
    index('timeline_metrics_portal_day').on(t.portal, t.day),
  ],
)

/**
 * The shared timeline's moments (#105, ADR-0086): one row per thing that happened, with a
 * UUIDv7 id made from `at` (so ids sort by when it happened), the owner's day it counts on and an
 * optional value in its entry's unit. Rows go 400 days after `at` (`core.auditTrim`).
 */
export const timelineEvents = sqliteTable(
  'timeline_events',
  {
    id: text('id').primaryKey(),
    portal: text('portal').notNull(),
    /** The short name: `logged` for the entry `weight.logged`. */
    kind: text('kind').notNull(),
    subject: text('subject').notNull().default(''),
    /** When it happened, UTC. */
    at: text('at').notNull(),
    day: text('day').notNull(),
    value: real('value'),
    unit: text('unit').$type<DataUnit>(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('timeline_events_portal_kind_day').on(t.portal, t.kind, t.day),
    index('timeline_events_portal_day').on(t.portal, t.day),
    index('timeline_events_at').on(t.at),
  ],
)
