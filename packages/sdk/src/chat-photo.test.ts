// An output's photos for the chat (#1035): one or up to five, never both fields, never six.
// Synthetic bytes only.
import { describe, expect, it } from 'vitest'
import { CHAT_PHOTO_NOTES, ChatPhotos, MAX_CHAT_PHOTOS, pickChatPhotos } from './chat-photo.ts'

const photo = (caption: string) => ({ type: 'image/png' as const, data: 'iVBORw0KGgo=', caption })

describe('chat photos in an output', () => {
  it('reads up to five photos in order, and the one field as before', () => {
    const five = [1, 2, 3, 4, 5].map((n) => photo(`Item ${String(n)}`))
    const many = pickChatPhotos({ found: 5, chatPhotos: five })
    expect(many).toEqual({ kind: 'photos', field: 'chatPhotos', photos: five })
    expect(ChatPhotos.safeParse(five).success).toBe(true)

    const one = pickChatPhotos({ chatPhoto: { type: 'image/jpeg', data: 'nope!' } })
    expect(one).toEqual({ kind: 'photos', field: 'chatPhoto', photos: [null] })
    expect(pickChatPhotos({ found: 0, chatPhoto: null })).toEqual({ kind: 'none' })
  })

  it('refuses more than five, or both fields at once, with a note', () => {
    const six = Array.from({ length: MAX_CHAT_PHOTOS + 1 }, (_, i) => photo(`Item ${String(i)}`))
    expect(pickChatPhotos({ chatPhotos: six })).toEqual({
      kind: 'refused',
      note: 'too-many',
      fields: ['chatPhotos'],
    })
    expect(ChatPhotos.safeParse(six).success).toBe(false)

    const both = pickChatPhotos({ chatPhoto: photo('One'), chatPhotos: [photo('Two')] })
    expect(both).toEqual({ kind: 'refused', note: 'both', fields: ['chatPhoto', 'chatPhotos'] })
    expect(CHAT_PHOTO_NOTES.both).toMatch(/^not sent/)
    expect(CHAT_PHOTO_NOTES['too-many']).toMatch(/^not sent/)
  })
})
