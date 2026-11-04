// The forward bridge (ADR-0002): v0.1's actions, offered as `legacy.<name>` until each one is
// ported. Core reads the running hub's list (GET /api/actions) and forwards calls to
// POST /api/actions/<name>, through the plugin host like any action: input checked against
// the hub's own JSON Schema, a time limit, and clear errors. Porting a plugin replaces its
// `legacy.*` actions with native ones. v0.1 isn't changed for this: core uses the hub's
// existing "cli" token from secrets\hub-tokens.json.
import { ActionError, defineAction, type ActionImpl } from '@widgetbutler/sdk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import type { ActionSource } from '../plugins/host.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import { stripBom } from './text.ts'

/** Where v0.1's hub listens; it accepts only this host. */
export const LEGACY_HUB_URL = 'http://127.0.0.1:8766'

/** The plugin id every bridged action is filed under (reserved, so no plugin can take it). */
export const LEGACY_PLUGIN = 'legacy'

/**
 * v0.1 actions core never offers: bot_rules, which v0.1 keeps to its own admin callers, and
 * usage's, replaced before plugins had modes. Since ADR-0012, a plugin in write mode hides the
 * v0.1 actions its manifest `replaces` (the `hidden` option).
 */
const NOT_BRIDGED: ReadonlySet<string> = new Set([
  'bot_rules',
  // usage.status (plugins/usage)
  'ai_usage',
])

/** v0.1 actions can be slow (some call Hue, Ring or Claude). */
const CALL_TIMEOUT_MS = 120_000
const LIST_TIMEOUT_MS = 5_000

const LegacyDef = z.object({
  name: z.string(),
  description: z.string().default(''),
  parameters: z.record(z.string(), z.unknown()).optional(),
})

const HubTokens = z.object({ cli: z.string().min(1) })

/** v0.1's areas as its Bot tab lists them (GET /api/bot): the assistant's prompt groups. */
const BotGroups = z.object({
  groups: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      about: z.string().default(''),
      tools: z.array(z.object({ name: z.string(), label: z.string().optional() })),
    }),
  ),
})

/** One of v0.1's areas: its widget's name and "about" line, and its tools in v0.1's order. */
export interface LegacyGroup {
  key: string
  name: string
  about: string
  /** v0.1's own tool names ("hue_set"), with the short labels its Bot tab shows. */
  tools: { name: string; label?: string | undefined }[]
}

export interface LegacyBridgeOptions {
  legacyRoot: string
  hubUrl?: string
  /** More v0.1 actions not to offer: those of plugins already cut over (ADR-0012). */
  hidden?: ReadonlySet<string>
  log: Logger
  scrubber: Scrubber
}

export class LegacyBridge implements ActionSource {
  readonly #root: string
  readonly #hubUrl: string
  readonly #log: Logger
  readonly #scrubber: Scrubber
  readonly #hidden: ReadonlySet<string>
  #actions = new Map<string, ActionImpl>()
  #groups: LegacyGroup[] | null = null

  constructor(opts: LegacyBridgeOptions) {
    this.#root = opts.legacyRoot
    this.#hubUrl = opts.hubUrl ?? LEGACY_HUB_URL
    this.#log = opts.log
    this.#scrubber = opts.scrubber
    this.#hidden = opts.hidden ?? new Set()
  }

  get actions(): readonly ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }

  /** v0.1's areas from the last time the hub answered, or null if it never has. */
  groups(): readonly LegacyGroup[] | null {
    return this.#groups
  }

  /**
   * Hands a Telegram update core doesn't own to v0.1's hub (POST /api/telegram/update, ADR-0011),
   * which answers it with its own messages. Resolves with whether the hub took it: false means it
   * ignored it as another chat's. Throws a 503 ActionError when the hub can't be reached.
   */
  async handOff(update: unknown, signal?: AbortSignal): Promise<boolean> {
    const res = await this.#request(
      'POST',
      '/api/telegram/update',
      update,
      signal,
      HAND_OFF_TIMEOUT_MS,
    )
    const answer = HandOff.safeParse(await res.json().catch(() => null))
    return answer.success && answer.data.accepted
  }

  /**
   * Re-reads the hub's action list. When the hub can't be reached the last list is kept, so
   * calls get a clear "not running" answer instead of "unknown action". Never throws.
   */
  async refresh(signal?: AbortSignal): Promise<boolean> {
    let defs: z.output<typeof LegacyDef>[]
    try {
      const res = await this.#request('GET', '/api/actions', undefined, signal, LIST_TIMEOUT_MS)
      defs = z.array(LegacyDef).parse(await res.json())
    } catch (err) {
      this.#log.warn({ err: toLoggable(err) }, 'could not list the v0.1 hub’s actions')
      return false
    }
    const next = new Map<string, ActionImpl>()
    for (const def of defs) {
      if (NOT_BRIDGED.has(def.name) || this.#hidden.has(def.name)) continue
      try {
        const impl = this.#bridge(def)
        next.set(impl.contract.name, impl)
      } catch (err) {
        this.#log.warn({ err, action: def.name }, 'skipped a v0.1 action core can’t offer')
      }
    }
    const before = new Set(this.#actions.keys())
    const added = [...next.keys()].filter((n) => !before.has(n))
    const removed = [...before].filter((n) => !next.has(n))
    this.#actions = next
    if (added.length > 0 || removed.length > 0) {
      this.#log.info({ actions: next.size, added, removed }, 'v0.1 actions bridged')
    }
    await this.#refreshGroups(signal)
    return true
  }

  /** Re-reads v0.1's areas; on failure the last copy is kept. */
  async #refreshGroups(signal?: AbortSignal): Promise<void> {
    try {
      const res = await this.#request('GET', '/api/bot', undefined, signal, LIST_TIMEOUT_MS)
      // Only the groups: the rest of the answer is the owner's settings, read by the import.
      this.#groups = BotGroups.parse(await res.json()).groups
    } catch (err) {
      this.#log.warn({ err: toLoggable(err) }, 'could not read the v0.1 hub’s tool groups')
    }
  }

  #bridge(def: z.output<typeof LegacyDef>): ActionImpl {
    const schema = z.fromJSONSchema(def.parameters ?? { type: 'object', properties: {} })
    if (!(schema instanceof z.ZodObject)) throw new Error('its parameters are not an object')
    const contract = defineAction({
      name: `${LEGACY_PLUGIN}.${def.name}`,
      description: def.description,
      input: schema,
      output: z.unknown(),
      // v0.1 doesn't say which actions change things, so assume they all might.
      mutates: true,
      timeoutMs: CALL_TIMEOUT_MS,
    })
    return {
      contract,
      run: async (input, ctx) => {
        const res = await this.#request('POST', `/api/actions/${def.name}`, input, ctx.signal)
        const body: unknown = await res.json()
        // v0.1 answers 200 either way and reports failures as { ok: false, error }.
        const failed = LegacyFailure.safeParse(body)
        if (failed.success) throw new ActionError('legacy_error', failed.data.error, 422)
        return body
      },
    }
  }

  async #request(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
    timeoutMs?: number,
  ): Promise<Response> {
    const token = await this.#token()
    const signals = [signal, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)]
    let res: Response
    try {
      res = await fetch(new URL(path, this.#hubUrl), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any(signals.filter((s) => s !== undefined)),
      })
    } catch {
      if (signal?.aborted === true) throw signal.reason
      throw new ActionError('legacy_unavailable', 'The v0.1 hub is not answering.', 503)
    }
    if (res.status === 401) {
      throw new ActionError('legacy_unavailable', 'The v0.1 hub refused core’s token.', 503)
    }
    if (!res.ok) {
      throw new ActionError(
        'legacy_unavailable',
        `The v0.1 hub answered ${String(res.status)}.`,
        503,
      )
    }
    return res
  }

  /** Read on each call, so a token v0.1 regenerates is picked up. */
  async #token(): Promise<string> {
    const file = join(this.#root, 'secrets', 'hub-tokens.json')
    let token: string
    try {
      token = HubTokens.parse(JSON.parse(stripBom(await readFile(file, 'utf8')))).cli
    } catch {
      throw new ActionError('legacy_unavailable', 'Core can’t read the v0.1 hub’s token.', 503)
    }
    this.#scrubber.add(token)
    return token
  }
}

const LegacyFailure = z.object({ ok: z.literal(false), error: z.string() })

/** The hub queues a handed-over update and answers at once. */
const HAND_OFF_TIMEOUT_MS = 10_000
const HandOff = z.object({ accepted: z.boolean() })

/** ActionErrors log as their code and message; anything else as itself. */
const toLoggable = (err: unknown): unknown =>
  err instanceof ActionError ? { code: err.code, message: err.message } : err
