// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, it } from 'vitest'
import { status, updated } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

describe('the Amazon widget', () => {
  it('shows the status, then live updates', async () => {
    const at = Date.now()
    const mock = new MockCore().handle(status, () => ({
      message: 'First',
      at: new Date(at).toISOString(),
    }))
    client = mock.client({ plugin: 'amazon' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('First')
    act(() => {
      mock.emit(updated, { message: 'Second', at: new Date(at + 1000).toISOString() })
    })
    await screen.findByText('Second')
  })
})
