// @vitest-environment jsdom
// The PC activity widget (#510): today's minutes by group, the app in front, the pause switch,
// the app list, what is kept, and "Delete everything" behind a confirmation. Invented values only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { forget, listApps, saveApp, setPaused, today } from '../contract.ts'
import Widget, { minutesText } from '../ui/index.tsx'

afterEach(() => {
  cleanup()
})

const day = (paused = false): z.input<typeof today.output> => ({
  day: '2026-03-02',
  groups: [
    { id: 'grp-aaaaaaaa', label: 'Zorbulon focus', minutes: 65 },
    { id: 'grp-bbbbbbbb', label: 'Zorbulon drift', minutes: 12 },
  ],
  otherMinutes: 3,
  current: paused ? null : { appId: 'app-aaaaaaaa', label: 'App A' },
  paused,
})

const setup: z.input<typeof listApps.output> = {
  apps: [{ id: 'app-aaaaaaaa', label: 'App A', groupId: 'grp-aaaaaaaa', exes: ['app-a.exe'] }],
  groups: [
    { id: 'grp-aaaaaaaa', label: 'Zorbulon focus' },
    { id: 'grp-bbbbbbbb', label: 'Zorbulon drift' },
  ],
  settings: { paused: false, titles: false, idleAfterMinutes: 5 },
  kept: {
    spans: { count: 4, oldest: '2026-03-02T09:00:00.000Z', newest: '2026-03-02T10:00:00.000Z' },
    titles: { count: 0, oldest: null, newest: null },
  },
}

function show(core: MockCore) {
  return render(
    <CoreProvider client={core.client({ plugin: 'activity' })}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the PC activity widget', () => {
  it("shows today's minutes by group, the app in front and what is kept", async () => {
    show(new MockCore().handle(today, () => day()).handle(listApps, () => setup))
    expect(await screen.findByText('1 h 5 min')).toBeTruthy()
    expect(screen.getByText('12 min')).toBeTruthy()
    expect(screen.getByText('In front: App A')).toBeTruthy()
    expect(screen.getByTestId('activity-kept').textContent).toContain(
      'App time, kept 400 days: 4 records',
    )
    expect(minutesText(0)).toBe('0 min')
  })

  it('pauses at once, and names an app by its executable', async () => {
    const core = new MockCore()
      .handle(today, () => day())
      .handle(listApps, () => setup)
      .handle(setPaused, ({ paused }) => ({ ...setup.settings, paused }))
      .handle(saveApp, () => ({ id: 'app-bbbbbbbb' }))
    show(core)
    await screen.findByText('In front: App A')
    fireEvent.click(screen.getByRole('switch', { name: 'Pause' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === setPaused.name)?.input).toEqual({ paused: true })
    })
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'App B' } })
    fireEvent.change(screen.getByLabelText('Executable'), { target: { value: 'app-b.exe' } })
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'grp-bbbbbbbb' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add app' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === saveApp.name)?.input).toEqual({
        label: 'App B',
        groupId: 'grp-bbbbbbbb',
        exes: ['app-b.exe'],
      })
    })
  })

  it('asks before "Delete everything"', async () => {
    const core = new MockCore()
      .handle(today, () => day())
      .handle(listApps, () => setup)
      .handle(forget, () => ({ spans: 4, titles: 0 }))
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete everything' }))
    expect(screen.getByText(/The apps, groups and settings stay/)).toBeTruthy()
    expect(core.calls.some((c) => c.action === forget.name)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === forget.name)).toHaveLength(1)
    })
  })
})
