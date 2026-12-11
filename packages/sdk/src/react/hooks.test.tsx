// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineAction } from '../action.ts'
import type { CoreClient } from '../client/client.ts'
import { defineEvent } from '../event.ts'
import { MockActionError, MockCore } from '../testing/mock-core.ts'
import { useAction, useConnection, useHost, useLatest, useOwner, useQuery } from './hooks.ts'
import { CoreProvider, useCore } from './provider.tsx'

const history = defineAction({
  name: 'weight.history',
  description: 'x',
  input: z.object({ days: z.number().int() }),
  output: z.object({ count: z.number() }),
})
const logWeight = defineAction({
  name: 'weight.log',
  description: 'x',
  input: z.object({ lbs: z.number() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const logged = defineEvent({
  topic: 'weight.logged',
  description: 'x',
  payload: z.object({ lbs: z.number() }),
})

let clients: CoreClient[] = []
afterEach(() => {
  cleanup()
  for (const c of clients) c.close()
  clients = []
})

function setup(mock: MockCore) {
  const client = mock.client({ plugin: 'weight' })
  clients.push(client)
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CoreProvider client={client}>{children}</CoreProvider>
  )
  return { client, wrapper }
}

describe('useQuery', () => {
  it('loads an action’s result and refetches when its event arrives', async () => {
    let count = 3
    const mock = new MockCore().handle(history, () => ({ count }))
    mock.emit(logged, { lbs: 170 })
    const { wrapper } = setup(mock)
    const { result } = renderHook(() => useQuery(history, { days: 30 }, { refreshOn: [logged] }), {
      wrapper,
    })
    await waitFor(() => {
      expect(result.current.data).toEqual({ count: 3 })
    })
    // The retained event replayed on subscribe is old news: no refetch for it.
    await waitFor(() => {
      expect(mock.openSockets).toBe(1)
    })
    expect(mock.calls).toHaveLength(1)

    count = 4
    act(() => {
      mock.emit(logged, { lbs: 171 })
    })
    await waitFor(() => {
      expect(result.current.data).toEqual({ count: 4 })
    })
    expect(result.current.dataUpdatedAt).toBeGreaterThan(0)
  })

  it('refetches after a reconnect when the replayed event is newer than the data', async () => {
    let count = 3
    const mock = new MockCore().handle(history, () => ({ count }))
    mock.emit(logged, { lbs: 170 })
    const client = mock.client({ plugin: 'weight', retry: { minMs: 10, maxMs: 20 } })
    clients.push(client)
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CoreProvider client={client}>{children}</CoreProvider>
    )
    const { result } = renderHook(() => useQuery(history, { days: 30 }, { refreshOn: [logged] }), {
      wrapper,
    })
    await waitFor(() => {
      expect(result.current.data).toEqual({ count: 3 })
      expect(client.connection).toBe('open')
    })
    // Core restarts, and the data changes while the window isn't listening.
    act(() => {
      mock.disconnect({ stayDown: true })
    })
    await waitFor(() => {
      expect(client.connection).toBe('offline')
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    count = 5
    mock.emit(logged, { lbs: 172 })
    act(() => {
      mock.up()
    })
    await waitFor(() => {
      expect(result.current.data).toEqual({ count: 5 })
    })
    // Once: the reconnect's read, which the newer replay doesn't restart.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mock.calls).toHaveLength(2)
  })

  it('refetches after a reconnect on a screen whose clock runs a minute ahead of core', async () => {
    // TanStack stamps the data with Date.now(); the mock stamps events with core's own clock.
    const coreNow = Date.now.bind(Date)
    const ahead = vi.spyOn(Date, 'now').mockImplementation(() => coreNow() + 60_000)
    try {
      let count = 3
      const mock = new MockCore().handle(history, () => ({ count }))
      mock.emit(logged, { lbs: 170 })
      const client = mock.client({ plugin: 'weight', retry: { minMs: 10, maxMs: 20 } })
      clients.push(client)
      const wrapper = ({ children }: { children: ReactNode }) => (
        <CoreProvider client={client}>{children}</CoreProvider>
      )
      const { result } = renderHook(
        () => useQuery(history, { days: 30 }, { refreshOn: [logged] }),
        { wrapper },
      )
      await waitFor(() => {
        expect(result.current.data).toEqual({ count: 3 })
        expect(client.connection).toBe('open')
      })
      expect(mock.calls).toHaveLength(1)
      act(() => {
        mock.disconnect({ stayDown: true })
      })
      await waitFor(() => {
        expect(client.connection).toBe('offline')
      })
      count = 5
      mock.emit(logged, { lbs: 172 })
      act(() => {
        mock.up()
      })
      await waitFor(() => {
        expect(result.current.data).toEqual({ count: 5 })
      })
      // Once per reconnect.
      expect(mock.calls).toHaveLength(2)
    } finally {
      ahead.mockRestore()
    }
  })

  it('reports core’s error without retrying a 4xx', async () => {
    const mock = new MockCore().handle(history, () => {
      throw new MockActionError('no_data', 'Nothing logged yet.', 404)
    })
    const { wrapper } = setup(mock)
    const { result } = renderHook(() => useQuery(history, { days: 30 }), { wrapper })
    await waitFor(() => {
      expect(result.current.error?.code).toBe('no_data')
    })
    expect(mock.calls).toHaveLength(1)
  })

  it('reports a portal that needs setup at once: its 503 is no passing failure', async () => {
    const mock = new MockCore().handle(history, () => {
      throw new MockActionError('not_set_up', 'Connect the scale first.', 503)
    })
    const { wrapper } = setup(mock)
    const { result } = renderHook(() => useQuery(history, { days: 30 }), { wrapper })
    await waitFor(() => {
      expect(result.current.error?.code).toBe('not_set_up')
    })
    expect(mock.calls).toHaveLength(1)
  })

  it('reads again once the owner’s day turns, with no event, and not before', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      // The owner's zone is UTC in MockCore: two minutes to midnight.
      vi.setSystemTime(new Date('2026-03-03T23:58:00.000Z'))
      let count = 3
      const mock = new MockCore().handle(history, () => ({ count }))
      const { wrapper } = setup(mock)
      const { result } = renderHook(
        () => useQuery(history, { days: 30 }, { refreshOnDayTurn: true }),
        { wrapper },
      )
      await waitFor(() => {
        expect(result.current.data).toEqual({ count: 3 })
      })
      count = 4
      await act(() => vi.advanceTimersByTimeAsync(90_000))
      expect(mock.calls).toHaveLength(1)
      // Past midnight: the "today" it answered is yesterday now.
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      await waitFor(() => {
        expect(result.current.data).toEqual({ count: 4 })
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the owner once for every day-turn query: their checks poll core for nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.setSystemTime(new Date('2026-03-03T12:00:00.000Z'))
      const mock = new MockCore().handle(history, () => ({ count: 3 }))
      const fetched = vi.spyOn(mock, 'fetch')
      const profileReads = () =>
        fetched.mock.calls.filter(([input]) =>
          (input instanceof Request ? input.url : input.toString()).endsWith('/v1/profile'),
        ).length
      const { wrapper } = setup(mock)
      renderHook(
        () => [
          useQuery(history, { days: 30 }, { refreshOnDayTurn: true }),
          useQuery(history, { days: 7 }, { refreshOnDayTurn: true }),
        ],
        { wrapper },
      )
      await waitFor(() => {
        expect(profileReads()).toBe(1)
      })
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000))
      expect(profileReads()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('useAction', () => {
  it('runs an action and refreshes the queries it affects', async () => {
    let count = 1
    const mock = new MockCore()
      .handle(history, () => ({ count }))
      .handle(logWeight, () => {
        count++
        return { ok: true }
      })
    const { wrapper } = setup(mock)
    const { result } = renderHook(
      () => ({
        history: useQuery(history, { days: 7 }),
        log: useAction(logWeight, { invalidates: [history] }),
      }),
      { wrapper },
    )
    await waitFor(() => {
      expect(result.current.history.data).toEqual({ count: 1 })
    })
    await act(async () => {
      expect(await result.current.log.mutateAsync({ lbs: 170 })).toEqual({ ok: true })
    })
    await waitFor(() => {
      expect(result.current.history.data).toEqual({ count: 2 })
    })
  })
})

describe('useLatest, useConnection and useHost', () => {
  it('gives the retained value, then live ones, and tracks the connection', async () => {
    const mock = new MockCore()
    mock.emit(logged, { lbs: 170 })
    const { wrapper } = setup(mock)
    function Widget() {
      const latest = useLatest(logged)
      const host = useHost()
      return (
        <p>
          {host.plugin} {useConnection()} {latest?.payload.lbs ?? 'none'}
        </p>
      )
    }
    render(<Widget />, { wrapper })
    await screen.findByText('weight open 170')

    act(() => {
      mock.emit(logged, { lbs: 168 })
    })
    await screen.findByText('weight open 168')

    act(() => {
      mock.disconnect({ stayDown: true })
    })
    await screen.findByText('weight offline 168')
  })

  it('needs a provider', () => {
    expect(() => renderHook(() => useCore())).toThrow(/CoreProvider/)
  })
})

describe('useOwner', () => {
  it('reads the owner again within minutes, in a window that is never hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const mock = new MockCore()
      const { wrapper } = setup(mock)
      const { result } = renderHook(() => useOwner(), { wrapper })
      await waitFor(() => {
        expect(result.current?.timeZone).toBe('UTC')
      })
      // The owner travels and changes the zone in the hub's Settings; no event says so.
      mock.owner = { ...mock.owner, timeZone: 'Pacific/Auckland' }
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
      await waitFor(() => {
        expect(result.current?.timeZone).toBe('Pacific/Auckland')
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
