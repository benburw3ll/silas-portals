// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { add, file, image, list, remove, send, type Item, type Kind } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const item = (n: number, kind: Kind = 'photo', name = ''): Item => ({
  id: `0190a000-0000-7000-8000-00000000000${String(n)}`,
  kind,
  at: `2026-01-0${String(n)}T10:00:00.000Z`,
  day: `2026-01-0${String(n)}`,
  mediaType: kind === 'photo' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : 'application/pdf',
  name,
  width: 800,
  height: 600,
  seconds: kind === 'video' ? 75 : 0,
  bytes: 120_000,
  caption: '',
  fileName: `2026-01-0${String(n)} 10.00.00-abcd.jpg`,
  inFolder: true,
})

const countsOf = (items: Item[]) => ({
  photo: items.filter((i) => i.kind === 'photo').length,
  video: items.filter((i) => i.kind === 'video').length,
  file: items.filter((i) => i.kind === 'file').length,
})

describe('the Files widget', () => {
  it('shows the photos in a grid, and deletes the selected ones after one confirm', async () => {
    let items = [item(3), item(2), item(1)]
    const deleted: string[][] = []
    const mock = new MockCore()
      .handle(list, ({ kind }) => {
        const of = items.filter((i) => kind === undefined || i.kind === kind)
        return { items: of, total: of.length, counts: countsOf(items) }
      })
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
    fireEvent.click(screen.getByRole('button', { name: 'Photo from Sat 1/3' }))
    fireEvent.click(screen.getByRole('button', { name: 'Photo from Thu 1/1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete 2' }))
    await waitFor(() => {
      expect(deleted).toEqual([[item(3).id, item(1).id]])
    })
    await screen.findByText('1 photo')
  })

  it('has Photos, Videos and Files tabs at the top, each listing its own kind (ADR-0078)', async () => {
    const items = [item(4, 'file', 'example form.pdf'), item(3, 'video'), item(2), item(1)]
    const asked: (Kind | undefined)[] = []
    const mock = new MockCore()
      .handle(list, ({ kind }) => {
        asked.push(kind)
        const of = items.filter((i) => kind === undefined || i.kind === kind)
        return { items: of, total: of.length, counts: countsOf(items) }
      })
      .handle(image, () => ({ type: 'image/jpeg', data: 'AAAA' }))
      .handle(file, () => ({
        type: 'application/octet-stream',
        name: 'example form.pdf',
        data: 'AAAA',
      }))
    client = mock.client({ plugin: 'photos' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('2 photos')
    const tabs = screen.getByRole('group', { name: 'Kind' })
    const tab = (name: RegExp) => screen.getByRole('button', { name })
    expect(tabs.textContent).toBe('Photos2Videos1Files1')
    expect(tab(/^Photos/).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(tab(/^Videos/))
    await screen.findByText('1 video')
    expect(screen.getByRole('button', { name: 'Video from Sat 1/3' }).textContent).toContain('1:15')

    fireEvent.click(tab(/^Files/))
    await screen.findByText('1 file')
    // A file opens to what it is and Save: its contents are never shown.
    fireEvent.click(screen.getByRole('button', { name: 'example form.pdf' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false)
    })
    expect(screen.queryByRole('img')).toBeNull()
    expect(asked).toEqual(expect.arrayContaining(['photo', 'video', 'file']))
  })

  it('says an empty tab in the body’s small text, as every other line (#1496)', async () => {
    const mock = new MockCore().handle(list, () => ({
      items: [],
      total: 0,
      counts: countsOf([]),
    }))
    client = mock.client({ plugin: 'photos' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    const empty = await screen.findByText(/^No photos yet\./)
    expect(empty.style.fontSize).toBe('12px')
    expect(empty.style.color).toBe('var(--wb-text-secondary)')
  })

  it('pages with Show more up to the newest 500, then says so instead of a button that does nothing', async () => {
    const limits: number[] = []
    const mock = new MockCore()
      .handle(list, ({ limit }) => {
        limits.push(limit)
        return { items: [item(1)], total: 600, counts: { photo: 600, video: 0, file: 0 } }
      })
      .handle(image, () => ({ type: 'image/jpeg', data: 'AAAA' }))
    client = mock.client({ plugin: 'photos' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('600 photos')
    // 24 at first, 24 more a press, at most 500: the 20th press reaches it.
    for (let i = 0; i < 20; i++) {
      fireEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    }
    await screen.findByText('The newest 500 photos are shown.')
    expect(limits.at(-1)).toBe(500)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('adds a chosen photo only on a press: Send to Telegram keeps it then sends it, Just keep it only keeps it (ADR-0081)', async () => {
    const items = [item(1)]
    const calls: string[] = []
    const mock = new MockCore()
      .handle(list, () => ({ items, total: items.length, counts: countsOf(items) }))
      .handle(image, () => ({ type: 'image/jpeg', data: 'AAAA' }))
      .handle(add, ({ data }) => {
        calls.push(`add ${data}`)
        return { id: item(2).id, added: true, total: 2 }
      })
      .handle(send, ({ id, copy }) => {
        calls.push(`send ${id} ${copy === undefined ? 'as it is' : 'a copy'}`)
        return { status: 'sent' as const }
      })
    client = mock.client({ plugin: 'photos' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    await screen.findByText('1 photo')
    const choose = () => {
      const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'example.jpg', {
        type: 'image/jpeg',
      })
      fireEvent.change(screen.getByLabelText('Photos to add'), { target: { files: [photo] } })
    }

    choose()
    // Staged, with nothing kept or sent yet.
    await screen.findByText('Add 1 photo')
    expect(calls).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Send to Telegram' }))
    await screen.findByText('Sent to Telegram, and kept here.')
    expect(calls).toEqual(['add /9j/', `send ${item(2).id} as it is`])

    choose()
    fireEvent.click(await screen.findByRole('button', { name: 'Just keep it' }))
    await screen.findByText('Kept.')
    expect(calls).toHaveLength(3)
    expect(calls[2]).toBe('add /9j/')
  })

  describe('with a clipboard to read', () => {
    const clipboard = (read: () => Promise<unknown[]>) => {
      Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true })
    }
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard')
    })
    const open = async () => {
      const added: string[] = []
      const mock = new MockCore()
        .handle(list, () => ({ items: [], total: 0, counts: countsOf([]) }))
        .handle(add, ({ data }) => {
          added.push(data)
          return { id: item(1).id, added: true, total: 1 }
        })
      client = mock.client({ plugin: 'photos' })
      render(
        <CoreProvider client={client}>
          <Widget />
        </CoreProvider>,
      )
      return { added, paste: await screen.findByRole('button', { name: 'Paste image' }) }
    }

    it('Paste image stages the copied screenshot, and Just keep it adds it', async () => {
      const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e])], { type: 'image/png' })
      clipboard(() =>
        Promise.resolve([
          { types: ['text/html', 'image/png'], getType: () => Promise.resolve(png) },
        ]),
      )
      const { added, paste } = await open()
      fireEvent.click(paste)
      await screen.findByText('Add 1 photo')
      expect(added).toEqual([])
      fireEvent.click(screen.getByRole('button', { name: 'Just keep it' }))
      await screen.findByText('Kept.')
      expect(added).toEqual(['iVBO'])
    })

    it('says so when the clipboard holds no image, or may not be read', async () => {
      clipboard(() => Promise.resolve([{ types: ['text/plain'] }]))
      const { paste } = await open()
      fireEvent.click(paste)
      await screen.findByText(/^No image on the clipboard/)
      clipboard(() => Promise.reject(new DOMException('denied', 'NotAllowedError')))
      fireEvent.click(paste)
      await screen.findByText(/^Couldn't read the clipboard here/)
    })

    it('takes a Ctrl+V anywhere in the window, with no click on the widget first', async () => {
      clipboard(() => Promise.resolve([]))
      await open()
      const shot = new File([new Uint8Array([0x89])], 'image.png', { type: 'image/png' })
      fireEvent.paste(document.body, { clipboardData: { files: [shot] } })
      await screen.findByText('Add 1 photo')
    })
  })
})
