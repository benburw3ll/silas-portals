// React hooks over CoreClient. Queries and mutations go through TanStack Query, so caching,
// deduping and retries come from there; events invalidate queries instead of polling.
import {
  useMutation,
  useQueryClient,
  useQuery as useTanstackQuery,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import type { ActionContract } from '../action.ts'
import { Units, type OwnerInfo } from '../profile.ts'
import type { CoreError, EventInfo } from '../client/client.ts'
import type { ConnectionStatus } from '../client/socket.ts'
import type { EventContract } from '../event.ts'
import { useCore } from './provider.tsx'

/** Every query of an action starts with this, so one event can refresh them all. */
export const actionKey = (action: ActionContract) => ['wb', action.name] as const

/** The event socket's state. "offline" means data may be stale: show a StaleBadge. */
export function useConnection(): ConnectionStatus {
  const client = useCore()
  return useSyncExternalStore(
    (onChange) => client.events.onStatus(onChange),
    () => client.events.status,
  )
}

const OwnerResponse = z.object({
  profile: z.object({ name: z.string(), timeZone: z.string(), units: Units }),
})

/** How often a shown window reads the owner again: no event says the profile changed. */
const OWNER_EVERY_MS = 5 * 60_000

/**
 * The owner's name, time zone and units, for showing times and amounts their way; undefined
 * until loaded. Any window's token may read them. Read again every few minutes while the window
 * is shown: a body kept open beside the console is never hidden, so the refetch on being shown
 * again never reaches it, and a time zone changed in the hub would otherwise stay old there.
 */
export function useOwner(): OwnerInfo | undefined {
  return useOwnerQuery(true, true)
}

/**
 * useOwner's read. Off (`enabled` false), it fetches nothing and gives what is cached; without
 * `poll` it reads on mount when stale but adds no timer of its own. TanStack runs one interval
 * per observer, so a reader that polled would send its own read every few minutes.
 */
function useOwnerQuery(enabled: boolean, poll: boolean): OwnerInfo | undefined {
  const client = useCore()
  const q = useTanstackQuery({
    queryKey: ['wb-owner'],
    queryFn: ({ signal }) => client.request('GET', '/v1/profile', OwnerResponse, { signal }),
    staleTime: OWNER_EVERY_MS,
    refetchInterval: poll ? OWNER_EVERY_MS : false,
    enabled,
  })
  return q.data?.profile
}

/** How often a query that reads again at the day turn checks the owner's day. */
const DAY_CHECK_MS = 60_000

/** Where this window's core is, which plugin it belongs to, and whether core is reachable. */
export function useHost(): {
  baseUrl: string
  plugin: string | null
  connection: ConnectionStatus
} {
  const client = useCore()
  const connection = useConnection()
  return { baseUrl: client.baseUrl, plugin: client.plugin, connection }
}

export interface UseQueryOptions {
  /** Refetch when one of these events arrives; replayed old values don't count. */
  refreshOn?: readonly EventContract[]
  enabled?: boolean
  /** Poll as well, for data no event announces. */
  refetchIntervalMs?: number
  /**
   * Read again when the window comes back into focus or into view (off by default,
   * CoreProvider): for data that changes elsewhere, such as in the owner's browser, which no
   * event announces.
   */
  refetchOnWindowFocus?: boolean
  /**
   * Read again once the owner's day turns (midnight in their time zone): for an answer that says
   * what "today" is, which no event announces when nothing was written. Checked once a minute, so
   * a window kept open overnight, or a machine that slept through midnight, catches up within a
   * minute.
   */
  refreshOnDayTurn?: boolean
}

/**
 * Loads an action's result. `dataUpdatedAt` says how fresh it is; pass it to a StaleBadge
 * along with useConnection().
 */
export function useQuery<C extends ActionContract>(
  action: C,
  input: z.input<C['input']>,
  opts: UseQueryOptions = {},
): UseQueryResult<z.output<C['output']>, CoreError> {
  const client = useCore()
  const queryClient = useQueryClient()
  const result = useTanstackQuery<z.output<C['output']>, CoreError>({
    queryKey: [...actionKey(action), input],
    queryFn: ({ signal }) => client.call(action, input, { signal }),
    enabled: opts.enabled ?? true,
    refetchInterval: opts.refetchIntervalMs ?? false,
    ...(opts.refetchOnWindowFocus === undefined
      ? {}
      : { refetchOnWindowFocus: opts.refetchOnWindowFocus }),
  })
  const { refreshOn } = opts
  const topics = (refreshOn ?? []).map((e) => e.topic).join(' ')
  useEffect(() => {
    if (topics === '') return
    const offs = topics.split(' ').map((topic) =>
      client.events.subscribe(topic, (msg) => {
        // A replayed value is old news, unless it is newer than the data (a widget opened again
        // after missing it). The data's time is this screen's clock and the event's is core's,
        // so a reconnect reads again below without comparing them, and a replay never restarts
        // a read already running.
        const at = msg.at.getTime()
        void queryClient.invalidateQueries(
          {
            queryKey: actionKey(action),
            ...(msg.retained
              ? { predicate: (q) => q.state.dataUpdatedAt > 0 && q.state.dataUpdatedAt < at }
              : {}),
          },
          msg.retained ? { cancelRefetch: false } : {},
        )
      }),
    )
    // Read again once after every reconnect (not the first connect: the query was just read).
    // What changed while this window wasn't listening comes back only as replays, and a paired
    // screen whose clock runs ahead would count those as older than its data.
    let last = client.events.status
    offs.push(
      client.events.onStatus((status) => {
        if (status === 'open' && last === 'offline') {
          // Never cancel a read another window's listener just started: one read per reconnect.
          void queryClient.invalidateQueries(
            { queryKey: actionKey(action) },
            { cancelRefetch: false },
          )
        }
        last = status
      }),
    )
    return () => {
      for (const off of offs) off()
    }
  }, [client, queryClient, action, topics])
  const onFocus = opts.refetchOnWindowFocus === true
  useEffect(() => {
    // TanStack reads again when the page comes back into view; a desktop window that stays in
    // view while the owner works in another app only gets `focus` when they come back.
    if (!onFocus) return
    const again = () => {
      void queryClient.invalidateQueries({ queryKey: actionKey(action) })
    }
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('focus', again)
    }
  }, [onFocus, queryClient, action])
  const dayTurn = opts.refreshOnDayTurn === true
  // The owner's zone, read once: the check polls nothing (useOwner, where a body uses it, does).
  const timeZone = useOwnerQuery(dayTurn, false)?.timeZone
  const readAt = result.dataUpdatedAt
  useEffect(() => {
    // Never the browser's own zone: until the owner's is known, nothing is checked.
    if (!dayTurn || timeZone === undefined || readAt === 0) return
    const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone })
    // A read in a day's first minute counts as the day before's, so a clock a little ahead of
    // core's (a screen's) still gets the new day's answer at the next check.
    const read = dayOf.format(readAt - DAY_CHECK_MS)
    const timer = setInterval(() => {
      if (dayOf.format(Date.now()) !== read) {
        void queryClient.invalidateQueries({ queryKey: actionKey(action) })
      }
    }, DAY_CHECK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [dayTurn, timeZone, readAt, queryClient, action])
  return result
}

export interface UseActionOptions {
  /** Refetch these actions' queries once this one succeeds. */
  invalidates?: readonly ActionContract[]
}

/** Runs an action that changes something: `mutate(input)` or `await mutateAsync(input)`. */
export function useAction<C extends ActionContract>(
  action: C,
  opts: UseActionOptions = {},
): UseMutationResult<z.output<C['output']>, CoreError, z.input<C['input']>> {
  const client = useCore()
  const queryClient = useQueryClient()
  return useMutation<z.output<C['output']>, CoreError, z.input<C['input']>>({
    mutationFn: (input) => client.call(action, input),
    onSuccess: async () => {
      await Promise.all(
        (opts.invalidates ?? []).map((a) =>
          queryClient.invalidateQueries({ queryKey: actionKey(a) }),
        ),
      )
    },
  })
}

/** Calls `listener` for each event, the retained one first. The listener may change freely. */
export function useEvent<P extends z.ZodType>(
  event: EventContract<P>,
  listener: (payload: z.output<P>, info: EventInfo) => void,
): void {
  const client = useCore()
  const latest = useRef(listener)
  useEffect(() => {
    latest.current = listener
  })
  useEffect(
    () =>
      client.subscribe(event, (payload, info) => {
        latest.current(payload, info)
      }),
    [client, event],
  )
}

/** The event's last payload and when it was published; null until one arrives. */
export function useLatest<P extends z.ZodType>(
  event: EventContract<P>,
): { payload: z.output<P>; at: Date } | null {
  const [value, setValue] = useState<{ payload: z.output<P>; at: Date } | null>(null)
  useEvent(event, (payload, info) => {
    setValue({ payload, at: info.at })
  })
  return value
}
