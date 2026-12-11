// @vitest-environment jsdom
// The Echo widget (#493): before pairing, Pair and then the QR with the manual code; once paired,
// the controllers, the switches with their toggles, add and remove, and "Forget pairing" behind a
// confirmation; tokens only, no colour values. Invented values only.
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addSaying,
  addSwitch,
  forgetPairing,
  pair,
  removeSaying,
  removeSwitch,
  say,
  sayings,
  setAdapter,
  setSwitch,
  status,
  switches,
  type Status,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

afterEach(() => {
  cleanup()
})

/** 21 rows of "0"/"1", a finder pattern in the corner; not a real code. */
const MODULES = Array.from({ length: 21 }, (_, y) =>
  y === 0 ? '1111111' + '0'.repeat(14) : '1' + '0'.repeat(19) + '1',
)
/** Every adapter, two to pick from: invented names. */
const network: Status['network'] = {
  adapters: ['Example Adapter 1', 'Example Adapter 2'],
  pinned: null,
  missing: false,
}
const unpaired: Status = {
  state: 'needs-setup',
  controllers: 0,
  paired: [],
  switches: 0,
  network,
}
const pairing: Status = {
  ...unpaired,
  pairing: {
    code: '0000-000-0000',
    qr: 'MT:EXAMPLE000000000000',
    closesAt: '2026-01-02T03:19:05.000Z',
    modules: MODULES,
  },
}
const paired: Status = {
  state: 'ready',
  controllers: 1,
  paired: [{ label: 'Example controller', vendorId: 65521 }],
  switches: 2,
  network,
}

function show(core: MockCore, wrap: (n: ReactNode) => ReactNode = (n) => n) {
  return render(
    <CoreProvider client={core.client({ plugin: 'echo' })}>{wrap(<Widget />)}</CoreProvider>,
  )
}

const list = (on: Record<string, boolean>): z.input<typeof switches.output> => ({
  choices: [
    { id: 'sw-aaaaaaaa', label: 'Switch A' },
    { id: 'sw-bbbbbbbb', label: 'Switch B' },
  ].filter((c) => c.id in on),
  on,
})

describe('the Echo widget', () => {
  it('before pairing: Pair, then the QR drawn as SVG and the manual code', async () => {
    let now = unpaired
    const core = new MockCore()
      .handle(status, () => now)
      .handle(switches, () => list({}))
      .handle(pair, () => {
        now = pairing
        return now
      })
    const { container } = show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    await screen.findByRole('img', { name: 'Pairing QR code' })
    expect(screen.getByText('0000-000-0000')).toBeTruthy()
    expect(screen.getByText(/Add Device, Matter, then scan this code/)).toBeTruthy()
    expect(core.calls.filter((c) => c.action === pair.name)).toHaveLength(1)
    // Dark modules only: 7 in the first row, 2 in each of the other 20.
    expect(container.querySelectorAll('svg rect').length).toBe(1 + 7 + 20 * 2)
    expect(screen.queryByRole('button', { name: 'Forget pairing' })).toBeNull()
  })

  it('once paired: the controllers, the switches with toggles, add and remove', async () => {
    const on = { 'sw-aaaaaaaa': true, 'sw-bbbbbbbb': false }
    const core = new MockCore()
      .handle(status, () => paired)
      .handle(switches, () => list(on))
      .handle(setSwitch, ({ switchId, on: next }) => ({ switchId, on: next }))
      .handle(addSwitch, () => list(on))
      .handle(removeSwitch, () => list(on))
    show(core)
    await screen.findByText('Example controller')
    expect(screen.getByText(/Paired with 1 controller/)).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Pairing QR code' })).toBeNull()
    fireEvent.click(await screen.findByRole('switch', { name: 'Switch B' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === setSwitch.name)?.input).toEqual({
        switchId: 'sw-bbbbbbbb',
        on: true,
      })
    })
    fireEvent.change(screen.getByLabelText('New switch name'), { target: { value: 'Switch C' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === addSwitch.name)?.input).toEqual({
        label: 'Switch C',
      })
    })
    // Remove asks once more in the row's place (#852): nothing goes on the first click.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Switch A' }))
    expect(screen.getByRole('group', { name: 'Remove Switch A?' })).toBeTruthy()
    expect(core.calls.some((c) => c.action === removeSwitch.name)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === removeSwitch.name)?.input).toEqual({
        switchId: 'sw-aaaaaaaa',
      })
    })
  })

  it('asks before "Forget pairing", saying the Echo will have to pair again', async () => {
    const core = new MockCore()
      .handle(status, () => paired)
      .handle(switches, () => list({}))
      .handle(forgetPairing, () => unpaired)
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Forget pairing' }))
    expect(screen.getByText('The Echo will have to pair again. Forget pairing?')).toBeTruthy()
    expect(core.calls.some((c) => c.action === forgetPairing.name)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByText(/will have to pair again/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Forget pairing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Forget pairing' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === forgetPairing.name)).toHaveLength(1)
    })
  })

  it("lists the adapters, saves the owner's pick, and says when the pinned one is missing", async () => {
    let now = paired
    const core = new MockCore()
      .handle(status, () => now)
      .handle(switches, () => list({}))
      .handle(setAdapter, ({ adapter }) => {
        now = { ...paired, network: { ...network, pinned: adapter } }
        return now
      })
    show(core)
    const select = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Network adapter',
    })
    expect([...select.options].map((o) => o.text)).toEqual([
      'Every adapter',
      'Example Adapter 1',
      'Example Adapter 2',
    ])
    expect(select.value).toBe('')
    fireEvent.change(select, { target: { value: 'Example Adapter 2' } })
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === setAdapter.name)?.input).toEqual({
        adapter: 'Example Adapter 2',
      })
    })
    await waitFor(() => {
      expect(select.value).toBe('Example Adapter 2')
    })
    cleanup()
    const gone: Status = {
      ...unpaired,
      state: 'stopped',
      network: { adapters: ['Example Adapter 1'], pinned: 'Example Adapter 2', missing: true },
    }
    const again = new MockCore()
      .handle(status, () => gone)
      .handle(switches, () => list({}))
      .handle(setAdapter, () => gone)
    show(again)
    await screen.findByText(/pinned to isn't here/)
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Every adapter',
      'Example Adapter 2 (missing)',
      'Example Adapter 1',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      expect(again.calls.find((c) => c.action === setAdapter.name)?.input).toEqual({
        adapter: 'Example Adapter 2',
      })
    })
  })

  it('lists the sayings: "Say it now" calls echo.say and shows the wait, and add and remove', async () => {
    const saying = (wait: Record<string, number>) => ({
      choices: [
        { id: 'sy-aaaaaaaa', label: 'Saying A' },
        { id: 'sy-bbbbbbbb', label: 'Saying B' },
      ],
      wait,
    })
    const core = new MockCore()
      .handle(status, () => paired)
      .handle(switches, () => list({}))
      .handle(sayings, () => saying({ 'sy-aaaaaaaa': 0, 'sy-bbbbbbbb': 12 }))
      .handle(say, () => ({ said: true }))
      .handle(addSaying, () => saying({}))
      .handle(removeSaying, () => saying({}))
    show(core)
    // A saying still inside its 30 seconds counts down; the other can be said.
    const waiting = await screen.findByRole<HTMLButtonElement>('button', {
      name: /^Wait 1[12] s: Saying B$/,
    })
    expect(waiting.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Say it now: Saying A' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === say.name)?.input).toEqual({
        sayingId: 'sy-aaaaaaaa',
      })
    })
    const held = await screen.findByRole<HTMLButtonElement>('button', {
      name: /^Wait (30|29) s: Saying A$/,
    })
    expect(held.disabled).toBe(true)
    fireEvent.click(held)
    expect(core.calls.filter((c) => c.action === say.name)).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('New saying name'), { target: { value: 'Saying C' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add saying' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === addSaying.name)?.input).toEqual({
        label: 'Saying C',
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Saying B' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === removeSaying.name)?.input).toEqual({
        sayingId: 'sy-bbbbbbbb',
      })
    })
  })

  it('shows the wait echo.say answers when the hub held the saying', async () => {
    const core = new MockCore()
      .handle(status, () => paired)
      .handle(switches, () => list({}))
      .handle(sayings, () => ({ choices: [{ id: 'sy-aaaaaaaa', label: 'Saying A' }], wait: {} }))
      .handle(say, () => ({ said: false, retryInSeconds: 7 }))
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Say it now: Saying A' }))
    await screen.findByRole('button', { name: /^Wait [67] s: Saying A$/ })
  })

  it('says why the bridge is failing', async () => {
    const core = new MockCore()
      .handle(status, () => ({
        ...unpaired,
        state: 'failing' as const,
        cause: 'Port 5540 is in use.',
      }))
      .handle(switches, () => list({}))
    show(core)
    await screen.findByText('Port 5540 is in use.')
  })

  it("says core's words when a read fails, never Loading or an empty list for good", async () => {
    const off = () => {
      throw new MockActionError('disabled', 'Echo is switched off.', 409)
    }
    const core = new MockCore().handle(status, off).handle(switches, off).handle(sayings, off)
    show(core)
    await waitFor(() => {
      expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
        'Echo is switched off.',
        'Echo is switched off.',
        'Echo is switched off.',
      ])
    })
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(screen.queryByText('No switches yet.')).toBeNull()
    expect(screen.queryByText(/^No sayings yet/)).toBeNull()
    fireEvent.change(screen.getByLabelText('New switch name'), { target: { value: 'Switch C' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add' }).disabled).toBe(true)
  })

  it('says once that the portal is off, in place of the cards, and "Off" for "No data yet"', async () => {
    const words = 'The Example portal is off. Switch it on to use it.'
    const off = () => {
      throw new MockActionError('portal_off', words, 409)
    }
    const core = new MockCore().handle(status, off).handle(switches, off).handle(sayings, off)
    show(core)
    await waitFor(() => {
      expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([words])
    })
    expect(screen.getByText('Off')).toBeTruthy()
    expect(screen.queryByText('No data yet')).toBeNull()
    expect(screen.queryByLabelText('New switch name')).toBeNull()
  })

  it('uses tokens only, no colour values', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'ui', 'index.tsx'), 'utf8')
    expect(source).not.toMatch(/['"`](#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i)
  })
})
