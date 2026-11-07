import { describe, expect, it } from 'vitest'
import { DockSaved, Layout } from './api.ts'

describe('the layout schemas', () => {
  it('read core’s GET /v1/layout, before and after the shell reports monitors', () => {
    const base = {
      widgets: [{ widget: 'zorb', locked: true, cluster: 'mind', positions: [] }],
      dock: { monitor: 'primary', edge: 'right', gap: 0 },
      monitors: null,
      defaultClusters: { hue: 'home' },
    }
    expect(Layout.parse(base).widgets[0]?.cluster).toBe('mind')
    const reported = Layout.parse({
      ...base,
      monitors: {
        setup: 'setup-1',
        monitors: [{ key: 'mon-a', primary: true, work: { w: 1000, h: 600 }, scale: 1 }],
        updatedAt: '2026-11-07T00:00:00.000Z',
      },
    })
    expect(reported.monitors?.monitors[0]?.work).toEqual({ w: 1000, h: 600 })
    expect(() =>
      Layout.parse({ ...base, widgets: [{ widget: 'zorb', cluster: 'attic' }] }),
    ).toThrow()
    expect(DockSaved.parse({ dock: { monitor: 'mon-a', edge: 'left', gap: 4 } }).dock.edge).toBe(
      'left',
    )
  })
})
