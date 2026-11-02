import { ActionError, defineJob, definePlugin, implement } from '@widgetbutler/sdk'
import { ask, convert, echo, echoed, heartbeat } from '../contract.ts'
import { manifest } from '../manifest.ts'

const KG_PER_LB = 0.45359237

export default definePlugin({
  manifest,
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
  ],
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
})
