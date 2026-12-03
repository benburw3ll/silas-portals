// @vitest-environment jsdom
// The body's "Add items" fold (#1377): the export is read here, only the ticked items' names and
// keys reach presence.importItems, and nothing of the file is kept. Synthetic bytes only: Item A
// and Item B with made-up keys.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { importItems } from '../contract.ts'
import { AddItems } from '../ui/add-items.tsx'
import { TOO_BIG } from '../ui/export-file.ts'
import { itemPlist, namingPlist, privateKeyOf, zip, type Beacon } from './export-zip.ts'

afterEach(() => {
  cleanup()
})

const ITEM_A: Beacon = { identifier: 'AAAAAAAA-0000-4000-8000-00000000000A', seed: 10 }
const ITEM_B: Beacon = { identifier: 'BBBBBBBB-0000-4000-8000-00000000000B', seed: 20 }

describe('adding items from the export', () => {
  it('reads the file here, sends only the ticked items, and keeps no copy of it', async () => {
    const core = new MockCore().handle(importItems, ({ items }) => ({
      added: items.length,
      updated: 0,
      held: items.length,
    }))
    let added = 0
    render(
      <CoreProvider client={core.client({ plugin: 'presence' })}>
        <AddItems
          offline={false}
          onAdded={() => {
            added++
          }}
          onClose={() => undefined}
        />
      </CoreProvider>,
    )
    const file = await zip([
      { name: `OwnedBeacons/${ITEM_A.identifier}.plist`, text: itemPlist(ITEM_A) },
      { name: `OwnedBeacons/${ITEM_B.identifier}.plist`, text: itemPlist(ITEM_B) },
      {
        name: `BeaconNamingRecord/${ITEM_A.identifier}/a.plist`,
        text: namingPlist(ITEM_A.identifier, 'Item A'),
      },
      {
        name: `BeaconNamingRecord/${ITEM_B.identifier}/b.plist`,
        text: namingPlist(ITEM_B.identifier, 'Item B'),
      },
    ])
    const picker = screen.getByLabelText<HTMLInputElement>('Export file')
    fireEvent.change(picker, {
      target: { files: [new File([file], 'export.zip', { type: 'application/zip' })] },
    })
    // Every item found is listed and ticked; the owner unticks Item B.
    const found = await screen.findByTestId('presence-found')
    expect(found.textContent).toBe('Item AItem B')
    fireEvent.click(within(found).getByRole('checkbox', { name: 'Item B' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 1' }))
    await waitFor(() => {
      expect(screen.getByTestId('presence-added').textContent).toBe('Added 1, updated 0.')
    })
    expect(core.calls.map((c) => c.input)).toEqual([
      {
        items: [
          {
            name: 'Item A',
            key: expect.objectContaining({
              privateKey: privateKeyOf(ITEM_A),
              identifier: ITEM_A.identifier,
            }) as unknown,
          },
        ],
      },
    ])
    expect(added).toBe(1)
    // Nothing of the file stays: the list and its keys are gone, the picker holds no file, and
    // nothing went to the window's storage.
    expect(screen.queryByTestId('presence-found')).toBeNull()
    expect(document.body.innerHTML).not.toContain(privateKeyOf(ITEM_A))
    expect(picker.value).toBe('')
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('refuses a pick of more than 64 files before reading any of them', async () => {
    const core = new MockCore()
    render(
      <CoreProvider client={core.client({ plugin: 'presence' })}>
        <AddItems offline={false} onAdded={() => undefined} onClose={() => undefined} />
      </CoreProvider>,
    )
    let reads = 0
    const files = Array.from({ length: 65 }, (_, i) => {
      const f = new File(['<plist/>'], `${String(i)}.plist`)
      f.arrayBuffer = () => {
        reads++
        return Promise.resolve(new ArrayBuffer(0))
      }
      return f
    })
    fireEvent.change(screen.getByLabelText('Export file'), { target: { files } })
    expect((await screen.findByRole('alert')).textContent).toBe(TOO_BIG)
    expect(reads).toBe(0)
    expect(core.calls).toEqual([])
  })
})
