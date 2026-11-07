// The `automations` table (#109): one row per automation, its spec, the owner's param values and
// switch. Every write is one statement, so a failed one leaves the row as it was.
import { AutomationSpec, type AutomationSpec as Spec } from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { automations } from '../db/schema/core.ts'

export type AutomationSource = 'default' | 'owner' | 'proposal'

/** One stored automation. `spec` is null when the stored one no longer parses. */
export interface AutomationRow {
  n: number
  id: string
  owner: string
  source: AutomationSource
  title: string
  description: string
  spec: Spec | null
  params: Record<string, unknown>
  on: boolean
  gone: boolean
  lastFiredAt: string | null
  createdAt: string
  updatedAt: string
}

type Raw = typeof automations.$inferSelect

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function fromRaw(r: Raw): AutomationRow {
  const spec = AutomationSpec.safeParse(r.spec)
  return {
    n: r.id,
    id: r.key,
    owner: r.owner,
    source: r.source,
    title: r.title,
    description: r.description,
    spec: spec.success ? spec.data : null,
    params: isRecord(r.params) ? r.params : {},
    on: r.on,
    gone: r.gone,
    lastFiredAt: r.lastFiredAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

export class AutomationStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async list(): Promise<AutomationRow[]> {
    const rows = await this.#db.orm.select().from(automations).orderBy(asc(automations.id))
    return rows.map(fromRaw)
  }

  async get(id: string): Promise<AutomationRow | undefined> {
    const [row] = await this.#db.orm.select().from(automations).where(eq(automations.key, id))
    return row === undefined ? undefined : fromRaw(row)
  }

  async insert(row: {
    id: string
    owner: string
    source: AutomationSource
    title: string
    description: string
    spec: Spec
    params: Record<string, unknown>
    on: boolean
    at: Date
  }): Promise<void> {
    const at = row.at.toISOString()
    await this.#db.orm.insert(automations).values({
      key: row.id,
      owner: row.owner,
      source: row.source,
      title: row.title,
      description: row.description,
      spec: row.spec,
      params: row.params,
      on: row.on,
      createdAt: at,
      updatedAt: at,
    })
  }

  /** Changes some fields of one row, in one statement. */
  async update(
    id: string,
    fields: Partial<{
      title: string
      description: string
      spec: Spec
      params: Record<string, unknown>
      on: boolean
      gone: boolean
    }>,
    at: Date,
  ): Promise<void> {
    await this.#db.orm
      .update(automations)
      .set({ ...fields, updatedAt: at.toISOString() })
      .where(eq(automations.key, id))
  }

  async fired(id: string, at: Date): Promise<void> {
    await this.#db.orm
      .update(automations)
      .set({ lastFiredAt: at.toISOString() })
      .where(eq(automations.key, id))
  }

  async remove(id: string): Promise<boolean> {
    const gone = await this.#db.orm
      .delete(automations)
      .where(eq(automations.key, id))
      .returning({ id: automations.id })
    return gone.length > 0
  }
}
