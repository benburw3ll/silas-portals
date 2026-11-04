// What Gratitude asks Claude: three prompts a day, and a reflection. v0.1's prompts had the
// owner's background written into them; these are neutral (AGENTS.md hard rule 2), and anything
// personal comes from the profile's "about me" text (aboutOwner). The reflection reads a bounded
// summary (journal.ts), not the whole history.
import type { AiRequest } from '@widgetbutler/sdk'
import { z } from 'zod'
import { lineOf, REFLECTION_BUDGET, type ReflectionInput } from './journal.ts'

/** v0.1's model and effort for these JSON tasks; small token limits keep the reservations low. */
const MODEL = 'claude-sonnet-5-5'

export const PromptsReply = z.object({ prompts: z.array(z.string()) })

/** Structured outputs need every field, so "note" is a string that may be empty. */
export const ReflectionReply = z.object({
  headline: z.string(),
  going_for_you: z.array(z.string()),
  patterns_to_be_proud_of: z.array(z.string()),
  suggestions: z.array(z.string()),
  note: z.string(),
})

export const PROMPTS_SYSTEM = `You write prompts for a daily gratitude journal that helps its writer see their own worth. Reply with JSON only: {"prompts":["...","...","..."]}.
Exactly 3 prompts, each under 45 characters, written as a plain sentence fragment the writer completes (not a question, no question mark), ending with the single character "…". No emojis.
Center the prompts on self-worth: the writer's own strengths and qualities, resilience (times they kept going or got through something hard), progress and growth, people who showed up or stayed, ways they helped or were kind to someone, boundaries they kept, things they did well, effort they are proud of, support they received, choices that took courage. At least one of the 3 must be about the writer themselves (a quality, an effort, or a win). Pick 3 different themes.
Tone: gentle, affirming, plain and practical, everyday language. Never ask them to revisit painful events or people who hurt them, never use guilt or "should" framing, no clinical or therapy language, no whimsy, no sensory themes (scents, sounds, textures, tastes, colors), no nature imagery, no poetic phrasing.
Good examples: "A strength that got you through this week…", "Something you handled better than before…", "Someone who showed up for you…", "A way you were kind to someone…", "Effort you put in that you're proud of…", "A quality people appreciate in you…", "A hard day you made it through…", "A boundary you kept for yourself…".
Do not repeat or closely paraphrase any of the recent prompts. If you are told about the writer, let it gently shape the themes without naming it.`

export function promptsRequest(day: string, recent: readonly string[]): AiRequest {
  return {
    model: MODEL,
    effort: 'low',
    maxTokens: 1_000,
    system: PROMPTS_SYSTEM,
    aboutOwner: true,
    messages: [
      {
        role: 'user',
        content: `Today is ${day}. Recent prompts to avoid:\n${recent.map((p) => `- ${p}`).join('\n')}`,
      },
    ],
  }
}

export const REFLECTION_SYSTEM = `You help someone reflect on their own gratitude journal. Reply with JSON only:
{"headline":"one warm sentence","going_for_you":["..."],"patterns_to_be_proud_of":["..."],"suggestions":["..."],"note":""}
Each list has 3-5 short items (one or two sentences each).
- going_for_you: strengths and good things in their life, grounded ONLY in what they actually wrote; be specific and quote or paraphrase their entries.
- patterns_to_be_proud_of: recurring patterns they may not notice (e.g. they keep showing up for others, keep boundaries, keep going), framed affirmingly, each with evidence from their entries.
- suggestions: gentle, practical, small next steps that build on those strengths.
Tone: warm, honest, plain everyday language, speak to them as "you". Not clinical: no diagnosing, no therapy jargon. No guilt or "should". Never invent facts beyond the entries. Never bring up or speculate about people who hurt them or past painful events.
You get counts over the whole journal, your previous reflection (the long view so far) and the newest entries. Keep the long view in mind and ground what you say in the entries.
If there are fewer than about 5 entries in all, set "note" to a kind line saying this will get richer as they keep writing, and still reflect honestly on what is there without overstating patterns. Otherwise leave "note" empty.`

export function reflectionRequest(
  input: ReflectionInput,
  previous: { date: string; reflection: unknown } | null,
): AiRequest {
  const s = input.stats
  const since = s.since === null ? '' : `, writing since ${s.since}`
  const prior =
    previous === null
      ? 'None yet.'
      : `From ${previous.date}: ${JSON.stringify(previous.reflection).slice(0, REFLECTION_BUDGET.previousChars)}`
  const shown =
    input.entries.length === input.total
      ? `All ${String(input.total)} entries`
      : `The newest ${String(input.entries.length)} of ${String(input.total)} entries`
  return {
    model: MODEL,
    effort: 'low',
    maxTokens: 3_000,
    system: REFLECTION_SYSTEM,
    aboutOwner: true,
    messages: [
      {
        role: 'user',
        content: [
          `The journal so far: ${String(s.days)} days, ${String(s.entries)} entries, ${String(s.full)} full days, a ${String(s.streak)}-day streak${since}.`,
          `Your previous reflection: ${prior}`,
          `${shown}:`,
          ...input.entries.map(lineOf),
        ].join('\n'),
      },
    ],
  }
}
