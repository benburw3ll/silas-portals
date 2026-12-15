// Core's own entries in the data catalog (#106, ADR-0020 rule 8): one per table core defines in
// this folder, in the shape a portal's `knows.data` has. A test fails when a table has none or an
// entry names no table (apps/core/test/data-catalog.test.ts). Data only: not a drizzle schema.
import type { DataEntry } from '@silas/sdk'

/**
 * One of core's entries. `perRow`: each row carries its own class (a fact's `sensitivity`, a
 * daily line's `class`); `class` is then the most sensitive a row may carry. `readBy` names
 * Silas's own tools (`assistant.*`) that return the data, where one does.
 */
export interface CoreDataEntry extends DataEntry {
  perRow?: true
}

/**
 * Chat lines hold whatever the owner said, so they are `health`, the most sensitive class a line
 * of text holds today. So are the tables that keep the owner's words or a held call's input.
 */
export const CORE_DATA: readonly CoreDataEntry[] = [
  {
    name: 'settings',
    kind: 'table',
    about:
      "Small settings per portal and core: the owner's profile, about me, rules, wants, switches",
    granularity: 'latest',
    class: 'health',
    readBy: [],
  },
  {
    name: 'secrets',
    kind: 'table',
    about: 'Keys, tokens and passwords, encrypted with the master key (ADR-0004)',
    granularity: 'latest',
    class: 'secret',
    readBy: [],
  },
  {
    name: 'tokens',
    kind: 'table',
    about: 'API tokens by holder and scopes, as a SHA-256 hash only',
    granularity: 'latest',
    class: 'general',
    readBy: [],
  },
  {
    name: 'pairing_codes',
    kind: 'table',
    about: 'One-time codes that pair a screen, as a SHA-256 hash only (#75)',
    granularity: 'latest',
    class: 'general',
    readBy: [],
  },
  {
    name: 'jobs',
    kind: 'table',
    about: "Each scheduled job's last run: when, how long, its status and masked error",
    granularity: 'latest',
    class: 'general',
    readBy: [],
  },
  {
    name: 'ai_usage',
    kind: 'table',
    about: 'Every Claude call core made: caller, model, token counts and cost, never content',
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'assistant_messages',
    kind: 'table',
    about: "Chat memory: the last few questions and answers of each chat, in the owner's words",
    granularity: 'moment',
    class: 'health',
    readBy: [],
  },
  {
    name: 'assistant_turns',
    kind: 'table',
    about: 'Every Silas turn: what the owner said, the answer as sent and what ran (ADR-0065)',
    granularity: 'moment',
    class: 'health',
    readBy: [],
  },
  {
    name: 'assistant_marks',
    kind: 'table',
    about: 'Turns that look wrong, marked by code with a kind and a code-made word',
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'alerts',
    kind: 'table',
    about: 'Where each alert stands by name and key: open, answered or resolved',
    granularity: 'latest',
    class: 'general',
    readBy: [],
  },
  {
    name: 'confirms',
    kind: 'table',
    about: "Questions waiting for the owner's press, with the held calls' input",
    granularity: 'moment',
    class: 'health',
    readBy: [],
  },
  {
    name: 'telegram_updates',
    kind: 'table',
    about: "Telegram updates core took in and how far each got, the owner's words until done",
    granularity: 'moment',
    class: 'health',
    readBy: [],
  },
  {
    name: 'daily_summary',
    kind: 'table',
    about: "One row per owner day with each portal's daily line and its class",
    granularity: 'day',
    class: 'finance',
    perRow: true,
    readBy: [],
  },
  {
    name: 'call_audit',
    kind: 'table',
    about: 'Calls a portal or an automation made to another portal: names and outcomes only',
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'automations',
    kind: 'table',
    about: "Automations: trigger, conditions and actions, the owner's switch and params",
    granularity: 'latest',
    class: 'general',
    readBy: ['assistant.automations'],
  },
  {
    name: 'automation_runs',
    kind: 'table',
    about: "The automations' run log: trigger, outcome and each action's result, no payload",
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'automation_waits',
    kind: 'table',
    about: 'Automation runs parked at a wait: ids, steps and times only',
    granularity: 'latest',
    class: 'general',
    readBy: [],
  },
  {
    name: 'proposals',
    kind: 'table',
    about: "Changes Silas or a portal suggests, waiting for the owner's Approve",
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'proposal_events',
    kind: 'table',
    about: "Each proposal's audit trail: what happened, where and when",
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'nudges',
    kind: 'table',
    about: 'Each nudge started on an owner day: its ladder step, lock and how it ended',
    granularity: 'day',
    class: 'health',
    readBy: [],
  },
  {
    name: 'nudge_outcomes',
    kind: 'table',
    about: 'How each tracked nudge went per owner day: outcome, hour, steps and seconds',
    granularity: 'day',
    class: 'health',
    readBy: ['assistant.nudgeStats'],
  },
  {
    name: 'notices',
    kind: 'table',
    about: 'What Silas noticed by himself: ids, kinds and numbers, and what the owner answered',
    granularity: 'latest',
    class: 'health',
    perRow: true,
    readBy: ['assistant.noticed'],
  },
  {
    name: 'findings',
    kind: 'table',
    about: "The owner's findings about the app, each with a capture of its windows",
    granularity: 'moment',
    class: 'media',
    readBy: [],
  },
  {
    name: 'may_answers',
    kind: 'table',
    about: "The owner's Run or Cancel on Silas's held calls, by action name",
    granularity: 'moment',
    class: 'general',
    readBy: [],
  },
  {
    name: 'memory_facts',
    kind: 'table',
    about: "Silas's long-term memory: facts filed under a portal or general, each with its class",
    granularity: 'moment',
    class: 'media',
    perRow: true,
    readBy: ['assistant.memory'],
  },
  // A timeline row's class is its catalog entry's (#105, ADR-0086): every class a portal may
  // declare, so the most sensitive a row may carry is media. Silas's query tools (#107) read them,
  // each row gated by its entry's class.
  {
    name: 'timeline_metrics',
    kind: 'table',
    about: "Each portal's numbers per owner day, by metric and subject id: numbers only",
    granularity: 'day',
    class: 'media',
    perRow: true,
    readBy: ['assistant.timeline', 'assistant.trend', 'assistant.compare', 'assistant.correlate'],
  },
  {
    name: 'timeline_events',
    kind: 'table',
    about: "Each portal's moments: kind, subject id, time and an optional number, kept 400 days",
    granularity: 'moment',
    class: 'media',
    perRow: true,
    readBy: ['assistant.timeline', 'assistant.trend', 'assistant.compare', 'assistant.correlate'],
  },
]
