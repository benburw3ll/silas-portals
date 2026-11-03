// The core endpoints the hub reads with its admin token, and their shapes. Actions go through
// the SDK's hooks; these are core's own routes (apps/core/README.md, "API").
import { useQuery } from '@tanstack/react-query'
import { OwnerProfile } from '@widgetbutler/sdk'
import type { CoreError } from '@widgetbutler/sdk/client'
import { useCore } from '@widgetbutler/sdk/react'
import { z } from 'zod'

export const AiUsage = z.object({
  ledger: z.enum(['core', 'legacy']),
  spend: z.object({
    today: z.number(),
    month: z.number(),
    total: z.number(),
    calls: z.number(),
    todayBySource: z.record(z.string(), z.number()),
  }),
  caps: z.object({
    dailyUsd: z.number(),
    monthlyUsd: z.number(),
    totalUsd: z.number(),
    callerDailyUsd: z.number(),
    warnPct: z.number(),
  }),
  reservedUsd: z.number(),
})

export const Profile = z.object({ profile: OwnerProfile, updatedAt: z.string().nullable() })

export const Actions = z.object({
  actions: z.array(
    z.object({ name: z.string(), description: z.string(), mutates: z.boolean(), tool: z.boolean() }),
  ),
})

export const Jobs = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      schedule: z.string(),
      running: z.boolean(),
      nextRunAt: z.string().nullable(),
      lastStatus: z.string().nullable(),
      lastFinishedAt: z.string().nullable(),
    }),
  ),
})

export const coreKey = (path: string) => ['wb-core', path] as const

/** GETs one of core's routes, cached like any query. */
export function useCoreGet<S extends z.ZodType>(path: string, schema: S) {
  const client = useCore()
  return useQuery<z.output<S>, CoreError>({
    queryKey: coreKey(path),
    queryFn: ({ signal }) => client.request('GET', path, schema, { signal }),
  })
}

export const usd = (n: number): string => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`
