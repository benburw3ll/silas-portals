// "Judge me" (v0.1's physique-ai.ps1): the check-in's photos, and with Compare on the newest
// inspiration images, sent to Claude through ctx.ai, which prices and caps the call as
// "core:physique", on the owner's own press. If Claude declines
// with the references, it is asked again without them, and the result says so, as in v0.1.
import { ActionError, type AiContent, type AiImageType, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { CATEGORIES, type PhotoSideT } from '../contract.ts'
import { viewOf } from './sides.ts'

/** Sonnet 5.5 at effort medium, as v0.1's vision task; output and thinking within 8,000. */
export const JUDGE_MODEL = 'claude-sonnet-5-5'
export const JUDGE_MAX_TOKENS = 8_000

/** The API takes images up to 5 MB once base64-encoded: 3.75 MB of bytes. */
export const MAX_SENT_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4)

/** v0.1's reply rules, without the JSON shape (structured output gives that). */
const RULES =
  'Scores are integers 1-10. Each list item is one or two short sentences. If a body part is not visible, score it from what you can see and say so in physique_notes. Leave vs_inspiration empty unless reference images are provided.'

/** With earlier scores or a weekly read to compare against (#942). */
const HISTORY =
  'Earlier scores and the newest weekly read of my progress photos are given for comparison. Keep the scale steady: move a score only for a change you can see. Make the first physique_notes item what changed since then.'

/** v0.1's words for a judgement against references. */
const REFS =
  "The reference images show the target look. Compare the user to them: what's similar, the biggest gaps, and what to change in training, grooming, and style to get closer. Put this comparison in vs_inspiration (3-6 items)."

const Score = z.number().describe('An integer from 1 to 10.')
export const Judgement = z.object({
  scores: z.object({
    shoulders_arms: Score,
    chest: Score,
    back_width: Score,
    midsection: Score,
    grooming: Score,
    overall: Score,
  }),
  physique_notes: z.array(z.string()),
  grooming: z.array(z.string()),
  fashion: z.array(z.string()),
  priorities: z.array(z.string()),
  vs_inspiration: z.array(z.string()),
})
type Judgement = z.infer<typeof Judgement>

export interface JudgeImage {
  type: AiImageType
  data: Uint8Array
  /** Which way a check-in photo faces, when it is labelled. */
  side?: PhotoSideT | null
}
export interface JudgeReference extends JudgeImage {
  label: string
  note: string
}

const KEYS: Record<(typeof CATEGORIES)[number], keyof Judgement['scores']> = {
  'Shoulders/arms': 'shoulders_arms',
  Chest: 'chest',
  'Back width': 'back_width',
  Midsection: 'midsection',
  Grooming: 'grooming',
  Overall: 'overall',
}

/** v0.1's [math]::Round(clamp(v, 0, 10), 1): halves to even. */
function score(v: number): number {
  const scaled = Math.min(10, Math.max(0, v)) * 10
  const floor = Math.floor(scaled)
  const diff = scaled - floor
  const whole = diff > 0.5 ? floor + 1 : diff < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1
  return whole / 10
}

/** An image for the call, refused over the API's 5 MB once base64-encoded. */
export const imageContent = (i: JudgeImage): AiContent => {
  if (i.data.length > MAX_SENT_BYTES) {
    throw new ActionError(
      'photo_too_large',
      'A photo is too large to send to Claude. Add it again, so the widget can make a smaller copy.',
      422,
    )
  }
  return { type: 'image', mediaType: i.type, data: Buffer.from(i.data).toString('base64') }
}

/**
 * A check-in's photos for a call, in the order given: a photo labelled front, back or side comes
 * under a line saying so, so the judge knows which view it is reading. Unlabelled photos are sent
 * as they always were.
 */
export const photoContent = (photos: readonly JudgeImage[]): AiContent[] =>
  photos.flatMap((p, i): AiContent[] => {
    const view = viewOf(p.side)
    const image = imageContent(p)
    return view === null
      ? [image]
      : [{ type: 'text', text: `Photo ${String(i + 1)}: ${view} view` }, image]
  })

/** What v0.1 stored on the check-in as `ai`, and what the action reports. */
export interface JudgeResult {
  scores: Record<string, number>
  advice: {
    scores: Record<string, number>
    physique_notes: string[]
    grooming: string[]
    fashion: string[]
    priorities: string[]
    vs_inspiration: string[]
    refs_used: number
    ref_note: string | null
  }
  model: string
  usd: number
}

/** The newest judged check-in before the one judged (#942): its date and scores by category. */
export interface JudgePrevious {
  date: string
  scores: Readonly<Record<string, number>>
}
/** The newest weekly read of body change (#942): its week and summary. */
export interface JudgeLastRead {
  weekOf: string
  summary: string
}

/** The weight on the photos' day: the weigh-in's day and weight, in the owner's unit. */
export interface JudgeWeighIn {
  /** The photos' day. */
  photoDay: string
  /** The day it was weighed: the photos' day or one of the week before. */
  date: string
  weight: number
  unit: 'kg' | 'lb'
}

/** The sentence the judge gets about the weight, after "Judge me."; "" with none. */
export function weighInText(w: JudgeWeighIn | null | undefined): string {
  if (w == null) return ''
  const when = w.date === w.photoDay ? 'that day' : `on ${w.date}, the nearest weigh-in before`
  return ` My weight ${when}: ${w.weight.toFixed(1)} ${w.unit}.`
}

/** What the judge is told about before (#942); null with nothing to tell. */
export function historyText(
  previous: JudgePrevious | null | undefined,
  lastRead: JudgeLastRead | null | undefined,
): string | null {
  const lines: string[] = []
  const scores = previous == null ? [] : CATEGORIES.filter((c) => c in previous.scores)
  if (previous != null && scores.length > 0) {
    const listed = scores.map((c) => `${c} ${String(previous.scores[c])}`).join(', ')
    lines.push(`My last judged check-in, of ${previous.date}, scored: ${listed}.`)
  }
  if (lastRead != null && lastRead.summary.trim() !== '') {
    lines.push(
      `The newest weekly read of my progress photos (week of ${lastRead.weekOf}) said: ${lastRead.summary.trim()}`,
    )
  }
  return lines.length === 0 ? null : `For comparison, from before:\n${lines.join('\n')}`
}

export async function judgePhotos(
  ctx: PluginContext,
  opts: {
    prompt: string
    photos: readonly JudgeImage[]
    refs: readonly JudgeReference[]
    /** The newest judged check-in before this one; none by default (#942). */
    previous?: JudgePrevious | null
    /** The newest weekly read of body change; none by default (#942). */
    lastRead?: JudgeLastRead | null
    /** The weight on the photos' day, from the Weight portal; none by default. */
    weighIn?: JudgeWeighIn | null
  },
): Promise<JudgeResult> {
  const history = historyText(opts.previous, opts.lastRead)
  const call = (useRefs: boolean) => {
    const content: AiContent[] = [
      {
        type: 'text',
        text: `Here are ${String(opts.photos.length)} photo(s) of ME from my check-in. Judge me.${weighInText(opts.weighIn)}`,
      },
      ...photoContent(opts.photos),
    ]
    if (history !== null) content.push({ type: 'text', text: history })
    if (useRefs) {
      opts.refs.forEach((r, k) => {
        let label = `REFERENCE image ${String(k + 1)} (target look, NOT me)`
        if (r.label !== '') label += `: ${r.label}`
        if (r.note !== '') label += ` - I like: ${r.note}`
        content.push({ type: 'text', text: label }, imageContent(r))
      })
    }
    return ctx.ai.askJson(Judgement, {
      model: JUDGE_MODEL,
      effort: 'medium',
      maxTokens: JUDGE_MAX_TOKENS,
      system: `${opts.prompt}\n\n${RULES}${history === null ? '' : `\n\n${HISTORY}`}${useRefs ? `\n\n${REFS}` : ''}`,
      messages: [{ role: 'user', content }],
    })
  }

  const useRefs = opts.refs.length > 0
  let usd = 0
  let refNote: string | null = null
  let reply
  try {
    reply = await call(useRefs)
  } catch (err) {
    // Only a refusal with references is retried without them, as v0.1 does.
    if (!(useRefs && err instanceof ActionError && err.code === 'ai_declined')) throw err
    reply = await call(false)
    refNote = `The AI refused with the reference images (${err.message}), so this judgement was done without them. Try different reference images.`
    ctx.log.info({}, 'judged again without the references')
  }
  usd += reply.usd
  const j = reply.output
  const scores = Object.fromEntries(CATEGORIES.map((c) => [c, score(j.scores[KEYS[c]])])) as Record<
    string,
    number
  >
  const refsUsed = useRefs && refNote === null ? opts.refs.length : 0
  return {
    scores,
    advice: {
      scores,
      physique_notes: j.physique_notes,
      grooming: j.grooming,
      fashion: j.fashion,
      priorities: j.priorities,
      vs_inspiration: refsUsed > 0 ? j.vs_inspiration : [],
      refs_used: refsUsed,
      ref_note: refNote,
    },
    model: reply.model,
    usd,
  }
}
