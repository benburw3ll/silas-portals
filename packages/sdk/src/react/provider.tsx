import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { CoreError, type CoreClient } from '../client/client.ts'
import { NOT_SET_UP } from '../status.ts'

const CoreContext = createContext<CoreClient | null>(null)

/** A failure no retry passes: a 4xx, or a portal that isn't set up (its 503, #206). */
const lasting = (err: unknown): boolean =>
  err instanceof CoreError && ((err.status >= 400 && err.status < 500) || err.code === NOT_SET_UP)

/**
 * Query defaults for widgets: no refetch on focus (widgets sit on the desktop), data counts as
 * fresh for 15 s, and only failures that might pass on a retry (offline, 5xx) are retried, so a
 * portal that needs setup shows its step at once.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        staleTime: 15_000,
        retry: (failures, err) => failures < 2 && !lasting(err),
      },
    },
  })
}

export interface CoreProviderProps {
  client: CoreClient
  /** Defaults to createQueryClient(). */
  queryClient?: QueryClient
  children: ReactNode
}

/** Makes core available to the hooks below it. One per window. */
export function CoreProvider({ client, queryClient, children }: CoreProviderProps) {
  const [qc] = useState(() => queryClient ?? createQueryClient())
  return (
    <CoreContext value={client}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </CoreContext>
  )
}

export function useCore(): CoreClient {
  const client = useContext(CoreContext)
  if (client === null) throw new Error('useCore() needs a <CoreProvider> above it.')
  return client
}
