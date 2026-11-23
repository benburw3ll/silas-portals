// PC activity's public contract: what its widget and core see. No server code here, so the widget
// imports it too. Names are public: once released, renaming an action or event needs an alias.
// One action is a tool for Silas: `activity.summary`, today's minutes by group (#1083, the owner's
// yes in ADR-0036's status). Every other one but `activity.sample` is the owner's alone (`may:
// never` in the master, not automatable): other portals, automations and Silas reach none.
// Events carry ids and times only: never an executable name, a label or a window title.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** The app id for an executable the owner named in no app. */
export const OTHER = 'other'

export const MAX_LABEL_CHARS = 40
export const MAX_EXE_CHARS = 128
export const MAX_TITLE_CHARS = 300
export const MAX_EXES_PER_APP = 20
export const MAX_APPS = 200
export const MAX_GROUPS = 20

const Label = z.string().trim().min(1).max(MAX_LABEL_CHARS)

/** An executable's file name, no folder: what the shell reads from the foreground window. */
export const Exe = z
  .string()
  .min(1)
  .max(MAX_EXE_CHARS)
  .regex(/^[^\\/:*?"<>|\p{Cc}]+$/u, 'a file name, without a folder')

export const Group = z.object({ id: EventId, label: z.string() })
export const App = z.object({
  id: EventId,
  label: z.string(),
  groupId: EventId.nullable(),
  exes: z.array(z.string()),
})

export const Settings = z.object({
  paused: z.boolean(),
  titles: z.boolean(),
  idleAfterMinutes: z.int().min(1).max(120),
})

/** A count of rows and their oldest and newest times, never their values (decision 4). */
const Kept = z.object({
  count: z.int().min(0),
  oldest: z.iso.datetime().nullable(),
  newest: z.iso.datetime().nullable(),
})

const Owners = { tool: false, automatable: false } as const

export const today = defineAction({
  name: 'activity.today',
  label: "Today's PC time",
  description:
    "Today's minutes by the owner's app groups, the minutes in no group, and the app in front now, by its id and label. The widget's view.",
  input: z.object({}),
  output: z.object({
    day: z.iso.date(),
    groups: z.array(z.object({ id: EventId, label: z.string(), minutes: z.int().min(0) })),
    otherMinutes: z.int().min(0),
    current: z.object({ appId: EventId, label: z.string() }).nullable(),
    paused: z.boolean(),
  }),
  ...Owners,
})

/**
 * Silas's one read of the sense (#1083, the owner's yes in ADR-0036's status): today's minutes
 * by the owner's own groups, as labels and minutes. No app in front, no app ids, nothing outside
 * the groups but the other minutes.
 */
export const summary = defineAction({
  name: 'activity.summary',
  label: "Today's PC time by group",
  description:
    "Today's minutes on the PC by the owner's own app groups, the minutes in no group, and the total. For Silas: no apps and nothing about what is in front now.",
  input: z.object({}),
  output: z.object({
    day: z.iso.date(),
    groups: z.array(z.object({ label: z.string(), minutes: z.int().min(0) })),
    otherMinutes: z.int().min(0),
    totalMinutes: z.int().min(0),
  }),
  automatable: false,
})

export const listApps = defineAction({
  name: 'activity.apps',
  label: 'The app list',
  description:
    "The owner's named apps and groups, the settings, and what is kept by count and time. The widget's setup view.",
  input: z.object({}),
  output: z.object({
    apps: z.array(App),
    groups: z.array(Group),
    settings: Settings,
    kept: z.object({ spans: Kept, titles: Kept }),
  }),
  ...Owners,
})

export const saveApp = defineAction({
  name: 'activity.saveApp',
  label: 'Name an app',
  description:
    'Adds a named app, or changes one by its id: its label, its group or none, and the executable names it matches.',
  input: z.object({
    id: EventId.optional().describe('The app to change; none to add one.'),
    label: Label.describe('The name the owner knows it by.'),
    groupId: EventId.nullable().describe('Its group, or null for none.'),
    exes: z
      .array(Exe)
      .min(1)
      .max(MAX_EXES_PER_APP)
      .describe('The executable file names it matches, such as app-a.exe.'),
  }),
  output: z.object({ id: EventId }),
  mutates: true,
  ...Owners,
})

export const deleteApp = defineAction({
  name: 'activity.deleteApp',
  risk: 'delete',
  label: 'Remove an app',
  description:
    'Removes a named app; its executables count as other from then on. Spans already kept stay.',
  input: z.object({ id: EventId.describe('The app to remove.') }),
  output: z.object({ deleted: z.boolean() }),
  mutates: true,
  ...Owners,
})

export const saveGroup = defineAction({
  name: 'activity.saveGroup',
  label: 'Name a group',
  description: 'Adds a group of apps, such as a focus group, or renames one by its id.',
  input: z.object({
    id: EventId.optional().describe('The group to rename; none to add one.'),
    label: Label.describe('The name the owner knows it by.'),
  }),
  output: z.object({ id: EventId }),
  mutates: true,
  ...Owners,
})

export const deleteGroup = defineAction({
  name: 'activity.deleteGroup',
  risk: 'delete',
  label: 'Remove a group',
  description: 'Removes a group; its apps stay, in no group. Spans already kept stay.',
  input: z.object({ id: EventId.describe('The group to remove.') }),
  output: z.object({ deleted: z.boolean() }),
  mutates: true,
  ...Owners,
})

/** What core hands the portal from the shell's sample (decision 6): its value never leaves. */
export const Sample = z.strictObject({
  at: z.iso.datetime(),
  exe: Exe.optional(),
  locked: z.boolean().optional(),
  idleSeconds: z.int().min(0).max(10_000_000).optional(),
  title: z.string().max(MAX_TITLE_CHARS).optional(),
})

/** What the shell does next: read the foreground app, and its title too. */
export const Collect = z.object({ collect: z.boolean(), titles: z.boolean() })

export const sample = defineAction({
  name: 'activity.sample',
  label: 'Take a PC sample',
  description:
    'One sample from the shell, which core hands over: turns it into spans and events, and answers what the shell reads next. While collecting, the shell sends every change and a full sample a minute; a sample with no lock state comes only while it collects nothing.',
  input: Sample,
  output: Collect,
  mutates: true,
  internal: true,
})

export const setPaused = defineAction({
  name: 'activity.setPaused',
  label: 'Pause or resume',
  description:
    'Pauses or resumes PC activity: paused, the shell reads no app and nothing is stored or sent.',
  input: z.object({ paused: z.boolean().describe('True to pause, false to resume.') }),
  output: Settings,
  mutates: true,
  ...Owners,
})

export const setSettings = defineAction({
  name: 'activity.setSettings',
  label: 'Change the settings',
  description:
    'Switches window titles on or off (off deletes the titles kept), and sets the minutes without input that count as idle.',
  input: z.object({
    titles: z.boolean().optional().describe('Keep window titles for 24 hours.'),
    idleAfterMinutes: z
      .int()
      .min(1)
      .max(120)
      .optional()
      .describe('Minutes without input that count as idle.'),
  }),
  output: Settings,
  mutates: true,
  ...Owners,
})

export const forget = defineAction({
  name: 'activity.forget',
  risk: 'delete',
  label: 'Delete everything',
  description: 'Deletes every span and title kept; the app list, the groups and the settings stay.',
  input: z.object({}),
  output: z.object({ spans: z.int().min(0), titles: z.int().min(0) }),
  mutates: true,
  ...Owners,
})

const At = z.object({ at: z.iso.datetime() })

/** For the portal's own widget: when something changed. */
export const updated = defineEvent({
  topic: 'activity.updated',
  description: "Sent when today's PC time, the app in front or the settings change.",
  payload: At,
})

// Named events (ADR-0026): ids and times only.
export const unlocked = defineEvent({
  topic: 'activity.unlocked',
  description: 'Sent when the PC session is unlocked.',
  payload: At,
  retain: false,
})

export const locked = defineEvent({
  topic: 'activity.locked',
  description: 'Sent when the PC session is locked.',
  payload: At,
  retain: false,
})

export const idle = defineEvent({
  topic: 'activity.idle',
  description: 'Sent when the PC has had no input for the idle minutes the owner set.',
  payload: At,
  retain: false,
})

export const active = defineEvent({
  topic: 'activity.active',
  description: 'Sent when input comes back after the PC was idle.',
  payload: At,
  retain: false,
})

export const appChanged = defineEvent({
  topic: 'activity.appChanged',
  description:
    "Sent when another app comes to the front while the PC is in use: an id from the owner's app list, or other.",
  payload: z.object({ appId: EventId, at: z.iso.datetime() }),
  retain: false,
})
