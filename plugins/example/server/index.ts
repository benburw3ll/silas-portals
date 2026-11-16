import { ActionError, defineCommand, defineJob, definePlugin, implement, READY } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import {
  addNote,
  ask,
  convert,
  echo,
  echoed,
  fakeCue,
  fakeLock,
  fakeUnlock,
  heartbeat,
  listNotes,
  nudge,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { knows } from './daily.ts'
import { reminder } from './alerts.ts'
import { glance } from './glance.ts'
import { recordLight } from './lights.ts'
import { notes } from './schema.ts'

const KG_PER_LB = 0.45359237

export default definePlugin({
  manifest,
  knows,
  // Its state (#206): nothing to connect, so always ready. A portal with an account reports
  // needs-setup with the step, or failing with the cause, from what it stored.
  status: () => READY,
  glance,
  actions: [
    implement(echo, ({ text, times }, ctx) => {
      if (text.trim() === '') throw new ActionError('blank_text', 'The text is only whitespace.')
      const out = Array.from({ length: times }, () => text).join(' ')
      ctx.emit(echoed, { length: out.length, at: ctx.now().toISOString() })
      return { text: out }
    }),
    implement(convert, ({ value, from, to }) => {
      const kg = from === 'kg' ? value : value * KG_PER_LB
      return { value: to === 'kg' ? kg : kg / KG_PER_LB, unit: to }
    }),
    implement(ask, async ({ question }, ctx) => {
      const reply = await ctx.ai.ask({
        model: 'claude-haiku-5-5',
        system: 'Answer in one or two short sentences.',
        messages: [{ role: 'user', content: question }],
        maxTokens: 1024,
        effort: 'low',
      })
      return { answer: reply.text, usd: reply.usd }
    }),
    implement(addNote, async ({ text }, ctx) => {
      const [row] = await ctx.db
        .insert(notes)
        .values({ text, createdAt: ctx.now().toISOString() })
        .returning({ id: notes.id })
      if (row === undefined) throw new Error('the insert returned no row')
      return row
    }),
    implement(listNotes, async ({ limit }, ctx) => ({
      notes: await ctx.db.select().from(notes).orderBy(desc(notes.id)).limit(limit),
    })),
    implement(nudge, async ({ key, done }, ctx) => {
      if (done) return { status: (await ctx.alerts.resolve(reminder, key)) ? 'resolved' : 'none' }
      const status = await ctx.alerts.raise(reminder, key, {
        text: `🔔 **Reminder** "${key}"`,
        buttons: [
          [
            { text: 'Snooze', id: 'snooze' },
            { text: 'Done', id: 'done' },
          ],
        ],
      })
      return { status }
    }),
    implement(fakeCue, (input) => {
      recordLight('cue', input)
      return { cued: true }
    }),
    implement(fakeLock, (input) => {
      recordLight('lock', input)
      return { locked: true }
    }),
    implement(fakeUnlock, (input) => {
      recordLight('unlock', input)
      return { released: true }
    }),
  ],
  alerts: [reminder],
  events: [echoed, heartbeat],
  jobs: [
    defineJob({
      name: 'example.heartbeat',
      description: 'Emits a heartbeat event every 10 minutes.',
      schedule: '*/10 * * * *',
      catchUp: false,
      run: (ctx) => {
        ctx.emit(heartbeat, { at: ctx.now().toISOString() })
      },
    }),
  ],
  commands: [
    // A Telegram command (ADR-0014): "/echo <text>", its button, and the plain message "ping",
    // which it claims from the assistant, so answering it costs no AI.
    defineCommand({
      command: 'echo',
      description: 'Repeats what you send it.',
      run: (arg) =>
        arg.trim() === ''
          ? { text: 'Usage: /echo <text>' }
          : { text: `**Echo:** ${arg}`, buttons: [[{ text: 'Ping', command: '/echo ping' }]] },
      claim: (text) => (text.toLowerCase() === 'ping' ? 'pong' : null),
    }),
  ],
  migrations: new URL('../migrations/', import.meta.url),
})
