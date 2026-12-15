// The assistant's settings, kept as one row in `settings` (owner "assistant", key "settings") and
// cached in memory. Another program may save them too (`cli coach on` beside a running core), so
// every write starts from the row as it is now, and `refresh()` reads it again. Until they are
// first saved, the defaults apply. Adding and switching rules
// follows v0.1's addRule() and setRule(), so the assistant_rules tool behaves as bot_rules did.
// Writes take turns, so one change's read and save never interleave with another's.
import { ActionError, squash } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import {
  applyPatch,
  cleanSettings,
  defaultSettings,
  MAX_RULE_LEN,
  MAX_RULES,
  newRuleId,
  type AssistantSettings,
  type Rule,
  type RuleSource,
  type SettingsPatch,
} from './settings.ts'

const ROW = { owner: 'assistant', key: 'settings' } as const

type Saved = { settings: AssistantSettings; updatedAt: string } | null

async function read(db: Db, today: string): Promise<Saved> {
  const [row] = await db.orm
    .select()
    .from(settings)
    .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
  if (row === undefined) return null
  return { settings: cleanSettings(row.value, today), updatedAt: row.updatedAt }
}

export class AssistantStore {
  readonly #db: Db
  readonly #log: Logger
  /** The owner's day now, for dating new rules. */
  readonly #today: () => string
  #saved: Saved
  #turn: Promise<unknown> = Promise.resolve()

  private constructor(db: Db, log: Logger, today: () => string, saved: Saved) {
    this.#db = db
    this.#log = log
    this.#today = today
    this.#saved = saved
  }

  static async open(db: Db, log: Logger, today: () => string): Promise<AssistantStore> {
    return new AssistantStore(db, log, today, await read(db, today()))
  }

  /** Takes in what another program saved meanwhile. */
  refresh(): Promise<void> {
    return this.#inTurn(() => Promise.resolve())
  }

  get(): AssistantSettings {
    return this.#saved?.settings ?? defaultSettings(this.#today())
  }

  /** When the settings were last saved; null while the defaults apply. */
  get updatedAt(): string | null {
    return this.#saved?.updatedAt ?? null
  }

  /**
   * Runs `fn` after every write before it, on the settings as they are saved now. A change reads
   * the settings, then saves the whole of them: two at once (one reply that adds two rules) would
   * both start from the same settings, and the second save would undo the first.
   */
  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const fresh = async () => {
      this.#saved = await read(this.#db, this.#today())
      return await fn()
    }
    const run = this.#turn.then(fresh, fresh)
    this.#turn = run.catch(() => undefined)
    return run
  }

  /** Applies a checked patch and saves the whole of the settings. */
  update(patch: SettingsPatch, at = new Date()): Promise<AssistantSettings> {
    return this.#inTurn(() => this.#apply(patch, at))
  }

  /** `update`, for a write that already has its turn: the public one would wait on itself. */
  async #apply(patch: SettingsPatch, at = new Date()): Promise<AssistantSettings> {
    const next = applyPatch(this.get(), patch, this.#today())
    await this.#write(next, at)
    // Field names only: rules are the owner's words.
    this.#log.info({ fields: Object.keys(patch) }, 'assistant settings updated')
    return next
  }

  /**
   * Takes these actions out of the tools switched off: the owner's `may` in the masters card
   * replaces their switch-offs (ADR-0025). It reads and saves in one turn, so a switch the hub
   * saves meanwhile is kept. Saves nothing when none of them is off.
   */
  dropTools(actions: readonly string[]): Promise<void> {
    return this.#inTurn(async () => {
      const { tools } = this.get()
      if (!actions.some((name) => Object.hasOwn(tools, name))) return
      await this.#apply({
        tools: Object.fromEntries(Object.entries(tools).filter(([k]) => !actions.includes(k))),
      })
    })
  }

  /**
   * Replaces the settings with `raw`, cleaned like a stored row: the real-model eval puts a
   * scenario's starting settings back with it (`scripts/evals/pass.ts`).
   */
  replace(raw: unknown, at = new Date()): Promise<void> {
    return this.#inTurn(() => this.#write(cleanSettings(raw, this.#today()), at))
  }

  /**
   * Adds a rule, or switches an existing one with the same text back on. Throws an ActionError
   * for an empty rule or a full list, with v0.1's wording.
   */
  addRule(text: string, from: RuleSource): Promise<{ rule: Rule; note?: string }> {
    return this.#inTurn(async () => {
      const s = this.get()
      const t = squash(text).slice(0, MAX_RULE_LEN)
      if (t === '') throw new ActionError('empty_rule', 'Empty rule')
      const same = s.rules.find((r) => r.text.toLowerCase() === t.toLowerCase())
      if (same !== undefined) {
        const rule = { ...same, on: true }
        await this.#apply({ rules: s.rules.map((r) => (r === same ? rule : r)) })
        return { rule, note: 'That rule already existed; it is switched on.' }
      }
      if (s.rules.length >= MAX_RULES) {
        throw new ActionError(
          'too_many_rules',
          `There are already ${String(MAX_RULES)} rules. Remove one on the hub's Silas page first.`,
        )
      }
      const rule: Rule = { id: newRuleId(), text: t, on: true, from, added: this.#today() }
      await this.#apply({ rules: [...s.rules, rule] })
      return { rule }
    })
  }

  /** Switches a rule on or off; `ref` is its id, or its 1-based number as listed. */
  setRule(ref: string, on: boolean): Promise<Rule> {
    return this.#inTurn(async () => {
      const s = this.get()
      const r = s.rules.find((x) => x.id === ref) ?? s.rules[Number(ref) - 1]
      if (r === undefined) {
        const list = s.rules.map((x, i) => `${String(i + 1)}. ${x.text}`).join(' | ') || 'none'
        throw new ActionError('unknown_rule', `No rule "${ref}". Rules: ${list}`)
      }
      const rule = { ...r, on }
      await this.#apply({ rules: s.rules.map((x) => (x === r ? rule : x)) })
      return rule
    })
  }

  /**
   * Changes a rule's text (#290), keeping its id, source, switch and date. Only the confirmed
   * `rule-change` question calls it. The same limits as addRule.
   */
  editRule(id: string, text: string): Promise<Rule> {
    return this.#inTurn(async () => {
      const s = this.get()
      const t = squash(text).slice(0, MAX_RULE_LEN)
      if (t === '') throw new ActionError('empty_rule', 'Empty rule')
      const r = s.rules.find((x) => x.id === id)
      if (r === undefined) throw new ActionError('unknown_rule', `No rule "${id}".`)
      const rule = { ...r, text: t }
      await this.#apply({ rules: s.rules.map((x) => (x === r ? rule : x)) })
      return rule
    })
  }

  /**
   * Removes a rule (#290); a built-in one is switched off instead, and the answer says so. Only
   * the confirmed `rule-change` question calls it.
   */
  removeRule(id: string): Promise<{ rule: Rule; removed: boolean; note?: string }> {
    return this.#inTurn(async () => {
      const s = this.get()
      const r = s.rules.find((x) => x.id === id)
      if (r === undefined) throw new ActionError('unknown_rule', `No rule "${id}".`)
      if (r.from === 'default') {
        const rule = { ...r, on: false }
        await this.#apply({ rules: s.rules.map((x) => (x === r ? rule : x)) })
        return { rule, removed: false, note: 'A built-in rule is switched off, not removed.' }
      }
      await this.#apply({ rules: s.rules.filter((x) => x !== r) })
      return { rule: r, removed: true }
    })
  }

  async #write(next: AssistantSettings, at: Date): Promise<void> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value: next, updatedAt })
      .onConflictDoUpdate({
        target: [settings.owner, settings.key],
        set: { value: next, updatedAt },
      })
    this.#saved = { settings: next, updatedAt }
  }
}
