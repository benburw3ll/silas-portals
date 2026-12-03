// @vitest-environment jsdom
// The Devices card (O46, ADR-0086 decision 5): one row per Apple device with its battery, "here"
// or an age, Sound and Map; read when the body opens and on Refresh, never on a timer; no rows
// while signed out; a failure as one plain line in its row; paused, nothing that asks Apple
// does anything. Invented values only: Device A, Device B, Device C, at latitude 0, longitude 0.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { appleDevices, playSound, setPaused, status, type AppleDevices } from '../contract.ts'
import { ago, callsOf, coreOf, deviceOf, HOUR, show, SIGNED_IN, statusOf } from './body-core.tsx'

afterEach(() => {
  cleanup()
})

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/** Device A here, Device B located two hours ago away, Device C with no location or sound. */
const THREE: AppleDevices = {
  devices: [
    deviceOf(),
    deviceOf({
      id: 'apple-b',
      name: 'Device B',
      battery: null,
      here: false,
      locatedAt: ago(2 * HOUR),
    }),
    deviceOf({
      id: 'apple-c',
      name: '<b>Device C</b>',
      battery: 40,
      here: null,
      locatedAt: null,
      lat: null,
      lon: null,
      canSound: false,
    }),
  ],
  readAt: new Date().toISOString(),
  failed: null,
}

const rows = () => screen.getAllByTestId('presence-device')

describe('the Devices card', () => {
  it('lists the devices with battery, here and an age, sounds one on the press, and reads on Refresh only', async () => {
    let answerSound: (ok: boolean) => void = () => undefined
    const core = coreOf(() => statusOf({ apple: SIGNED_IN }))
      .handle(appleDevices, () => THREE)
      .handle(
        playSound,
        () =>
          new Promise<{ ok: boolean }>((resolve) => {
            answerSound = (ok) => {
              resolve({ ok })
            }
          }),
      )
    show(core)
    await waitFor(() => {
      expect(rows()).toHaveLength(3)
    })
    const [a, b, c] = rows()
    if (a === undefined || b === undefined || c === undefined) throw new Error('three rows')
    expect(a.textContent).toBe('Device A82%hereSound')
    expect(b.textContent).toBe('Device B-2 h agoSoundMap')
    // A device's name is outside text: shown as text, never as markup.
    expect(c.textContent).toBe('<b>Device C</b>40%not located')
    expect(c.querySelector('b')).toBeNull()
    expect(within(c).queryByRole('button')).toBeNull()
    // Map opens Apple's map site at the spot in the owner's browser; nothing before the press.
    const map = within(b).getByRole<HTMLAnchorElement>('link', { name: 'Device B on a map' })
    expect(map.href).toBe('https://maps.apple.com/?ll=0,0&q=Device%20B')
    expect(map.target).toBe('_blank')
    expect(map.rel).toBe('noreferrer noopener')
    expect(within(a).queryByRole('link')).toBeNull()

    fireEvent.click(within(a).getByRole('button', { name: 'Play a sound on Device A' }))
    await within(a).findByText('Sounding…')
    // One at a time: every Sound is off until Apple answers.
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', {
      name: /^Play a sound/,
    })) {
      expect(button.disabled).toBe(true)
    }
    answerSound(true)
    await within(a).findByText('Sound')
    expect(callsOf(core, playSound)).toEqual([{ deviceId: 'apple-a' }])
    expect(a.textContent).not.toMatch(/didn't answer/)

    // Read once on open; again only on Refresh, and never on a timer.
    await wait(1200)
    expect(callsOf(core, appleDevices)).toEqual([{ fresh: false }])
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(callsOf(core, appleDevices)).toEqual([{ fresh: false }, { fresh: true }])
    })
    expect(callsOf(core, status)).toHaveLength(1)
  }, 10_000)

  it('shows no rows and no Refresh while signed out, and asks Apple nothing', async () => {
    const core = coreOf(() => statusOf()).handle(appleDevices, () => THREE)
    show(core)
    const card = await screen.findByTestId('presence-devices')
    await within(card).findByText('Sign in to Apple below to list your devices.')
    expect(screen.queryAllByTestId('presence-device')).toEqual([])
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    await wait(200)
    expect(callsOf(core, appleDevices)).toEqual([])
  })

  it('says a failure in one plain line in its row, with no warning tone, and keeps the rows read last', async () => {
    const answers: AppleDevices[] = [THREE, { devices: [], readAt: null, failed: 'no_answer' }]
    const core = coreOf(() => statusOf({ apple: SIGNED_IN }))
      .handle(appleDevices, () => answers.shift() ?? THREE)
      .handle(playSound, () => ({ ok: false }))
    show(core)
    await waitFor(() => {
      expect(rows()).toHaveLength(3)
    })
    const [a] = rows()
    if (a === undefined) throw new Error('a row')
    fireEvent.click(within(a).getByRole('button', { name: 'Play a sound on Device A' }))
    const line = await within(a).findByText("Apple didn't answer.")
    // Announced politely, in the body's own text: no alert, no tone, no icon.
    expect(line.getAttribute('role')).toBe('status')
    expect(line.getAttribute('aria-live')).toBe('polite')
    expect(line.getAttribute('style')).toMatch(/color: var\(--wb-text\)/)
    expect(line.getAttribute('style')).not.toMatch(/tone|warn|bad|border|background/)
    expect(line.querySelector('svg, img')).toBeNull()
    expect(screen.queryAllByRole('alert')).toEqual([])

    // Apple not answering a Refresh: the rows stay, under one line.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const head = await screen.findByTestId('presence-devices-failed')
    expect(head.textContent).toBe("Apple didn't answer. Refresh tries again.")
    expect(head.getAttribute('style')).not.toMatch(/tone|warn|bad/)
    expect(rows()).toHaveLength(3)
  })

  it('keeps the rows while paused, with Refresh, Sound and Map shown without their action', async () => {
    let now = statusOf({ apple: SIGNED_IN })
    const core = coreOf(() => now)
      .handle(appleDevices, () => THREE)
      .handle(playSound, () => ({ ok: true }))
      .handle(setPaused, ({ paused }) => {
        now = { ...now, paused }
        return now
      })
    show(core)
    await waitFor(() => {
      expect(rows()).toHaveLength(3)
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Pause' }))
    await within(screen.getByTestId('presence-now')).findByText('Paused')
    expect(rows()).toHaveLength(3)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' }).disabled).toBe(true)
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', {
      name: /^Play a sound/,
    })) {
      expect(button.disabled).toBe(true)
    }
    expect(screen.queryAllByRole('link')).toEqual([])
    expect(within(rows()[1] ?? document.body).getByText('Map')).toBeTruthy()
    expect(callsOf(core, appleDevices)).toHaveLength(1)
    expect(callsOf(core, playSound)).toEqual([])
  })
})
