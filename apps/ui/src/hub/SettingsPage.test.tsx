// @vitest-environment jsdom
// The Settings page's hotkeys (#504) against an in-memory core: the shell's report says another
// app holds the bar's keys, and a change saves through PATCH /v1/layout/hotkeys.
import { CoreClient, CoreError } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ABOUT_ME_FACTS, ABOUT_ME_LINE } from './aboutMe.ts'
import { coreKey } from './api.ts'
import { chordOf, HotkeysCard, profileRefusal, SettingsPage } from './SettingsPage.tsx'

type State = 'ok' | 'taken' | null

function fakeCore(
  status: { bar: State; toggle: State; finding?: State },
  keys: { bar: string; finding?: string } = { bar: 'Super+Shift+Space' },
) {
  let hotkeys: Record<string, string> = keys
  const patches: unknown[] = []
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (path === '/v1/layout/hotkeys' && typeof init?.body === 'string') {
      const patch = JSON.parse(init.body) as typeof hotkeys
      patches.push(patch)
      // As core's layout routes refuse: a message, and no path (#814).
      if (Object.values(patch).some((keys) => !keys.includes('+'))) {
        const message = 'Layout setting: modifiers and a key, such as Super+Shift+Space.'
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'invalid_request', issues: [{ message }] }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      hotkeys = { ...hotkeys, ...patch }
      return Promise.resolve(json({ hotkeys }))
    }
    return Promise.resolve(
      json({
        widgets: [],
        dock: { monitor: 'primary', edge: 'right', gap: 0 },
        monitors: null,
        defaultClusters: {},
        hotkeys,
        hotkeyStatus: { ...status, updatedAt: null },
      }),
    )
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), patches }
}

afterEach(cleanup)

describe('the Settings page hotkeys', () => {
  it("says the bar's keys are taken, and saves new ones", async () => {
    const core = fakeCore({ bar: 'taken', toggle: 'ok' })
    render(
      <CoreProvider client={core.client}>
        <HotkeysCard />
      </CoreProvider>,
    )
    const field = await screen.findByRole('textbox', { name: /Prompt/ })
    expect((field as HTMLInputElement).value).toBe('Super+Shift+Space')
    expect(screen.getAllByText('Taken by another app')).toHaveLength(1)
    expect(screen.getByText('Super+Shift+W')).toBeTruthy()
    fireEvent.change(field, { target: { value: 'Ctrl+Alt+K' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use these keys' }))
    await waitFor(() => {
      expect(core.patches).toEqual([{ bar: 'Ctrl+Alt+K' }])
    })
    // Read again after the save: the shell's report still says taken, and the page says so.
    expect(await screen.findByText('Saved.')).toBeTruthy()
    expect(screen.getAllByText('Taken by another app')).toHaveLength(1)
  })

  it('keeps the page and says why when core refuses the keys (#814)', async () => {
    const core = fakeCore({ bar: 'ok', toggle: 'ok' })
    render(
      <CoreProvider client={core.client}>
        <HotkeysCard />
      </CoreProvider>,
    )
    const field = await screen.findByRole('textbox', { name: /Prompt/ })
    fireEvent.change(field, { target: { value: 'F' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use these keys' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Modifiers and a key, such as Super+Shift+Space.')
    expect((field as HTMLInputElement).value).toBe('F')
  })

  it("says so for the desktop's own keys too", async () => {
    const core = fakeCore({ bar: 'ok', toggle: 'taken' })
    render(
      <CoreProvider client={core.client}>
        <HotkeysCard />
      </CoreProvider>,
    )
    const line = await screen.findByText('Super+Shift+W')
    expect(line.parentElement?.textContent).toContain('Taken by another app')
  })

  it("saves the finding box's keys and says when they're taken (#505)", async () => {
    const core = fakeCore(
      { bar: 'ok', toggle: 'ok', finding: 'taken' },
      { bar: 'Super+Shift+Space', finding: 'Super+Shift+F' },
    )
    render(
      <CoreProvider client={core.client}>
        <HotkeysCard />
      </CoreProvider>,
    )
    const field = await screen.findByRole('textbox', { name: /Save a finding/ })
    expect((field as HTMLInputElement).value).toBe('Super+Shift+F')
    expect(screen.getAllByText('Taken by another app')).toHaveLength(1)
    fireEvent.change(field, { target: { value: 'Ctrl+Alt+F' } })
    const form = field.closest('form') as HTMLElement
    fireEvent.click(within(form).getByRole('button', { name: 'Use these keys' }))
    await waitFor(() => {
      expect(core.patches).toEqual([{ finding: 'Ctrl+Alt+F' }])
    })
  })
})

describe('a refused profile save (#819)', () => {
  const refused = (issues: unknown[]) =>
    new CoreError(400, 'invalid_request', 'An invented request line.', issues as never)

  it("names the fields by their labels, each once, and else says core's words", () => {
    const issues = [
      { path: ['timeZone'], message: 'a' },
      { path: ['location', 'lat'], message: 'b' },
      { path: ['exportFolders', 0], message: 'c' },
      { path: ['exportFolders', 1], message: 'c' },
    ]
    expect(profileRefusal(refused(issues))).toBe('Check: Time zone, Latitude, Export folders.')
    expect(profileRefusal(refused([{ path: ['zorbulon'], message: 'An invented refusal.' }]))).toBe(
      'An invented refusal.',
    )
    expect(profileRefusal(refused([]))).toBe('An invented request line.')
  })
})

describe('a hotkey pressed in its field (#868)', () => {
  const press = (code: string, held: string[]) => ({
    code,
    ctrlKey: held.includes('ctrl'),
    altKey: held.includes('alt'),
    shiftKey: held.includes('shift'),
    metaKey: held.includes('meta'),
  })

  it("writes the chord in core's words: a letter, a digit, Space and a function key", () => {
    expect(chordOf(press('KeyK', ['ctrl', 'alt']))).toBe('Ctrl+Alt+K')
    expect(chordOf(press('Digit1', ['meta', 'shift']))).toBe('Super+Shift+1')
    expect(chordOf(press('Space', ['meta', 'shift']))).toBe('Super+Shift+Space')
    expect(chordOf(press('F9', ['alt']))).toBe('Alt+F9')
  })

  it('leaves the field its own keys: typing, Ctrl with one key, Tab and a modifier alone', () => {
    expect(chordOf(press('KeyK', []))).toBeNull()
    expect(chordOf(press('KeyV', ['ctrl']))).toBeNull()
    expect(chordOf(press('Tab', ['alt']))).toBeNull()
    expect(chordOf(press('ShiftLeft', ['ctrl', 'shift']))).toBeNull()
    expect(chordOf(press('KeyZ', ['ctrl', 'shift']))).toBeNull()
    expect(chordOf(press('KeyK', ['ctrl', 'shift']))).toBe('Ctrl+Shift+K')
  })

  it('fills the field, and the save sends it', async () => {
    const core = fakeCore({ bar: 'ok', toggle: 'ok' })
    render(
      <CoreProvider client={core.client}>
        <HotkeysCard />
      </CoreProvider>,
    )
    const field = await screen.findByRole('textbox', { name: /Prompt/ })
    fireEvent.keyDown(field, { code: 'KeyK', key: 'k', ctrlKey: true, altKey: true })
    expect((field as HTMLInputElement).value).toBe('Ctrl+Alt+K')
    fireEvent.click(screen.getByRole('button', { name: 'Use these keys' }))
    await waitFor(() => {
      expect(core.patches).toEqual([{ bar: 'Ctrl+Alt+K' }])
    })
  })
})

describe('the Settings page profile', () => {
  it('reads again what the profile changes once it saves: automations, nudges and Silas', async () => {
    const units = { weight: 'kg', length: 'cm', temperature: 'c' }
    let profile = { name: 'Zorb', timeZone: 'UTC', units, aboutMe: '', location: null }
    const fetch: typeof globalThis.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      if (path === '/v1/profile' && init?.method === 'PATCH' && typeof init.body === 'string') {
        profile = { ...profile, ...(JSON.parse(init.body) as object) }
        return Promise.resolve(json({ profile, updatedAt: '2030-01-01T00:00:00.000Z' }))
      }
      if (path === '/v1/profile') return Promise.resolve(json({ profile, updatedAt: null }))
      return Promise.resolve(json({ widgets: [], monitors: null, defaultClusters: {} }))
    }
    const queryClient = new QueryClient()
    // What other pages read and keep: a sun automation's "needs a location", a nudge's next start
    // in the owner's time zone, Silas's prompt with the owner's name.
    const reads = ['/v1/automations', '/v1/nudges', '/v1/assistant']
    for (const path of reads) queryClient.setQueryData(coreKey(path), { cached: true })
    render(
      <CoreProvider
        client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}
        queryClient={queryClient}
      >
        <SettingsPage />
      </CoreProvider>,
    )
    fireEvent.change(await screen.findByLabelText('Latitude (optional)'), {
      target: { value: '51.5' },
    })
    fireEvent.change(screen.getByLabelText('Longitude (optional)'), { target: { value: '0.1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved.')).toBeTruthy()
    expect(reads.map((path) => queryClient.getQueryState(coreKey(path))?.isInvalidated)).toEqual([
      true,
      true,
      true,
    ])
  })

  it('says the one About me sentence by its box, and points at Memory once it became facts (#1440)', async () => {
    const units = { weight: 'kg', length: 'cm', temperature: 'c' }
    const profile = {
      name: 'Zorb',
      timeZone: 'UTC',
      units,
      aboutMe: 'Likes zorbs.',
      location: null,
    }
    for (const converted of [false, true]) {
      const fetch: typeof globalThis.fetch = (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
        if (path === '/v1/profile') return Promise.resolve(json({ profile, updatedAt: null }))
        if (path === '/v1/assistant') {
          return Promise.resolve(json({ settings: { aboutMe: true, aboutMeConverted: converted } }))
        }
        return Promise.resolve(json({ widgets: [], monitors: null, defaultClusters: {} }))
      }
      render(
        <CoreProvider client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}>
          <SettingsPage />
        </CoreProvider>,
      )
      if (converted) {
        expect(await screen.findByText(ABOUT_ME_FACTS)).toBeTruthy()
        expect(screen.getByRole('link', { name: 'Open Memory' }).getAttribute('href')).toBe(
          '#/memory',
        )
        expect(screen.queryByLabelText(/^About me/)).toBeNull()
      } else {
        const box = await screen.findByLabelText(/^About me/)
        expect((box as HTMLTextAreaElement).value).toBe('Likes zorbs.')
        expect(screen.getByText(ABOUT_ME_LINE)).toBeTruthy()
        expect(screen.queryByText(/sent only when a feature asks/)).toBeNull()
      }
      cleanup()
    }
  })
})
