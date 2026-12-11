// @vitest-environment jsdom
// Presence's body (O46, docs/design/v1-screens.md section 10): "Find my phone" walked to Keep,
// Home and Away with the away time changed in place, the pause, what is kept behind its fold, the
// compact line, and no Places, Items, minutes or device pick in any state. Invented values only.
import { MockActionError } from '@silas/sdk/testing'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appleDevices,
  forget,
  kept,
  removeDevice,
  searchKeep,
  searchStart,
  searchStatus,
  setPaused,
  setSettings,
  updated,
  type Search,
  type SearchStep,
  type Status,
} from '../contract.ts'
import { compactOf } from '../ui/index.tsx'
import { SEARCH_POLL_MS } from '../ui/search.tsx'
import {
  ago,
  callsOf,
  coreOf,
  deviceOf,
  HOUR,
  KEPT,
  MIN,
  NOT_SET_UP,
  show,
  SIGNED_IN,
  statusOf,
} from './body-core.tsx'

afterEach(() => {
  cleanup()
})

const nowCard = () => screen.getByTestId('presence-now')
const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

describe("Presence's body", () => {
  it('shows one button while no device is named, and walks the search to Keep', async () => {
    let now = NOT_SET_UP
    const steps: SearchStep[] = ['turn-wifi-on', 'found']
    const core = coreOf(() => now)
      .handle(searchStart, (): Search => ({ step: 'turn-wifi-off' }))
      .handle(searchStatus, (): Search => ({ step: steps.shift() ?? 'found' }))
      .handle(searchKeep, ({ id }) => {
        now = statusOf({ since: null, devices: [{ id, seenAt: null }] })
        return now
      })
      .handle(appleDevices, () => ({ devices: [], readAt: null, failed: null }))
    show(core)
    const find = await screen.findByRole('button', { name: 'Find my phone' })
    // The one button in Now's place: no pause switch, no away time.
    expect(within(nowCard()).getAllByRole('button')).toEqual([find])
    expect(within(nowCard()).queryByRole('switch')).toBeNull()
    // Nothing reads the search before the press.
    await wait(SEARCH_POLL_MS + 200)
    expect(callsOf(core, searchStatus)).toEqual([])
    fireEvent.click(find)
    await screen.findByText('Turn Wi-Fi off on your phone.')
    await screen.findByText('Now turn it back on.', {}, { timeout: 3000 })
    await screen.findByText('Found it.', {}, { timeout: 3000 })
    // The finished steps are muted; the name is filled already.
    const name = screen.getByLabelText<HTMLInputElement>('Name')
    expect(name.value).toBe('Phone')
    expect(screen.getByText('Turn Wi-Fi off on your phone.').getAttribute('style')).toMatch(
      /text-muted/,
    )
    // At an ending step the body stops reading it.
    await wait(SEARCH_POLL_MS + 300)
    expect(callsOf(core, searchStatus)).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    await waitFor(() => {
      expect(callsOf(core, searchKeep)).toEqual([{ id: 'Phone' }])
    })
    // The body becomes Now: looking for the kept phone's first sighting.
    expect((await within(nowCard()).findByText('Looking')).closest('p')?.textContent).toBe(
      'Looking',
    )
    expect(nowCard().textContent).toMatch(/The first check runs within a minute\./)
    expect(nowCard().textContent).toMatch(/Phone not seen yet/)
    // Signed out of Apple: the device list was never asked for.
    expect(callsOf(core, appleDevices)).toEqual([])
  }, 15_000)

  it("says what to do in one plain line when a search can't finish, with Try again", async () => {
    const answers: SearchStep[] = ['none', 'turn-wifi-off']
    const core = coreOf(() => NOT_SET_UP)
      .handle(searchStart, (): Search => ({ step: answers.shift() ?? 'turn-wifi-off' }))
      .handle(searchStatus, (): Search => ({ step: 'rotating' }))
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Find my phone' }))
    expect((await screen.findByTestId('presence-search-stuck')).textContent).toBe(
      "No other device answers on this PC's network. Put the phone on the same Wi-Fi as this PC, then try again.",
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(
      () => {
        expect(screen.getByTestId('presence-search-stuck').textContent).toMatch(
          /^Your phone uses a new Wi-Fi address each time it joins\./,
        )
      },
      { timeout: 3000 },
    )
    expect(callsOf(core, searchStart)).toHaveLength(2)
    expect(callsOf(core, searchStatus)).toHaveLength(1)
  })

  it('offers a new search when "Found it." is kept past its three minutes, or one is already on', async () => {
    let start: () => Search = () => ({ step: 'turn-wifi-off' })
    const core = coreOf(() => NOT_SET_UP)
      .handle(searchStart, () => start())
      .handle(searchStatus, (): Search => ({ step: 'found' }))
      .handle(searchKeep, () => {
        throw new MockActionError(
          'nothing_found',
          'No device was found to keep: search again.',
          409,
        )
      })
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Find my phone' }))
    await screen.findByText('Found it.', {}, { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect((await screen.findByTestId('presence-search-stuck')).textContent).toBe(
      'That took longer than three minutes. Try again.',
    )
    // A search already on (one this body didn't start) is followed, not taken for no hub.
    start = () => {
      throw new MockActionError('busy', 'A search is already on.', 409)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Turn Wi-Fi off on your phone.')
    await screen.findByText('Found it.', {}, { timeout: 3000 })
    expect(screen.queryByText("That didn't reach the hub. Try again.")).toBeNull()
  }, 15_000)

  it('shows Home and Away, changes the away time in place, and pauses', async () => {
    let now = statusOf()
    const core = coreOf(() => now)
      .handle(setSettings, ({ awayAfterMinutes }) => {
        now = { ...now, awayAfterMinutes: awayAfterMinutes ?? now.awayAfterMinutes }
        return now
      })
      .handle(setPaused, ({ paused }) => {
        now = { ...now, paused }
        return now
      })
    show(core)
    const home = await within(await screen.findByTestId('presence-now')).findByText('Home')
    // The good tone at home; the since time beside it; the named device's last sighting.
    expect(home.getAttribute('style')).toMatch(/tone-good/)
    expect(nowCard().textContent).toMatch(/Homesince /)
    expect(nowCard().textContent).toMatch(/Away after 12 min off Wi-Fi/)
    expect(nowCard().textContent).toMatch(/Device A seen 2 min ago/)

    // The number is the control: Enter saves, Escape puts the old number back, leaving saves.
    const edit = () => {
      fireEvent.click(screen.getByRole('button', { name: /^Away after \d+ minutes\. Change$/ }))
      return screen.getByLabelText<HTMLInputElement>('Minutes off Wi-Fi before away')
    }
    let field = edit()
    expect(field.value).toBe('12')
    fireEvent.change(field, { target: { value: '30' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await screen.findByRole('button', { name: 'Away after 30 minutes. Change' })
    field = edit()
    fireEvent.change(field, { target: { value: '45' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Away after 30 minutes. Change' })).toBeTruthy()
    field = edit()
    fireEvent.change(field, { target: { value: '181' } })
    fireEvent.blur(field)
    field = edit()
    fireEvent.change(field, { target: { value: '20' } })
    fireEvent.blur(field)
    await screen.findByRole('button', { name: 'Away after 20 minutes. Change' })
    // Out of range or put back: never sent.
    expect(callsOf(core, setSettings)).toEqual([{ awayAfterMinutes: 30 }, { awayAfterMinutes: 20 }])

    // Away comes with presence.updated, in the neutral tone.
    now = { ...now, home: false, since: ago(HOUR / 2) }
    core.emit(updated, { at: new Date().toISOString() })
    const away = await within(nowCard()).findByText('Away')
    expect(away.getAttribute('style')).not.toMatch(/tone/)

    fireEvent.click(screen.getByRole('switch', { name: 'Pause' }))
    await within(nowCard()).findByText('Paused')
    expect(callsOf(core, setPaused)).toEqual([{ paused: true }])
    expect(nowCard().textContent).toMatch(/Nothing is looked for until you switch it back on\./)
    expect(screen.getByRole('switch', { name: 'Pause' }).getAttribute('aria-checked')).toBe('true')
  })

  it('keeps what is kept behind a closed fold, with Remove and Delete everything asking once', async () => {
    let now = statusOf()
    const core = coreOf(() => now)
      .handle(removeDevice, () => {
        now = NOT_SET_UP
        return now
      })
      .handle(forget, () => KEPT)
    show(core)
    const fold = await screen.findByRole('button', { name: /What is kept/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    // Closed, nothing of it is read.
    await within(nowCard()).findByText('Home')
    expect(callsOf(core, kept)).toEqual([])
    fireEvent.click(fold)
    await waitFor(() => {
      expect(screen.getByTestId('presence-kept').textContent).toMatch(
        /Sightings, a day at most: 4, .+ to .+\.Arrivals and departures: 2, .+ to .+\./,
      )
    })
    const recent = [...screen.getByTestId('presence-recent').querySelectorAll('li')]
    expect(recent.map((li) => li.textContent.split(' ')[0])).toEqual(['Arrived', 'Left'])

    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    expect(callsOf(core, forget)).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: 'Delete everything' })).getByRole('button', {
        name: 'Delete everything',
      }),
    )
    await waitFor(() => {
      expect(callsOf(core, forget)).toHaveLength(1)
    })

    const named = screen.getByRole('list', { name: 'Named devices' })
    fireEvent.click(within(named).getByRole('button', { name: 'Remove' }))
    const ask = screen.getByRole('alertdialog', { name: 'Remove Device A' })
    expect(ask.textContent).toMatch(/Presence looks for a phone again\./)
    expect(callsOf(core, removeDevice)).toEqual([])
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(callsOf(core, removeDevice)).toEqual([{ id: 'Device A' }])
    })
    // The body goes back to "Find my phone".
    await screen.findByRole('button', { name: 'Find my phone' })
  })

  it("says core's one line when the status read fails, never Loading for good", async () => {
    show(
      coreOf(() => {
        throw new MockActionError('disabled', 'Presence is switched off.', 409)
      }),
    )
    expect((await screen.findByTestId('presence-failed')).textContent).toBe(
      'Presence is switched off.',
    )
    expect(screen.queryAllByText('Loading…')).toEqual([])
    expect(screen.queryByTestId('presence-now')).toBeNull()
  })

  it('gives "since" its weekday once the owner’s midnight passes, with no event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      // The owner's zone is UTC in MockCore: two minutes to midnight on a Tuesday.
      vi.setSystemTime(new Date('2026-03-03T23:58:00.000Z'))
      const since = '2026-03-03T18:12:00.000Z'
      show(coreOf(() => statusOf({ home: false, since })))
      await within(await screen.findByTestId('presence-now')).findByText('Away')
      await waitFor(() => {
        expect(nowCard().textContent).toMatch(/Awaysince 6:12 PM/)
      })
      await act(() => vi.advanceTimersByTimeAsync(3 * MIN))
      await waitFor(() => {
        expect(nowCard().textContent).toMatch(/Awaysince Tue 6:12 PM/)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('says Home or Away and since when on the compact line, Paused, or Find my phone', () => {
    const time = () => '6:12 PM'
    expect(compactOf(statusOf(), false, time)).toEqual({
      value: 'Home',
      state: 'since 6:12 PM',
      tone: 'good',
    })
    expect(compactOf(statusOf({ home: false }), false, time)).toMatchObject({
      value: 'Away',
      tone: 'neutral',
    })
    expect(compactOf(statusOf({ paused: true }), false, time).state).toBe('Paused')
    expect(compactOf(NOT_SET_UP, false, time)).toEqual({
      value: '--',
      state: 'Find my phone',
      tone: 'neutral',
    })
  })

  it('has no Places, Items, minutes for Apple or device pick in any state', async () => {
    const signedIn = statusOf({ apple: SIGNED_IN })
    const states: Status[] = [
      NOT_SET_UP,
      statusOf(),
      signedIn,
      { ...signedIn, paused: true },
      statusOf({ apple: { state: 'reauth', since: null, endedAt: ago(HOUR) } }),
    ]
    for (const now of states) {
      const core = coreOf(() => now).handle(appleDevices, () => ({
        devices: [deviceOf()],
        readAt: new Date().toISOString(),
        failed: null,
      }))
      const view = show(core)
      await screen.findByTestId('presence-now')
      await waitFor(() => {
        expect(screen.queryAllByText('Loading…')).toEqual([])
      })
      fireEvent.click(screen.getByRole('button', { name: /What is kept/ }))
      expect(screen.queryAllByRole('combobox')).toEqual([])
      expect(screen.queryAllByRole('listbox')).toEqual([])
      expect(document.body.textContent).not.toMatch(
        /Places|Add place|Items|Add items|\bevery\b|Choose the phone|Pick the phone|Look for/,
      )
      view.unmount()
    }
  })
})
