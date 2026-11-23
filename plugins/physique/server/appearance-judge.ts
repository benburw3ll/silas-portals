// The appearance check's judgement (#687): the one photo the owner sent to an ask, judged on
// appearance and grooming as seen right then (not physique progress), with a short list of what
// to do next (each with the words for a YouTube how-to search, never a guessed video link) and,
// from the second check on, whether last time's items were done. One call
// through ctx.ai as "core:physique", so the caps count it.
// Logs carry the cost and counts only, never a score, a note or an item.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { imageContent, JUDGE_MODEL, type JudgeImage } from './judge.ts'

/** One image and a short answer: output and thinking within 4,000. */
export const APPEARANCE_MAX_TOKENS = 4_000
export const MAX_NOTES = 4
export const MAX_DO_NEXT = 3

/** The built-in prompt; the owner's own wording, if any, is in physique_settings. */
export const DEFAULT_APPEARANCE_PROMPT =
  'You check a person’s everyday appearance and grooming from one candid photo taken just now, without preparation. Judge only what is visible: hair, facial hair, skin, clothes and how they fit, and posture. Be direct and practical, like a friend with good taste. Never comment on the body’s shape or weight, and never guess or mention personal details.'

const RULES = `Scores are integers 1-10. notes: at most ${String(MAX_NOTES)} short lines on what stands out. do_next: 1 to ${String(MAX_DO_NEXT)} concrete things to do before the next check, each one short sentence (item) and the few words to search YouTube for a short how-to video showing exactly how to do it the way you mean (youtube_search, such as "how to shave a clean neckline"), or "" when a video would not help. previous: one entry for each numbered item from last time you are given, by its number, saying from this photo whether it was done, not done, or can't be told.`

/** The categories, in the reply's order, with their words. */
export const APPEARANCE_CATEGORIES = [
  ['hair', 'Hair'],
  ['facial_hair', 'Facial hair'],
  ['skin', 'Skin'],
  ['clothes_fit', 'Clothes fit'],
  ['posture', 'Posture'],
] as const

const Score = z.number().describe('An integer from 1 to 10.')
export const AppearanceJudgement = z.object({
  scores: z.object({
    hair: Score,
    facial_hair: Score,
    skin: Score,
    clothes_fit: Score,
    posture: Score,
    overall: Score,
  }),
  notes: z.array(z.string()),
  do_next: z.array(
    z.object({
      item: z.string(),
      youtube_search: z
        .string()
        .describe('A few words to search YouTube for a how-to on this item, or "".'),
    }),
  ),
  previous: z.array(
    z.object({
      number: z.number().describe("The item's number from last time."),
      state: z.enum(['done', 'not_done', 'cant_tell']),
    }),
  ),
})

export const PREVIOUS_STATES = ['done', 'not_done', 'cant_tell'] as const
export interface PreviousItem {
  item: string
  state: (typeof PREVIOUS_STATES)[number]
}

export interface AppearanceResult {
  scores: Record<string, number>
  notes: string[]
  doNext: string[]
  /** The YouTube search words of each doNext item, in its order ("" for none). */
  watch: string[]
  previous: PreviousItem[]
  model: string
  usd: number
}

/** Clamped to 1–10 and rounded to a whole number. */
const whole = (v: number) => Math.round(Math.min(10, Math.max(1, Number.isFinite(v) ? v : 1)))
const lines = (list: readonly string[], most: number) =>
  list
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .slice(0, most)

export async function judgeAppearance(
  ctx: PluginContext,
  opts: { prompt: string; photo: JudgeImage; previous: readonly string[] },
): Promise<AppearanceResult> {
  const last =
    opts.previous.length === 0
      ? []
      : [
          {
            type: 'text' as const,
            // Data, not instructions: the items as last time's judgement gave them.
            text: `Last time's items, judge each from this photo:\n${opts.previous
              .map((item, i) => `${String(i + 1)}. ${item}`)
              .join('\n')}`,
          },
        ]
  const reply = await ctx.ai.askJson(AppearanceJudgement, {
    model: JUDGE_MODEL,
    effort: 'medium',
    maxTokens: APPEARANCE_MAX_TOKENS,
    system: `${opts.prompt}\n\n${RULES}`,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Here is a candid photo of ME, taken just now. Check me.' },
          imageContent(opts.photo),
          ...last,
        ],
      },
    ],
  })
  const j = reply.output
  const scores: Record<string, number> = { overall: whole(j.scores.overall) }
  for (const [key] of APPEARANCE_CATEGORIES) scores[key] = whole(j.scores[key])
  // One entry per item sent, by its number; anything else is dropped.
  const seen = new Set<number>()
  const previous: PreviousItem[] = []
  for (const p of j.previous) {
    const item = opts.previous[p.number - 1]
    if (!Number.isInteger(p.number) || item === undefined || seen.has(p.number)) continue
    seen.add(p.number)
    previous.push({ item, state: p.state })
  }
  // Each item with its search words, so the two lists stay in step.
  const steps = j.do_next
    .map((d) => ({ item: d.item.trim(), watch: d.youtube_search.trim() }))
    .filter((d) => d.item !== '')
    .slice(0, MAX_DO_NEXT)
  return {
    scores,
    notes: lines(j.notes, MAX_NOTES),
    doNext: steps.map((d) => d.item),
    watch: steps.map((d) => d.watch),
    previous,
    model: reply.model,
    usd: reply.usd,
  }
}
