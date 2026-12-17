// Core's own actions a portal names (PORTAL_CORE_ACTIONS), by name: each contract's label and
// `mutates`, for their rows under "What Silas may do" (`MasterStore.view`, #1492). Its own module,
// since the contracts' modules import masters.ts.
import { OWN_ACTION_CONTRACTS } from '../automations/own-actions.ts'
import { NUDGE_OWNER_CONTRACTS } from '../nudges/owner-actions.ts'
import type { CoreContracts } from './masters.ts'

export const CORE_ACTION_CONTRACTS: CoreContracts = new Map(
  [...OWN_ACTION_CONTRACTS, ...NUDGE_OWNER_CONTRACTS].map((c) => [c.name, c]),
)
