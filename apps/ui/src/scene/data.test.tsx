// @vitest-environment jsdom
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { STATE_WORDS, stateOf, useSceneData } from './data.ts'
import { IDS, OLD_LIMIT, sceneCore } from './testing.ts'

afterEach(() => {
  cleanup()
})

describe('the scene’s reads (#390)', () => {
  it('lists every portal, takes the portal order whole past a belt limit, and reads nothing else', async () => {
    const { client, calls } = sceneCore()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CoreProvider client={client} queryClient={createQueryClient()}>
        {children}
      </CoreProvider>
    )
    const { result } = renderHook(() => useSceneData(), { wrapper })
    await waitFor(() => {
      expect(result.current.portals.map((p) => p.state.word)).toContain(STATE_WORDS.needsSetup)
    })
    expect(result.current.portals).toHaveLength(20)
    // Core still sends a limit of OLD_LIMIT; the order is read whole (ADR-0039).
    expect(OLD_LIMIT).toBeLessThan(IDS.length)
    expect(result.current.belt.map((p) => p.id)).toEqual(IDS)
    expect(result.current).not.toHaveProperty('limit')
    expect(result.current).not.toHaveProperty('style')
    expect(result.current.portals.find((p) => p.id === 'portal-a')?.glyph).toBe('lamp')
    expect(result.current.portals.find((p) => p.id === 'portal-c')?.state).toEqual({
      word: 'Set up in the hub',
      tone: 'warn',
      off: false,
    })
    expect(new Set(calls.map((c) => c.replace(/portals\/[^/]+\//, 'portals/<id>/')))).toEqual(
      new Set(['GET /v1/plugins', 'GET /v1/layout/scene', 'GET /v1/portals/<id>/glance/line']),
    )
  })

  it('reads a portal’s own line view in place of the free one, for its value and its setup word (#703)', async () => {
    const lineViews = { 'portal-a': 'today', 'portal-c': 'today' }
    const { client, calls } = sceneCore({ count: 3, views: true, lineViews })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CoreProvider client={client} queryClient={createQueryClient()}>
        {children}
      </CoreProvider>
    )
    const { result } = renderHook(() => useSceneData(), { wrapper })
    await waitFor(() => {
      expect(result.current.portals.map((p) => [p.id, p.value ?? p.state.word])).toEqual([
        ['portal-a', 'portal-a reading'],
        ['portal-b', 'portal-b reading'],
        ['portal-c', 'Set up in the hub'],
      ])
    })
    expect(calls).toContain('GET /v1/portals/portal-a/glance/today')
    expect(calls).not.toContain('GET /v1/portals/portal-a/glance/line')
    expect(calls).toContain('GET /v1/portals/portal-b/glance/line')
  })

  it('says Offline for every portal while core is down, and Not responding when failing', () => {
    const line = { state: 'failing', payload: null }
    expect(stateOf(line, false).word).toBe('Offline')
    expect(stateOf(line, true)).toEqual({ word: 'Not responding', tone: 'bad', off: false })
  })
})
