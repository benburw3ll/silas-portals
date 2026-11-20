// @vitest-environment jsdom
// The Alerts page (#937): delivery for every alert, a portal's alert as a row with its switch,
// options and ×, and the removed ones folded at the foot with Restore.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlertsPage } from './AlertsPage.tsx'

// "Your alerts" has its own tests and reads its own routes.
vi.mock('./YourAlerts.tsx', () => ({ YourAlerts: () => null }))

/** A synthetic alert, as GET /v1/alerts answers. */
const alert = (name: string, title: string, over: object = {}) => ({
  name,
  owner: name.slice(0, name.indexOf('.')),
  title,
  description: `${title}, in invented words.`,
  on: true,
  defaultOn: true,
  options: {} as Record<string, number | boolean>,
  schema: { properties: {} as Record<string, object> },
  active: 0,
  quiet: 'hold',
  removed: false,
  ...over,
})

/** core's alert routes, in memory. */
function fakeCore(removed: string[] = []) {
  const alerts = [
    alert('lights.onTooLong', 'Lights on too long', {
      options: { hours: 3, dim: 50 },
      schema: {
        properties: {
          hours: { type: 'number', minimum: 0, maximum: 24 },
          dim: { type: 'integer', minimum: 0, maximum: 100 },
        },
      },
    }),
    alert('lights.offline', 'Lights offline'),
    alert('core.automation', 'Automation', { options: {} }),
    alert('core.automationStopped', 'Automation switched off'),
  ].map((a) => ({ ...a, removed: removed.includes(a.name) }))
  let delivery: Record<string, unknown> = { quietHours: null, perHour: null, expiryMinutes: 30 }
  const alertPatches: { name: string; body: unknown }[] = []
  const deliveryPatches: unknown[] = []
  /** While set, a refusal waits until the test lets it go. */
  let hold: Promise<void> | null = null
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (url.pathname === '/v1/plugins') {
      return Promise.resolve(json({ plugins: [{ id: 'lights', name: 'Lights', widget: true }] }))
    }
    if (url.pathname === '/v1/alerts' && method === 'GET') {
      const waiting = { held: 0, retrying: 0, folded: 0 }
      const telegram = { on: true, chatSet: true }
      return Promise.resolve(json({ telegram, delivery, waiting, alerts }))
    }
    if (url.pathname === '/v1/alerts' && method === 'PATCH') {
      deliveryPatches.push(body)
      delivery = { ...delivery, ...(body as object) }
      return Promise.resolve(json(delivery))
    }
    const a = alerts.find((x) => url.pathname === `/v1/alerts/${x.name}`)
    const hours = (body as { options?: { hours?: number } } | undefined)?.options?.hours
    if (a !== undefined && method === 'PATCH' && hours !== undefined && hours > 24) {
      // As core's AlertSettingError answers an option out of its schema's range.
      const message = 'hours: Too big: expected number to be <=24'
      const refused = json({ error: 'invalid_option', message }, 400)
      return hold === null ? Promise.resolve(refused) : hold.then(() => refused)
    }
    if (a !== undefined && method === 'PATCH') {
      alertPatches.push({ name: a.name, body })
      const { options, ...rest } = body as { options?: Record<string, number> }
      Object.assign(a, rest, { options: { ...a.options, ...options } })
      return Promise.resolve(json(a))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  /** Holds the next refusals until the returned function is called. */
  const holdRefusals = () => {
    let release: () => void = () => undefined
    hold = new Promise((resolve) => {
      release = resolve
    })
    return release
  }
  return { client, alertPatches, deliveryPatches, holdRefusals }
}

afterEach(() => {
  cleanup()
})

function show(removed: string[] = []) {
  const core = fakeCore(removed)
  render(
    <CoreProvider client={core.client}>
      <AlertsPage />
    </CoreProvider>,
  )
  return core
}

/** A portal alert's row, by its title. */
const row = (title: string) => {
  const li = screen.getByRole('button', { name: title }).closest('li')
  if (li === null) throw new Error(`no row for ${title}`)
  return within(li)
}

describe('the Alerts page', () => {
  it('switches an alert and changes its options, saving each change at once', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('switch', { name: 'Lights on too long' }))
    await waitFor(() => {
      expect(core.alertPatches).toEqual([{ name: 'lights.onTooLong', body: { on: false } }])
    })
    // The row opens to its options.
    fireEvent.click(screen.getByRole('button', { name: 'Lights on too long' }))
    const hours = row('Lights on too long').getByLabelText('hours')
    fireEvent.change(hours, { target: { value: '1.5' } })
    fireEvent.keyDown(hours, { key: 'Enter' })
    await waitFor(() => {
      expect(core.alertPatches.slice(1)).toEqual([
        { name: 'lights.onTooLong', body: { options: { hours: 1.5 } } },
      ])
    })
  })

  it('sets quiet hours, the hourly limit, the retry and what an alert does in quiet hours (#257)', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('switch', { name: 'Quiet hours' }))
    await waitFor(() => {
      expect(core.deliveryPatches).toEqual([{ quietHours: { start: '22:00', end: '07:00' } }])
    })
    const to = await screen.findByLabelText('To')
    fireEvent.change(to, { target: { value: '06:30' } })
    fireEvent.blur(to)
    const limit = screen.getByLabelText('Most alerts an hour')
    fireEvent.change(limit, { target: { value: '5' } })
    fireEvent.keyDown(limit, { key: 'Enter' })
    const retry = screen.getByLabelText(/^Retry a failed send for/)
    fireEvent.change(retry, { target: { value: '45' } })
    fireEvent.blur(retry)
    await waitFor(() => {
      expect(core.deliveryPatches.slice(1)).toEqual([
        { quietHours: { start: '22:00', end: '06:30' } },
        { perHour: 5 },
        { expiryMinutes: 45 },
      ])
    })
    // Your alerts' quiet hours are the owner's automation alert's.
    const yours = within(screen.getByRole('region', { name: 'Your alerts' }))
    fireEvent.change(yours.getByLabelText('In quiet hours'), { target: { value: 'send' } })
    await waitFor(() => {
      expect(core.alertPatches).toEqual([{ name: 'core.automation', body: { quiet: 'send' } }])
    })
    fireEvent.click(screen.getByRole('button', { name: 'Lights offline' }))
    fireEvent.change(row('Lights offline').getByLabelText('In quiet hours'), {
      target: { value: 'drop' },
    })
    expect(await row('Lights offline').findByText('Dropped in quiet hours')).toBeTruthy()
    expect(core.alertPatches.slice(1)).toEqual([
      { name: 'lights.offline', body: { quiet: 'drop' } },
    ])
  })

  it('puts a refused option back to the saved value and says it was not saved', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Lights on too long' }))
    const hours = row('Lights on too long').getByLabelText<HTMLInputElement>('hours')
    fireEvent.change(hours, { target: { value: '30' } })
    fireEvent.keyDown(hours, { key: 'Enter' })
    expect(await screen.findByText(/^Not saved: hours/)).toBeTruthy()
    await waitFor(() => {
      expect(row('Lights on too long').getByLabelText<HTMLInputElement>('hours').value).toBe('3')
    })
  })

  it('starts over only the refused field: the one being typed in keeps its text and focus', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Lights on too long' }))
    const release = core.holdRefusals()
    const hours = row('Lights on too long').getByLabelText<HTMLInputElement>('hours')
    fireEvent.change(hours, { target: { value: '30' } })
    fireEvent.blur(hours)
    // The owner moves on to the next field and types while core answers the first.
    const dim = row('Lights on too long').getByLabelText<HTMLInputElement>('dim')
    dim.focus()
    fireEvent.change(dim, { target: { value: '7' } })
    release()
    expect(await screen.findByText(/^Not saved: hours/)).toBeTruthy()
    await waitFor(() => {
      expect(row('Lights on too long').getByLabelText<HTMLInputElement>('hours').value).toBe('3')
    })
    expect(row('Lights on too long').getByLabelText('dim')).toBe(dim)
    expect(dim.value).toBe('7')
    expect(document.activeElement).toBe(dim)
  })

  it('drops the "Not saved" line once a later change saves, the delivery’s too', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Lights on too long' }))
    const hours = row('Lights on too long').getByLabelText('hours')
    fireEvent.change(hours, { target: { value: '30' } })
    fireEvent.keyDown(hours, { key: 'Enter' })
    expect(await screen.findByText(/^Not saved: hours/)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Quiet hours' }))
    await waitFor(() => {
      expect(core.deliveryPatches).toHaveLength(1)
    })
    await waitFor(() => {
      expect(screen.queryByText(/^Not saved/)).toBeNull()
    })
  })

  it('removes an alert with its ×, folds it under Removed, and undoes it', async () => {
    const core = show()
    // Core's own alerts can't be removed, so they have no ×.
    await screen.findByRole('switch', { name: 'Automation switched off' })
    expect(screen.queryByRole('button', { name: 'Remove Automation switched off' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Lights offline' }))
    const fold = (await screen.findByText('Removed (1)')).closest('details')
    if (fold === null) throw new Error('no Removed fold')
    expect(core.alertPatches).toEqual([{ name: 'lights.offline', body: { removed: true } }])
    expect(within(fold).getByText('Lights offline')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Lights offline' })).toBeNull()
    const line = screen.getByRole('status')
    expect(line.textContent).toContain('Removed “Lights offline”.')
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }))
    expect(await screen.findByRole('switch', { name: 'Lights offline' })).toBeTruthy()
    expect(core.alertPatches.slice(1)).toEqual([
      { name: 'lights.offline', body: { removed: false } },
    ])
  })

  it('restores a removed alert from the fold', async () => {
    const core = show(['lights.offline'])
    const fold = (await screen.findByText('Removed (1)')).closest('details')
    if (fold === null) throw new Error('no Removed fold')
    expect(screen.queryByRole('switch', { name: 'Lights offline' })).toBeNull()
    fireEvent.click(within(fold).getByRole('button', { name: 'Restore Lights offline' }))
    expect(await screen.findByRole('switch', { name: 'Lights offline' })).toBeTruthy()
    expect(core.alertPatches).toEqual([{ name: 'lights.offline', body: { removed: false } }])
    expect(screen.queryByText('Removed (1)')).toBeNull()
  })
})
