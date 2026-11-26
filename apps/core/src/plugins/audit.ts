// The call audit (ADR-0026, #157): one row per write and per refused call a portal or an
// automation made to another portal's action, and one per write and per refusal of core's actions
// a portal names (ADR-0037, ADR-0068 condition 9), door calls included; a read of those that
// succeeds leaves none. Metadata only, never the input, the output or an error's message, so
// nothing personal can land here. Rows go after 30 days (`core.auditTrim`).
import { and, asc, desc, eq, getTableColumns, gte, inArray, lt, notInArray } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { callAudit } from '../db/schema/core.ts'
import type { CallerKind } from './host.ts'

/** How long rows are kept. */
export const AUDIT_DAYS = 30
/** The most rows GET /v1/audit answers at once. */
export const MAX_AUDIT_ROWS = 500

export interface AuditRow {
  at: string
  /**
   * `plugin`, `automation` or `nudge`; any caller of core's actions a portal names (ADR-0037),
   * `http` for the owner's door with the portal's id (or `admin`), and `none` for no caller.
   */
  callerKind: CallerKind | 'none'
  callerId: string
  action: string
  /** `ok` or the error code. */
  outcome: string
  ms: number
  causeId: string
  depth: number
}

export class CallAudit {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async record(row: AuditRow): Promise<void> {
    await this.#db.orm.insert(callAudit).values(row)
  }

  /** The newest rows first, at most `limit`. */
  async newest(limit: number): Promise<AuditRow[]> {
    const c = getTableColumns(callAudit)
    const rows = await this.#db.orm
      .select({
        at: c.at,
        callerKind: c.callerKind,
        callerId: c.callerId,
        action: c.action,
        outcome: c.outcome,
        ms: c.ms,
        causeId: c.causeId,
        depth: c.depth,
      })
      .from(callAudit)
      .orderBy(desc(callAudit.id))
      .limit(Math.min(Math.max(1, Math.trunc(limit)), MAX_AUDIT_ROWS))
    return rows as AuditRow[]
  }

  /**
   * When each row of `action` (or of any of several) since `since` was written, oldest first,
   * leaving out the outcomes in `except`: the browser link's pace reads its past pages here, its
   * fetches and drawn reads together, so a restart keeps it.
   */
  async timesOf(
    action: string | readonly string[],
    since: string,
    except: readonly string[],
  ): Promise<number[]> {
    const rows = await this.#db.orm
      .select({ at: callAudit.at })
      .from(callAudit)
      .where(
        and(
          typeof action === 'string'
            ? eq(callAudit.action, action)
            : inArray(callAudit.action, [...action]),
          gte(callAudit.at, since),
          except.length === 0 ? undefined : notInArray(callAudit.outcome, [...except]),
        ),
      )
      .orderBy(asc(callAudit.at))
    return rows.map((r) => new Date(r.at).getTime())
  }

  /** Drops the rows older than AUDIT_DAYS; answers how many went. */
  async trim(now: Date): Promise<number> {
    const before = new Date(now.getTime() - AUDIT_DAYS * 86_400_000).toISOString()
    const gone = await this.#db.orm
      .delete(callAudit)
      .where(lt(callAudit.at, before))
      .returning({ id: callAudit.id })
    return gone.length
  }
}
