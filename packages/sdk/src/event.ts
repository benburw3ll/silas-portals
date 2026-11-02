import type { z } from 'zod'
import { assertQualifiedName } from './names.ts'

/** An event a plugin publishes and widgets subscribe to over /v1/events. */
export interface EventContract<P extends z.ZodType = z.ZodType> {
  /** "<plugin>.<name>", like "usage.updated". */
  readonly topic: string
  readonly description: string
  readonly payload: P
  /**
   * Keep the latest payload and send it to widgets that subscribe later. True for state
   * ("usage.updated"), false for one-off news ("meal.logged").
   */
  readonly retain: boolean
}

export function defineEvent<P extends z.ZodType>(def: {
  topic: string
  description: string
  payload: P
  retain?: boolean
}): EventContract<P> {
  assertQualifiedName('Event', def.topic)
  return { ...def, retain: def.retain ?? true }
}
