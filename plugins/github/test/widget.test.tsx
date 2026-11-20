// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, it } from 'vitest'
import { status, type Snapshot } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const EMPTY: Snapshot = {
  account: null,
  repos: [],
  totals: { open: 0, failing: 0, merged: 0, runnersOnline: 0, runnersTotal: 0, runnersBusy: 0 },
  checkedAt: null,
  error: null,
  callsLeft: null,
  settings: { repos: [] },
}

describe('the GitHub widget', () => {
  it('shows the count of open pull requests', async () => {
    const mock = new MockCore().handle(status, () => EMPTY)
    client = mock.client({ plugin: 'github' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('0 open')
  })
})
