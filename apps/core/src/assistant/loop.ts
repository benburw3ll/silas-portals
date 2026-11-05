// The assistant's tool loop for one message (ADR-0011), ported from v0.1's hAsk(). The prompt and
// tools are built once and kept for every round, and each of Claude's turns goes back unchanged,
// so the conversation is append-only within a message (preserved thinking) and the cached prefix
// holds. Tools run through the plugin host, like any action. A tool's chat photo goes to the chat
// (chat-photo.ts), and Claude gets a note in its place. Logs record names, counts, costs and
// durations, never message or tool text.
import type Anthropic from '@anthropic-ai/sdk'
import { ActionError } from '@widgetbutler/sdk'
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

export type TurnStop = 'answered' | 'refused' | 'cut-short' | 'cap'

export interface TurnResult {
  /** The answer, as Claude wrote it (light Markdown), or why there is none. */
  text: string
  /** The tools called, in order, as Claude names them. */
  tools: string[]
  rounds: number
  usd: number
  stop: TurnStop
}

export interface TurnInput {
  prompt: AssistantPrompt
  settings: AssistantSettings
  history: readonly Remembered[]
  /** The message as Claude gets it: the owner's date and time, then the text. */
  message: string
  signal: AbortSignal
  /** Sends a tool's chat photo to the chat being answered; none for the hub's "Try it". */
  sendPhoto?: PhotoSender | null
}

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
  const actionOf = new Map(
    prompt.groups.flatMap((g) => g.tools.filter((t) => t.on).map((t) => [t.tool, t.action])),
  )
  const switchedOff = new Set(
    prompt.groups.flatMap((g) => g.tools.filter((t) => !t.on).map((t) => t.tool)),
  )
  const messages: Anthropic.MessageParam[] = [
    ...input.history.map((m) => ({ role: m.role, content: m.text })),
    { role: 'user', content: input.message },
  ]
  const used: string[] = []
  let usd = 0

  const runTool = async (call: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
    used.push(call.name)
    const t0 = performance.now()
    const action = actionOf.get(call.name)
    let content: string
    let failed: boolean
    let photo: HandedOver | null = null
    if (action === undefined) {
      failed = true
      content = JSON.stringify({
        error: switchedOff.has(call.name)
          ? 'This tool is switched off in the Assistant settings.'
          : 'Unknown tool.',
      })
    } else {
      const outcome = await deps.host.call(action, call.input, { signal })
      failed = !outcome.ok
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
        return { text: `⛔ ${err.message}`, tools: used, rounds: round, usd, stop: 'cap' }
      }
      throw err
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
      }
    }
    const calls = reply.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
    // Claude's turn goes back exactly as it came, thinking blocks and all.
    messages.push({ role: 'assistant', content: reply.content })
    if (reply.stopReason === 'pause_turn' && round < TOOL_ROUNDS) continue
    if (calls.length === 0 || round >= TOOL_ROUNDS) {
      const text = textOf(reply.content) || '(no answer)'
      return reply.stopReason === 'max_tokens'
        ? { text: `${text} …(cut short)`, tools: used, rounds, usd, stop: 'cut-short' }
        : { text, tools: used, rounds, usd, stop: 'answered' }
    }
    // Parallel calls run together, and their results go back together in one message.
    messages.push({ role: 'user', content: await Promise.all(calls.map(runTool)) })
  }
}
