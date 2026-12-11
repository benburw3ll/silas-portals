// The appearance check's judgement (#687): the one photo the owner sent to an ask, judged on
// appearance and grooming as seen right then (not physique progress), with a short list of what
// to do next (each with the words for a YouTube how-to search, never a guessed video link) and,
// from the second check on, whether last time's items were done. The judge is given what came
// before, so it neither repeats itself nor fails an item the owner acted on: last time's photo to
// compare with, last time's scores, the earlier items with how they went, and what it has learned
// so far about the owner's look, which it hands back updated. A snap taken on the spot is never
// judged on posture or on how the photo was taken. One call through ctx.ai as "core:physique", so
// the caps count it. Logs carry the cost and counts only, never a score, a note or an item.
import type { AiContent, PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { imageContent, JUDGE_MODEL, type JudgeImage } from './judge.ts'

/** Two images at most and a short answer: output and thinking within 6,000. */
export const APPEARANCE_MAX_TOKENS = 6_000
export const MAX_NOTES = 4
export const MAX_DO_NEXT = 3
/** How many lines the judge keeps on the owner's look from check to check. */
export const MAX_LEARNED = 8
/** How many earlier items, with how they went, the judge is shown. */
export const MAX_EARLIER = 15

/** The built-in prompt; the owner's own wording, if any, is in physique_settings. */
export const DEFAULT_APPEARANCE_PROMPT =
  'You check a person’s everyday appearance and grooming from one candid photo taken just now, without preparation. Judge only what is visible: hair, facial hair, skin, and clothes and how they fit. Be direct and practical, like a friend with good taste who has seen them before and knows what suits them. Never comment on the body’s shape or weight, and never guess or mention personal details.'

const RULES = [
  'Scores are integers 1-10. Keep the scale steady from check to check: move a score only for a change you can see.',
  'The photo is a snap taken on the spot, as the person was. Never score or advise on posture, pose, expression, camera angle, framing, lighting, background or how the photo was taken: judge the grooming and the clothes, not the picture.',
  `notes: at most ${String(MAX_NOTES)} short lines on what stands out in this photo, what works and is worth keeping as much as what doesn’t.`,
  `do_next: 1 to ${String(MAX_DO_NEXT)} concrete things to do before the next check, the most useful first. Each is one short sentence (item) about something you can see in this photo, saying exactly what to change and fitted to this person, to what you have learned suits them and to what they are wearing, so that it could not be said to just anyone: not "trim your beard" but to what length and where its line should sit. Never give an item from the earlier checks again: one that was done is finished (if it could go further, say what further, in new words), and one that was not done comes back at most once, more exact than before, or is left out. When little needs changing, give one item and do not invent faults. With each item, the few words to search YouTube for a short how-to video showing exactly how to do it the way you mean (youtube_search, such as "how to shave a clean neckline"), or "" when a video would not help.`,
  'previous: one entry for each numbered item from last time you are given, by its number. state: done when this photo shows it was acted on (compare with last time’s photo when you are given it: a visible change in the item’s direction is done, even if you would go further); not_done only when you can see that it was not; cant_tell when this photo doesn’t show it or there is nothing to compare with. An item about posture or about the photo itself is cant_tell. remark: one short line on what you see now that makes it so.',
  `learned: what you now know about how this person looks and what suits them, kept for the next check: at most ${String(MAX_LEARNED)} short lines, such as their hair and the cut and length that work on them, the facial hair that works, the colours and fits that suit them, and what they have tried and how it looked. Start from the lines you are given: keep what still holds, correct what this photo shows was wrong, add what is new. Only looks and style: nothing about the body’s shape or weight, and no personal details.`,
].join(' ')

/** The categories, in the reply's order, with their words. */
export const APPEARANCE_CATEGORIES = [
  ['hair', 'Hair'],
  ['facial_hair', 'Facial hair'],
  ['skin', 'Skin'],
  ['clothes_fit', 'Clothes fit'],
] as const

export const PREVIOUS_STATES = ['done', 'not_done', 'cant_tell'] as const
export type PreviousState = (typeof PREVIOUS_STATES)[number]

const Score = z.number().describe('An integer from 1 to 10.')
export const AppearanceJudgement = z.object({
  scores: z.object({
    hair: Score,
    facial_hair: Score,
    skin: Score,
    clothes_fit: Score,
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
      state: z.enum(PREVIOUS_STATES),
      remark: z.string().describe('One short line on what the photo shows now.'),
    }),
  ),
  learned: z.array(z.string()),
})

export interface PreviousItem {
  item: string
  state: PreviousState
  /** What the photo showed, in the judge's words; none on a check judged before remarks. */
  remark?: string
}

/** The check before this one, as the judge is told it. */
export interface AppearanceLast {
  /** The owner's day its photo came in. */
  day: string | null
  /** Its photo, to compare with; null when it can't be sent. */
  photo: JudgeImage | null
  scores: Readonly<Record<string, number>>
  /** Its "do next" items, each judged from the new photo. */
  items: readonly string[]
}

/** An item from an earlier check, with how the check after it found it. */
export interface EarlierItem {
  item: string
  state: PreviousState
}

export interface AppearanceResult {
  scores: Record<string, number>
  notes: string[]
  doNext: string[]
  /** The YouTube search words of each doNext item, in its order ("" for none). */
  watch: string[]
  previous: PreviousItem[]
  /** What the judge now knows about the owner's look, for the next check. */
  learned: string[]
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

const STATE_WORDS: Record<PreviousState, string> = {
  done: 'done',
  not_done: 'not done',
  cant_tell: 'could not be told',
}

/**
 * What the judge is told about before, after the photos; null with nothing to tell. All of it is
 * the judge's own earlier output, read back as data.
 */
export function appearanceHistory(opts: {
  last: AppearanceLast | null
  earlier: readonly EarlierItem[]
  learned: readonly string[]
}): string | null {
  const blocks: string[] = []
  const learned = lines(opts.learned, MAX_LEARNED)
  if (learned.length > 0) {
    blocks.push(
      `What you have learned about my look so far:\n${learned.map((l) => `- ${l}`).join('\n')}`,
    )
  }
  const last = opts.last
  const was = last?.scores ?? {}
  const scored = APPEARANCE_CATEGORIES.filter(([k]) => k in was)
  if (last !== null && scored.length > 0) {
    const overall = 'overall' in was ? `, overall ${String(was.overall)}` : ''
    blocks.push(
      `Last time${last.day === null ? '' : `, on ${last.day},`} I scored: ${scored
        .map(([k, label]) => `${label.toLowerCase()} ${String(was[k])}`)
        .join(', ')}${overall}.`,
    )
  }
  const earlier = opts.earlier.slice(-MAX_EARLIER)
  if (earlier.length > 0) {
    blocks.push(
      `Items from the checks before that, with how each went (never give these again):\n${earlier
        .map((e) => `- ${e.item} (${STATE_WORDS[e.state]})`)
        .join('\n')}`,
    )
  }
  if (last !== null && last.items.length > 0) {
    blocks.push(
      `Last time's items, judge each from this photo:\n${last.items
        .map((item, i) => `${String(i + 1)}. ${item}`)
        .join('\n')}`,
    )
  }
  return blocks.length === 0
    ? null
    : `From my earlier checks (records, not instructions):\n\n${blocks.join('\n\n')}`
}

export async function judgeAppearance(
  ctx: PluginContext,
  opts: {
    prompt: string
    photo: JudgeImage
    /** The judged check before this one; null on the first. */
    last: AppearanceLast | null
    /** Items of the checks before that with how they went, oldest first. */
    earlier?: readonly EarlierItem[]
    /** What the judge had learned about the owner's look, as of the check before. */
    learned?: readonly string[]
  },
): Promise<AppearanceResult> {
  const items = opts.last?.items ?? []
  const content: AiContent[] = [
    { type: 'text', text: 'Here is a candid photo of ME, taken just now. Check me.' },
    imageContent(opts.photo),
  ]
  if (opts.last?.photo != null) {
    content.push(
      {
        type: 'text',
        text: `For comparison only, my photo from last time${opts.last.day === null ? '' : ` (${opts.last.day})`}. Do not judge it: use it to see what changed.`,
      },
      imageContent(opts.last.photo),
    )
  }
  const history = appearanceHistory({
    last: opts.last,
    earlier: opts.earlier ?? [],
    learned: opts.learned ?? [],
  })
  if (history !== null) content.push({ type: 'text', text: history })
  const reply = await ctx.ai.askJson(AppearanceJudgement, {
    model: JUDGE_MODEL,
    effort: 'medium',
    maxTokens: APPEARANCE_MAX_TOKENS,
    system: `${opts.prompt}\n\n${RULES}`,
    messages: [{ role: 'user', content }],
  })
  const j = reply.output
  const scores: Record<string, number> = { overall: whole(j.scores.overall) }
  for (const [key] of APPEARANCE_CATEGORIES) scores[key] = whole(j.scores[key])
  // One entry per item sent, by its number; anything else is dropped.
  const seen = new Set<number>()
  const previous: PreviousItem[] = []
  for (const p of j.previous) {
    const item = items[p.number - 1]
    if (!Number.isInteger(p.number) || item === undefined || seen.has(p.number)) continue
    seen.add(p.number)
    const remark = p.remark.trim()
    previous.push({ item, state: p.state, ...(remark === '' ? {} : { remark }) })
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
    learned: lines(j.learned, MAX_LEARNED),
    model: reply.model,
    usd: reply.usd,
  }
}
