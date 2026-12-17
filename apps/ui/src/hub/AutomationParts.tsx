// What the Automations page and its open row share (#159): the routes, and the words and tones
// for a run's outcome and a skip's reason.
import type { Tone } from '@silas/ui'
import { z } from 'zod'
import type { AutomationView, RunOutcome } from './api.ts'
import own from './AutomationsPage.module.css'
import { short } from './time.ts'

export const AUTOMATIONS = '/v1/automations'
export const at = (id: string) => `${AUTOMATIONS}/${encodeURIComponent(id)}`
/** When a run or a skip happened, in the hub's one short form (time.ts). */
export const when = (iso: string) => short(iso)

export const OUTCOME: Record<RunOutcome, { word: string; tone: Tone }> = {
  done: { word: 'Success', tone: 'good' },
  failed: { word: 'Failed', tone: 'bad' },
  loop: { word: 'Failed', tone: 'bad' },
  timeout: { word: 'Failed', tone: 'bad' },
}
export const OUTCOME_REASON: Partial<Record<RunOutcome, string>> = {
  loop: 'it kept triggering itself',
  timeout: 'it took too long',
}

/** Core's skip reasons (apps/core/src/automations/store.ts), in words. */
const SKIP_TEXT: Record<string, string> = {
  condition: 'a condition did not hold',
  cooldown: 'still cooling down',
  hourly: 'its hourly limit',
  global: 'the global limit',
  running: 'already running',
}
export const skipText = (r: string) => SKIP_TEXT[r] ?? r

/** Made by the owner (or approved from a proposal): listed under Yours, and can be deleted. */
export const ownerMade = (a: AutomationView) => a.source !== 'default' || a.owner === 'core'

export const Ok = z.unknown()

const DOT: Record<Tone, string | undefined> = {
  good: own.good,
  warn: own.warnTone,
  bad: own.bad,
  info: own.info,
  neutral: own.neutral,
}

export function Dot({ tone }: { tone: Tone }) {
  return <span className={`${own.dot ?? ''} ${DOT[tone] ?? ''}`} aria-hidden />
}
