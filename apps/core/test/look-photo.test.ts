// ADR-0098, #1510: a tool can hand Claude a kept picture to look at. An action's top-level
// `lookPhoto` leaves the JSON (a note stands in its place) and goes back as an image inside the
// same tool result, in the photo's outside wrapper; from then on the turn holds every change for
// Run, as a photo sent with the message does; and it goes only while the owner lets media reach
// the AI. A synthetic album portal, synthetic bytes and the fake clients: nothing reaches Claude
// or Telegram.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  LOOK_PHOTO_NOTES,
  LookPhoto,
  MAX_LOOK_PHOTO_BYTES,
  SDK_API_VERSION,
} from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { takeLookPhoto } from '../src/assistant/look-photo.ts'
import { OUTSIDE_HOLD, PHOTO_CLOSE, PHOTO_OPEN } from '../src/assistant/outside.ts'
import { did, door, forget, lights, script, use } from './outside-door.ts'

/** A synthetic picture: a PNG's first bytes, then filler. Never a real photo. */
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString(
  'base64',
)

const album = definePlugin({
  manifest: defineManifest({
    id: 'album',
    name: 'Album',
    version: '0.1.0',
    description: 'A synthetic album of kept pictures.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'album.look',
        description: 'One kept picture, to look at again.',
        input: z.object({}),
        output: z.object({ about: z.string(), lookPhoto: LookPhoto }),
      }),
      () => ({ about: 'Example Room', lookPhoto: { type: 'image/png' as const, data: PICTURE } }),
    ),
  ],
})

/** Claude looks at the kept picture, then tries to switch a light, then answers. */
const looksThenSwitches = () =>
  script(
    { content: [use('album_look')] },
    { content: [use('lights_set', { room: 'den', on: false })] },
    { text: 'I looked again. Switching the den light waits for your OK.' },
  )

/** The tool result the n-th request carried back, as it was sent. */
const resultOf = (d: Awaited<ReturnType<typeof door>>, n: number) =>
  (d.t.fakeAi.requests[n]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[])[0]

beforeEach(forget)

describe('a picture a tool hands Claude to look at', () => {
  it('goes back as an image inside the tool result, and the turn then holds every change', async () => {
    const d = await door(looksThenSwitches(), { plugins: [lights, album] })
    await d.type('Look at the kept picture again and switch off the den light')

    // The second request carries the look's result: the JSON with a note where the bytes were,
    // then the picture between the photo wrapper's halves.
    const looked = resultOf(d, 1)
    const content = looked?.content
    if (!Array.isArray(content)) throw new Error('the result has no picture')
    expect(content.map((b) => b.type)).toEqual(['text', 'text', 'image', 'text'])
    const [json, open, image, close] = content
    expect(json).toEqual({
      type: 'text',
      text: JSON.stringify({ about: 'Example Room', lookPhoto: LOOK_PHOTO_NOTES.shown }),
    })
    expect([open, close]).toEqual([
      { type: 'text', text: PHOTO_OPEN },
      { type: 'text', text: PHOTO_CLOSE },
    ])
    expect(image).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PICTURE },
    })

    // The picture is something the owner didn't type: the switch waits for Run, and never ran.
    const held = resultOf(d, 2)
    expect(JSON.parse(held?.content as string)).toEqual({ held: true, reason: OUTSIDE_HOLD })
    expect(did.switched).toEqual([])
    expect(d.buttons().map((b) => b.text)).toEqual(['▶ Run', '✖ Cancel'])
    await d.press(d.button('Run'))
    expect(did.switched).toEqual([{ room: 'den', on: false }])
  })

  it('stays in the hub while the owner keeps media from the AI: a note, no picture, no hold', async () => {
    const d = await door(looksThenSwitches(), { plugins: [lights, album] })
    await d.t.consent.store.set('media', 'ai', false)
    await d.type('Look at the kept picture again and switch off the den light')

    const looked = resultOf(d, 1)
    expect(JSON.parse(looked?.content as string)).toEqual({
      about: 'Example Room',
      lookPhoto: LOOK_PHOTO_NOTES.withheld,
    })
    expect(JSON.stringify(d.t.fakeAi.requests)).not.toContain(PICTURE)
    // Nothing outside was read, so the change the owner typed runs as ever.
    expect(did.switched).toEqual([{ room: 'den', on: false }])
  })

  it('turns a picture Claude cannot take into a note, and leaves other outputs alone', () => {
    const big = 'A'.repeat(Math.ceil((MAX_LOOK_PHOTO_BYTES + 3) / 3) * 4)
    expect(takeLookPhoto({ n: 1, lookPhoto: { type: 'image/png', data: big } }, true)).toEqual({
      output: { n: 1, lookPhoto: LOOK_PHOTO_NOTES['too-big'] },
      image: null,
      note: 'too-big',
      bytes: 0,
    })
    expect(takeLookPhoto({ lookPhoto: { type: 'video/mp4', data: PICTURE } }, true)).toMatchObject({
      output: { lookPhoto: LOOK_PHOTO_NOTES.invalid },
      image: null,
      note: 'invalid',
    })
    const plain = { rows: [1, 2], lookPhoto: null }
    expect(takeLookPhoto(plain, true)).toEqual({ output: plain, image: null, note: null, bytes: 0 })
    expect(takeLookPhoto('text', true).output).toBe('text')
  })
})
