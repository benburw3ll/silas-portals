// The assistant's tool loop for one message (ADR-0011), ported from v0.1's hAsk(). The prompt and
// tools are built once and kept for every round, and each of Claude's turns goes back unchanged,
// so the conversation is append-only within a message (preserved thinking) and the cached prefix
// holds. Tools run through the plugin host, like any action. A tool's chat photo goes to the chat
// (chat-photo.ts), and Claude gets a note in its place. Logs record names, counts, costs and
// durations, never message or tool text.
//
// A turn can end early: an AI cap, an AI error, or its signal (a deadline, core stopping). If a
// tool ran before that, the reply says why the turn stopped and what its tools already did, built
// from the turn's own record with no AI call, so the owner doesn't ask for the same write twice.
import type Anthropic from '@anthropic-ai/sdk'
import { ActionError } from '@silas/sdk'
import { abortable, timedOut } from '../abort.ts'
import type { AiService } from '../ai/service.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { AssistantPrompt } from './assistant.ts'
import { handOverChatPhoto, type HandedOver, type PhotoSender } from './chat-photo.ts'
import type { Remembered } from './memory.ts'
import type { AssistantSettings } from './settings.ts'

/** Rounds that may call tools; one more after them may only answer (v0.1's limit). */
export const TOOL_ROUNDS = 6
/** The most of a tool's result Claude gets, as in v0.1. */
export const MAX_RESULT_CHARS = 8000

export const ASSISTANT_SOURCE = 'assistant'

/**
 * How a turn ended. The last four are early ends: an AI cap, an AI error after a tool ran, the
 * signal aborted by a time limit (`AbortSignal.timeout()`), and the signal aborted for any other
 * reason (core stopping, or the caller went away).
 */
export const TURN_STOPS = [
  'answered',
  'refused',
  'cut-short',
  'cap',
  'error',
  'deadline',
  'cancelled',
] as const
export type TurnStop = (typeof TURN_STOPS)[number]

/** True for a turn that stopped before Claude gave its answer. */
export const endedEarly = (stop: TurnStop): boolean =>
  stop === 'cap' || stop === 'error' || stop === 'deadline' || stop === 'cancelled'

/** One tool call that reached its action. */
export interface ToolRun {
  /** The tool, as Claude names it. */
  tool: string
  /** The name the owner knows it by: the action's label, or its name. */
  label: string
  /** The action changes something (its contract's `mutates`). */
  writes: boolean
  /** `unsure`: cut off, or still running when the turn stopped, so a write may have gone through. */
  outcome: 'done' | 'failed' | 'unsure'
}

export interface TurnResult {
  /** The answer, as Claude wrote it (light Markdown), or why there is none. */
  text: string
  /** The tools called, in order, as Claude names them. */
  tools: string[]
  rounds: number
  usd: number
  stop: TurnStop
  /** What each tool call that reached its action came to, in order. */
  ran: ToolRun[]
}

export interface TurnInput {
  prompt: AssistantPrompt
  settings: AssistantSettings
  history: readonly Remembered[]
  /** The message as Claude gets it: the owner's date and time, then the text. */
  message: string
  /**
   * Cancels the turn, and carries why: a time limit (`AbortSignal.timeout()`) or anything else,
   * such as core stopping. The AI call in flight is dropped; a tool that is running is left to
   * finish by itself and listed as "may be done".
   */
  signal: AbortSignal
  /** Sends a tool's chat photo to the chat being answered; none for the hub's "Try it". */
  sendPhoto?: PhotoSender | null
}

/** Each name once, with a count when it ran more than once. */
function named(runs: readonly ToolRun[]): string {
  const counts = new Map<string, number>()
  for (const r of runs) counts.set(r.label, (counts.get(r.label) ?? 0) + 1)
  return [...counts].map(([label, n]) => (n > 1 ? `${label} ×${String(n)}` : label)).join(', ')
}

/**
 * What a turn that stopped early tells the owner: why, then what its tools already did. Plain
 * words: it is a warning. Chat memory keeps it, so the next turn knows which writes went through.
 */
export function earlyEndText(why: string, ran: readonly ToolRun[]): string {
  if (ran.length === 0) return `${why} Nothing ran before that, so nothing was changed.`
  const read = ran.filter((r) => !r.writes)
  const wrote = ran.filter((r) => r.writes)
  const lists: [string, ToolRun[]][] = [
    ['Done', wrote.filter((r) => r.outcome === 'done')],
    ['May be done (cut off before it answered)', wrote.filter((r) => r.outcome === 'unsure')],
    ['Tried, but failed', ran.filter((r) => r.outcome === 'failed')],
    ['Looked up', read.filter((r) => r.outcome === 'done')],
    ['Did not finish', read.filter((r) => r.outcome === 'unsure')],
  ]
  return [
    why,
    '',
    'What ran before that:',
    ...lists
      .filter(([, runs]) => runs.length > 0)
      .map(([what, runs]) => `- ${what}: ${named(runs)}`),
    ...(read.length === ran.length ? ['Nothing was changed.'] : []),
  ].join('\n')
}

/** Why the signal ended the turn, for the owner. */
function cancelText(signal: AbortSignal): string {
  if (timedOut(signal)) return '⚠️ This took too long, so I stopped.'
  const reason: unknown = signal.reason
  const said = reason instanceof Error && reason.message !== '' ? ` (${reason.message})` : ''
  return `⚠️ I was stopped before I finished${said}.`
}

/** The host's own endings for an action it stopped waiting for; its write may still land. */
const CUT_OFF: ReadonlySet<string> = new Set(['timeout', 'aborted'])

const cut = (s: string): string =>
  s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + '…[trimmed]' : s

const textOf = (content: readonly Anthropic.ContentBlock[]): string =>
  content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim()

export async function runTurn(
  deps: { ai: AiService; host: PluginHost; log: Logger },
  input: TurnInput,
): Promise<TurnResult> {
  const { prompt, settings, signal } = input
  const offered = new Map(
    prompt.groups.flatMap((g) => g.tools.filter((t) => t.on).map((t) => [t.tool, t])),
  )
  const switchedOff = new Set(
    prompt.groups.flatMap((g) => g.tools.filter((t) => !t.on).map((t) => t.tool)),
  )
  const messages: Anthropic.MessageParam[] = [
    ...input.history.map((m) => ({ role: m.role, content: m.text })),
    { role: 'user', content: input.message },
  ]
  const used: string[] = []
  const ran: ToolRun[] = []
  let usd = 0

  /** The reply for a turn that stops here: why, then what ran. */
  const early = (stop: TurnStop, why: string, rounds: number): TurnResult => {
    // Copies: a tool that is still running fills in its own entry later.
    const record = ran.map((r) => ({ ...r }))
    return { text: earlyEndText(why, record), tools: used, rounds, usd, stop, ran: record }
  }
  const cancelled = (rounds: number): TurnResult =>
    early(timedOut(signal) ? 'deadline' : 'cancelled', cancelText(signal), rounds)
  /** Asked afresh each time: the signal can abort during any await. */
  const aborted = (): boolean => signal.aborted

  const runTool = async (call: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
    used.push(call.name)
    const t0 = performance.now()
    const tool = offered.get(call.name)
    let content: string
    let failed: boolean
    let photo: HandedOver | null = null
    if (tool === undefined) {
      failed = true
      content = JSON.stringify({
        error: switchedOff.has(call.name)
          ? 'This tool is switched off in the Assistant settings.'
          : 'Unknown tool.',
      })
    } else {
      const run: ToolRun = {
        tool: call.name,
        label: tool.label,
        writes: deps.host.action(tool.action)?.contract.mutates ?? true,
        outcome: 'unsure',
      }
      ran.push(run)
      // Not the turn's signal: cancelling the turn must not stop a write halfway. The action
      // still ends at its own time limit and when core stops.
      const outcome = await deps.host.call(tool.action, call.input)
      failed = !outcome.ok
      run.outcome = outcome.ok ? 'done' : CUT_OFF.has(outcome.error) ? 'unsure' : 'failed'
      if (outcome.ok) {
        // A photo for the chat goes there, never to Claude: it gets a note in its place.
        photo = await handOverChatPhoto(outcome.output, input.sendPhoto ?? null)
        content = JSON.stringify(photo.output ?? null)
      } else {
        content = JSON.stringify({
          error: outcome.error,
          ...(outcome.message === undefined ? {} : { message: outcome.message }),
          ...(outcome.issues === undefined
            ? {}
            : { issues: outcome.issues.map((i) => ({ path: i.path, message: i.message })) }),
        })
      }
    }
    content = cut(content)
    // Metadata only: arguments, results and photos are the owner's data.
    const sent = photo?.photo ?? null
    deps.log[sent === 'failed' ? 'warn' : 'info'](
      {
        tool: call.name,
        ok: !failed,
        ms: Math.round(performance.now() - t0),
        inputChars: JSON.stringify(call.input).length,
        resultChars: content.length,
        ...(sent === null ? {} : { chatPhoto: sent, photoBytes: photo?.bytes }),
        ...(photo?.error === undefined ? {} : { err: photo.error }),
      },
      'assistant tool',
    )
    return {
      type: 'tool_result',
      tool_use_id: call.id,
      content,
      ...(failed ? { is_error: true } : {}),
    }
  }

  for (let round = 0; ; round++) {
    if (aborted()) return cancelled(round)
    let reply
    try {
      reply = await deps.ai.converse(
        ASSISTANT_SOURCE,
        {
          model: settings.model.model,
          system: prompt.system,
          tools: prompt.tools,
          toolChoice: round >= TOOL_ROUNDS ? 'none' : 'auto',
          messages,
          maxTokens: settings.model.maxTokens,
          effort: settings.model.effort,
          cache: true,
        },
        signal,
      )
    } catch (err) {
      if (err instanceof ActionError && err.code === 'ai_cap_reached') {
        const text = `⛔ ${err.message}`
        return ran.length === 0
          ? { text, tools: used, rounds: round, usd, stop: 'cap', ran }
          : early('cap', text, round)
      }
      if (aborted()) return cancelled(round)
      // With nothing run there is nothing to report: the caller gets the error, as before.
      if (ran.length === 0) throw err
      if (err instanceof ActionError) return early('error', `⚠️ ${err.message}`, round)
      deps.log.error({ err }, 'assistant turn stopped by an error')
      return early('error', "⚠️ Something went wrong. The details are in core's log.", round)
    }
    usd += reply.usd
    const rounds = round + 1
    if (reply.stopReason === 'refusal') {
      const d = reply.stopDetails
      const why = d?.explanation ?? `declined (${d?.category ?? 'policy'})`
      return {
        text: `I can't help with that one (${why}).`,
        tools: used,
        rounds,
        usd,
        stop: 'refused',
        ran,
      }
    }
    const calls = reply.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
    // Claude's turn goes back exactly as it came, thinking blocks and all.
    messages.push({ role: 'assistant', content: reply.content })
    if (reply.stopReason === 'pause_turn' && round < TOOL_ROUNDS) continue
    if (calls.length === 0 || round >= TOOL_ROUNDS) {
      const text = textOf(reply.content) || '(no answer)'
      return reply.stopReason === 'max_tokens'
        ? { text: `${text} …(cut short)`, tools: used, rounds, usd, stop: 'cut-short', ran }
        : { text, tools: used, rounds, usd, stop: 'answered', ran }
    }
    if (aborted()) return cancelled(rounds)
    // Parallel calls run together, and their results go back together in one message. A
    // cancelled turn stops waiting for them; they finish by themselves.
    let results
    try {
      results = await abortable(Promise.all(calls.map(runTool)), signal)
    } catch (err) {
      if (aborted()) return cancelled(rounds)
      throw err
    }
    messages.push({ role: 'user', content: results })
  }
}
