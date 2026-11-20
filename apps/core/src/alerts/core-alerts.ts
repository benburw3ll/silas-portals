// Core's own alerts (ADR-0015), listed once: the running core's alert service (core.ts) and
// `cli alerts` (ops/alerts.ts) both take them after the portals', so the hub and the command line
// list and set the same ones.
import type { AlertDef } from '@silas/sdk'
import { AUTOMATION_ALERT, AUTOMATION_STOPPED } from '../automations/engine.ts'
import { BACK_ALERT } from '../telegram/back.ts'

export const CORE_ALERTS: readonly AlertDef[] = [BACK_ALERT, AUTOMATION_ALERT, AUTOMATION_STOPPED]
