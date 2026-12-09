import { z } from 'zod'
import type { ActionContext } from './context.ts'
import { assertQualifiedName } from './names.ts'

export const DEFAULT_ACTION_TIMEOUT_MS = 30_000

/**
 * One action, many surfaces: the same contract becomes POST /v1/actions/<name>, a Claude tool,
 * a Telegram command and a UI hook. Contracts hold no code, so widget UIs can import them.
 */
export interface ActionContract<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  /** "<plugin>.<name>", like "weight.log". */
  readonly name: string
  /** What it does and when to use it. Claude reads this to choose tools, so be specific. */
  readonly description: string
  /** A few words for switches and lists, such as "Log a weigh-in". Defaults to the name. */
  readonly label?: string
  /** Must be a z.object(): it is the HTTP body and the tool's input. */
  readonly input: I
  readonly output: O
  /** Changes something (writes, sends, switches). Read-only actions are safe to retry. */
  readonly mutates: boolean
  /** Offered to the assistant as a tool. */
  readonly tool: boolean
  /** Longest a call may run before it is aborted. */
  readonly timeoutMs: number
  /**
   * Old names of a renamed action, with the plugin's own prefix (ADR-0026): calls and `uses`
   * that name one reach this action. A change under one name is additive only.
   */
  readonly aliases?: readonly string[]
  /**
   * Whether an automation may call it (#109); true unless set false. Set it false on an action
   * whose input could hold a credential (a sign-in) or that only a widget can use (live view):
   * an automation's inputs are stored as plain JSON.
   */
  readonly automatable?: boolean
  /**
   * Core-only (ADR-0036, decision 6): only core's own code calls it, with caller kind `core`,
   * to hand a portal what no door, portal, automation, nudge or Silas may send it. Every other
   * call is answered as an unknown action, before its input is read. Never a tool, never
   * automatable, never in `uses`, never listed. False unless set.
   */
  readonly internal?: boolean
  /**
   * What makes it risky (#515): it deletes, moves money or handles a secret. Silas never offers
   * to let such an action run without asking. `pnpm check` wants `'delete'` on an action whose
   * short name starts with a deleting word (ACTION_RISK_WORDS).
   */
  readonly risk?: ActionRisk
  /**
   * Its result carries text an outside service wrote, not the owner (#306): an order line or a
   * product name read from a store's pages, a pull request's title, an imported contact. Silas
   * gets that result marked as outside data, and once it comes back, every later change of the
   * same turn waits for the owner's Run button. Read or write alike. False unless set.
   */
  readonly outside?: boolean
  /**
   * One of the portal's everyday tools (ADR-0085): past `PORTAL_LOADED_TOOLS` tools on a turn, a
   * portal loads the ones it marks in full and the rest are found by search. Not a permission and
   * not a risk class: a found tool runs like any other. False unless set.
   */
  readonly everyday?: boolean
  /**
   * A question an automation may ask about now (ADR-0088): a read that answers a flat object of
   * booleans, numbers and enums, never a name or free text, from the portal's own tables or
   * memory, with no AI and no outside call. A `check` condition may name only such an action.
   * It never `mutates`, is never `internal` and stays automatable. False unless set.
   */
  readonly check?: boolean
  /**
   * Only the hub's own windows call it: signing in to, connecting or disconnecting an outside
   * account (a portal's sign-in, an OAuth connect, pairing a device of the home's or forgetting
   * it), or the hub machine's own setup. A paired screen's token, a device's or its child's, never
   * does, whatever its scopes (#75, ADR-0019), so a screen can never replace an account or change
   * the hub machine. False unless set.
   */
  readonly hubOnly?: boolean
  /**
   * For an action that `mutates` and also reads through the same input (a list beside its
   * writes): whether this input only reads. A turn that holds every change runs such a call and
   * holds the rest (`onlyReads`). It gets input that passed the schema, and must be pure. Absent:
   * every call of an action that `mutates` counts as a change.
   */
  reads?(input: z.output<I>): boolean
}

/**
 * Whether one call changes nothing: the action doesn't `mutate`, or its contract says this input
 * only reads. Input the schema refuses is never a read: it is answered as the action would.
 */
export function onlyReads(contract: ActionContract, input: unknown): boolean {
  if (!contract.mutates) return true
  if (contract.reads === undefined) return false
  const parsed = contract.input.safeParse(input)
  return parsed.success && contract.reads(parsed.data)
}

export const ACTION_RISKS = ['delete', 'money', 'secret'] as const
export type ActionRisk = (typeof ACTION_RISKS)[number]

/** Short names that delete: one starting with any of these (any case) needs `risk: 'delete'`. */
export const ACTION_RISK_WORDS = [
  'delete',
  'remove',
  'clear',
  'archive',
  'undo',
  'reset',
  'forget',
  'purge',
  'wipe',
  'drop',
  'erase',
  'destroy',
  'trash',
  'discard',
  'prune',
  'revoke',
  'unlink',
  'unpair',
  'unset',
  'disconnect',
] as const

/**
 * Whether an action's name says it deletes: a word of its short name (split at camelCase, `_`
 * and `-`, any case) is a deleting word, so `deleteNote`, `note_delete` and `notesPurge` all do.
 * A backstop for the author's `risk`, not the guarantee.
 */
export function namesDeletion(name: string): boolean {
  const short = name.slice(name.indexOf('.') + 1)
  const words = short
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s_-]+/)
  return ACTION_RISK_WORDS.some((w) => words.includes(w) || short.toLowerCase().startsWith(w))
}

/**
 * Why an action can't be a check (ADR-0088), or null: it changes something, is core-only or not
 * automatable, or its answer is not a flat object of booleans, numbers and enums (any of them
 * nullable). `defineAction()` throws on it, and `pnpm check` asks the same of every plugin.
 */
export function checkProblem(def: {
  output: z.ZodType
  mutates?: boolean | undefined
  internal?: boolean | undefined
  automatable?: boolean | undefined
}): string | null {
  if (def.mutates === true) return 'it must not change anything'
  if (def.internal === true) return "it can't be internal"
  if (def.automatable === false) return 'it must stay automatable'
  let schema: Record<string, unknown>
  try {
    schema = z.toJSONSchema(def.output, { io: 'output', reused: 'inline' })
  } catch {
    return 'its output has no JSON Schema'
  }
  const props = schema.properties
  if (schema.type !== 'object' || typeof props !== 'object' || props === null) {
    return 'its output must be an object'
  }
  const fields = Object.entries(props as Record<string, Record<string, unknown>>)
  if (fields.length === 0) return 'its output needs at least one field'
  // A nullable field's type is a list (`["number", "null"]`); a text only as an enum or a constant.
  const plain = (t: unknown, f: Record<string, unknown>): boolean =>
    t === 'boolean' ||
    t === 'number' ||
    t === 'integer' ||
    t === 'null' ||
    (t === 'string' && (Array.isArray(f.enum) || f.const !== undefined))
  const flat = (f: Record<string, unknown>): boolean =>
    (Array.isArray(f.type) ? (f.type as unknown[]) : [f.type]).every((t) => plain(t, f))
  for (const [name, f] of fields) {
    const kinds = Array.isArray(f.anyOf) ? (f.anyOf as Record<string, unknown>[]) : [f]
    if (!kinds.every(flat)) return `its output's "${name}" must be a boolean, a number or an enum`
  }
  return null
}

export function defineAction<I extends z.ZodType, O extends z.ZodType>(def: {
  name: string
  description: string
  label?: string
  input: I
  output: O
  mutates?: boolean
  tool?: boolean
  timeoutMs?: number
  aliases?: readonly string[]
  automatable?: boolean
  internal?: boolean
  risk?: ActionRisk
  outside?: boolean
  everyday?: boolean
  check?: boolean
  hubOnly?: boolean
  reads?: (input: z.output<I>) => boolean
}): ActionContract<I, O> {
  assertQualifiedName('Action', def.name)
  for (const alias of def.aliases ?? []) assertQualifiedName('Action alias', alias)
  const internal = def.internal ?? false
  if (internal && (def.tool === true || def.automatable === true)) {
    throw new Error(`Action "${def.name}" is internal: it can't be a tool or automatable.`)
  }
  // Only the HTTP route reads `hubOnly`: neither Silas (a tool) nor an automation may run one (#75).
  if (def.hubOnly === true && !internal && (def.tool !== false || def.automatable !== false)) {
    throw new Error(
      `Action "${def.name}" is hubOnly: it must set tool: false and automatable: false.`,
    )
  }
  if (def.check === true) {
    const problem = checkProblem({ ...def, internal })
    if (problem !== null) throw new Error(`Action "${def.name}" is a check: ${problem}.`)
  }
  return {
    ...def,
    mutates: def.mutates ?? false,
    tool: internal ? false : (def.tool ?? true),
    timeoutMs: def.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
    automatable: internal ? false : (def.automatable ?? true),
    internal,
  }
}

/** How long core waits for an action's `describe` before it shows the input alone. */
export const ACTION_DESCRIBE_TIMEOUT_MS = 2_000

/**
 * One plain line saying what a call with this input would change ("Example task"), or null when
 * there is nothing to add. Core asks it for a call that waits for the owner's OK, so an input that
 * is only an id can be read (#992). It only reads, calls no AI, and never replaces the input shown.
 */
export type ActionDescribe<I extends z.ZodType = z.ZodType> = (
  input: z.output<I>,
  ctx: ActionContext,
) => string | null | Promise<string | null>

/**
 * What a call's answer tells the owner, in plain text, or null when "done" says it all. Core shows
 * it where it ran the call with no Silas to read the answer: the owner's Run on held calls (#306),
 * so an answer that carries links or what to do next isn't lost. Plain text, no markup; pure: it
 * reads only the output and calls nothing.
 */
export type ActionTold<O extends z.ZodType = z.ZodType> = (output: z.output<O>) => string | null

/** A contract plus the server code that runs it. */
export interface ActionImpl<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  readonly contract: ActionContract<I, O>
  /** Gets input that already passed the contract's schema; its result is checked too. */
  run(input: z.output<I>, ctx: ActionContext): Promise<z.input<O>>
  /** What a call with this input would change, in one line (#992); absent for most actions. */
  describe?(input: z.output<I>, ctx: ActionContext): Promise<string | null>
  /** What a call's answer tells the owner when no Silas reads it; absent for most actions. */
  told?(output: z.output<O>): string | null
}

export function implement<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  run: (input: z.output<I>, ctx: ActionContext) => z.input<O> | Promise<z.input<O>>,
  hooks: { describe?: ActionDescribe<I>; told?: ActionTold<O> } = {},
): ActionImpl<I, O> {
  const { describe, told } = hooks
  return {
    contract,
    run: async (input, ctx) => run(input, ctx),
    ...(describe === undefined ? {} : { describe: async (input, ctx) => describe(input, ctx) }),
    ...(told === undefined ? {} : { told }),
  }
}

/**
 * An expected failure the caller should see: bad state, a missing device, a rejected value.
 * The code and message reach the HTTP caller and the assistant, so keep personal data out of
 * the message. Anything else a handler throws is logged and answered with a generic 500.
 */
export class ActionError extends Error {
  override name = 'ActionError'
  readonly code: string
  /** 500 and 504 only pass on another portal's failure or timeout through ctx.call. */
  readonly status: 400 | 404 | 409 | 422 | 429 | 500 | 503 | 504
  /**
   * The one next step for the owner, in plain words ("Open the browser on your PC, then ask
   * again."), or null. A door that shows the refusal to the owner with no Silas in between (a
   * held call's Run, #1333) puts it after the message.
   */
  readonly next: string | null

  constructor(
    code: string,
    message: string,
    status: ActionError['status'] = 422,
    next: string | null = null,
  ) {
    super(message)
    this.code = code
    this.status = status
    this.next = next
  }
}
