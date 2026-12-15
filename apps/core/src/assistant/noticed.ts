// Silas tells what he noticed (ADR-0095, #1482): one read of core's over what the nightly look
// keeps, so a report in a chat is what the owner doesn't know yet, not every portal's numbers. It
// reads only what may reach the AI and the turn's door (#112), and leaves out what the owner
// called not useful and the kinds that rest. It files nothing and changes nothing.
//
// Logs hold counts, never a notice's words.
import { defineAction, implement, type ActionImpl } from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import type { Notices } from '../notices/service.ts'
import { NOTICED_ACTION } from './prompt.ts'

/** The most notices one read answers, the most useful first. */
const MAX_READ = 8

const noticedAction = defineAction({
  name: NOTICED_ACTION,
  label: 'Read what Silas noticed',
  description:
    'What you noticed by yourself in the data of all portals, checked against chance by core: ' +
    'things that go together, habits that stopped, goals met less, reminders that do not work. ' +
    'For a report, "how am I doing" or "what have you noticed". The most useful first; each with ' +
    'its evidence and, for some, the one change that would help, which only the owner can make. ' +
    'Empty when nothing stands out; `missing` then says what more days would let you compare.',
  input: z.object({}),
  output: z.object({
    notices: z.array(
      z.object({
        found: z.string(),
        evidence: z.string(),
        /** "strong" is surer than "clear". */
        strength: z.enum(['clear', 'strong']),
        /** The owner day it was first found. */
        since: z.string(),
        /** Whether a weekly report already told it. */
        told: z.boolean(),
        change: z.string().optional(),
      }),
    ),
    missing: z.string().optional(),
  }),
})

export interface NoticedReads {
  notices: Pick<Notices, 'tellable' | 'missing'>
  log: Logger
}

export function noticedTool({ notices, log }: NoticedReads): ActionImpl {
  return implement(noticedAction, async () => {
    const all = await notices.tellable()
    const missing = all.length > 0 ? null : await notices.missing()
    log.info({ notices: all.length }, 'read back what was noticed')
    return {
      notices: all.slice(0, MAX_READ).map((n) => ({
        found: n.text,
        evidence: n.evidence,
        strength: n.strength,
        since: n.first,
        told: n.toldAt !== null,
        ...(n.fix === null
          ? {}
          : { change: `${n.fix.title}: the owner does it, in the hub or under a weekly report` }),
      })),
      ...(missing === null ? {} : { missing }),
    }
  })
}
