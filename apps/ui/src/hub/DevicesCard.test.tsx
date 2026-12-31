// @vitest-environment jsdom
// Settings → Devices (#75) against an in-memory core: a name makes a code with its link and the
// time left, the paired devices list with their dates, and Revoke deletes one. Synthetic names.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicesCard, macName } from './DevicesCard.tsx'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Setup {
  step: string
  host: string | null
  link: string | null
}
const READY: Setup = { step: 'ready', host: 'hub.example.test', link: null }

/** `lifeMs`: how long a code the fake core makes holds. `setup`: what the network still misses. */
function fakeCore(lifeMs = 300_000, setup: Setup = READY) {
  const sent: string[] = []
  const at = { setup, refusal: null as string | null }
  let devices = [
    {
      id: 'tok_zorbulon',
      name: 'Zorbulon laptop',
      pairedAt: '2026-05-01T12:00:00.000Z',
      lastUsedAt: '2026-05-02T12:00:00.000Z',
      state: 'active',
      children: 2,
    },
  ]
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    sent.push(`${method} ${path}`)
    if (path === '/v1/devices/setup') {
      if (method === 'POST') {
        if (at.refusal !== null) {
          return Promise.resolve(json({ error: 'port_443_taken', message: at.refusal }, 409))
        }
        at.setup = READY
      }
      return Promise.resolve(json(at.setup))
    }
    if (path === '/v1/devices/pair' && method === 'POST') {
      const { name } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        name: string
      }
      return Promise.resolve(
        json(
          {
            code: 'ABCD-EFGH',
            name,
            expiresAt: new Date(Date.now() + lifeMs).toISOString(),
            link: 'https://hub.example.test/pair#ABCD-EFGH',
          },
          201,
        ),
      )
    }
    if (path === '/v1/devices/tok_zorbulon' && method === 'DELETE') {
      devices = []
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return Promise.resolve(
      json({
        devices,
        screens: at.setup.step === 'ready' ? { host: 'hub.example.test', port: 47100 } : null,
      }),
    )
  }
  /** The device that traded the code. */
  const arrive = (name: string, id: string) => {
    devices = [
      ...devices,
      {
        id,
        name,
        pairedAt: '2026-05-03T12:00:00.000Z',
        lastUsedAt: '2026-05-03T12:00:00.000Z',
        state: 'active',
        children: 0,
      },
    ]
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, sent, at, arrive }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DevicesCard (#75)', () => {
  it('pairs a device with a code and its link, lists the paired ones, and revokes one', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DevicesCard />
      </CoreProvider>,
    )
    expect(await screen.findByText('Zorbulon laptop')).toBeTruthy()
    fireEvent.change(await screen.findByLabelText(/Device name/), {
      target: { value: 'Zorbulon tablet' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }))
    const code = await screen.findByRole('status', { name: 'Pairing code' })
    expect(code.textContent).toContain('ABCD-EFGH')
    expect(code.textContent).toMatch(/[45]:\d\d left/)
    expect(code.textContent).toContain('https://hub.example.test/pair#ABCD-EFGH')

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => {
      expect(screen.getByText('No paired devices.')).toBeTruthy()
    })
    expect(core.sent).toContain('DELETE /v1/devices/tok_zorbulon')
  })

  it('stops its countdown once the code runs out (#1497)', async () => {
    const started = vi.spyOn(globalThis, 'setInterval')
    const stopped = vi.spyOn(globalThis, 'clearInterval')
    const core = fakeCore(1_200)
    render(
      <CoreProvider client={core.client}>
        <DevicesCard />
      </CoreProvider>,
    )
    fireEvent.change(await screen.findByLabelText(/Device name/), {
      target: { value: 'Zorbulon tablet' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }))
    await screen.findByRole('status', { name: 'Pairing code' })
    expect(
      await screen.findByText('That code ran out. Make another one.', {}, { timeout: 4_000 }),
    ).toBeTruthy()
    // Still shown, the card has stopped its own one-second tick.
    const ticks = started.mock.calls.flatMap(([, ms], i) =>
      ms === 1_000 ? [started.mock.results[i]?.value as unknown] : [],
    )
    expect(ticks).toHaveLength(1)
    expect(stopped.mock.calls.map(([id]) => id as unknown)).toContain(ticks[0])
  })
})

describe('Add a Mac (#1515)', () => {
  const show = (core: ReturnType<typeof fakeCore>) =>
    render(
      <CoreProvider client={core.client}>
        <DevicesCard />
      </CoreProvider>,
    )
  const buttons = () => screen.getAllByRole('button').map((b) => b.textContent)

  it.each([
    ['install', 'https://tailscale.com/download', 'Get Tailscale'],
    ['signIn', 'https://login.tailscale.com/a/zorbulon', 'Sign in'],
    ['certificates', 'https://login.tailscale.com/admin/dns', 'Open the DNS page'],
  ])('shows the %s step with its one button, which opens its page', async (step, link, name) => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    show(fakeCore(300_000, { step, host: null, link }))
    fireEvent.click(await screen.findByRole('button', { name }))
    expect(open).toHaveBeenCalledWith(link, '_blank', 'noopener')
    // Nothing to pair yet: no form, only the paired device's own Revoke.
    await screen.findByText('Zorbulon laptop')
    expect(buttons()).toEqual([name, 'Revoke'])
  })

  it('looks again when Tailscale gave no page to sign in on', async () => {
    const core = fakeCore(300_000, { step: 'signIn', host: null, link: null })
    show(core)
    const again = await screen.findByRole('button', { name: 'Check again' })
    core.at.setup = { step: 'serve', host: 'hub.example.test', link: null }
    fireEvent.click(again)
    expect(await screen.findByRole('button', { name: 'Add a Mac' })).toBeTruthy()
  })

  it('finishes the set-up, shows the code, and says when the Mac is paired', async () => {
    const core = fakeCore(300_000, { step: 'serve', host: 'hub.example.test', link: null })
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a Mac' }))
    const code = await screen.findByRole('status', { name: 'Pairing code' })
    expect(code.textContent).toContain('Code for Mac: ABCD-EFGH')
    expect(core.sent.filter((s) => s.startsWith('POST'))).toEqual([
      'POST /v1/devices/setup',
      'POST /v1/devices/pair',
    ])
    // Another device with a code of its own isn't the Mac.
    core.arrive('Zorbulon tablet', 'tok_tablet')
    expect(await screen.findByText('Zorbulon tablet', {}, { timeout: 4_000 })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Pairing code' })).toBeTruthy()
    core.arrive('Mac', 'tok_mac')
    expect(await screen.findByText('Mac is paired.', {}, { timeout: 4_000 })).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Pairing code' })).toBeNull()
  })

  it('says why core left Tailscale as it was, and makes no code', async () => {
    const core = fakeCore(300_000, { step: 'serve', host: 'hub.example.test', link: null })
    core.at.refusal = 'Something else is there.'
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a Mac' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Something else is there.')
    expect(core.sent).not.toContain('POST /v1/devices/pair')
  })

  it('gives a second Mac a name of its own', () => {
    expect(macName([])).toBe('Mac')
    expect(macName(['Mac', 'Zorbulon laptop', 'Mac 2'])).toBe('Mac 3')
  })
})
