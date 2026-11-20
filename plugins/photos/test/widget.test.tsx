// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { image, list, remove, type Item } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const item = (n: number): Item => ({
  id: `0190a000-0000-7000-8000-00000000000${String(n)}`,
  at: `2026-01-0${String(n)}T10:00:00.000Z`,
  day: `2026-01-0${String(n)}`,
  mediaType: 'image/jpeg',
  width: 800,
  height: 600,
  bytes: 120_000,
  caption: '',
  fileName: `2026-01-0${String(n)} 10.00.00-abcd.jpg`,
  inFolder: true,
})

describe('the Photos widget', () => {
  it('shows the photos in a grid, and deletes the selected ones after one confirm', async () => {
    let items = [item(3), item(2), item(1)]
    const deleted: string[][] = []
    const mock = new MockCore()
      .handle(list, () => ({ items, total: items.length }))
      .handle(image, () => ({ type: 'image/jpeg', data: 'AAAA' }))
      .handle(remove, ({ ids }) => {
        deleted.push(ids)
        items = items.filter((i) => !ids.includes(i.id))
        return { deleted: ids.length, total: items.length }
      })
    client = mock.client({ plugin: 'photos' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('3 photos')
    expect(screen.getAllByRole('button', { name: /^Photo from/ })).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Photo from 2026-01-03' }))
    fireEvent.click(screen.getByRole('button', { name: 'Photo from 2026-01-01' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete 2' }))
    await waitFor(() => {
      expect(deleted).toEqual([[item(3).id, item(1).id]])
    })
    await screen.findByText('1 photo')
  })
})
