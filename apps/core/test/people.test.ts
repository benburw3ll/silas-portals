// The People portal on core (#1005): a message naming one of the owner's people reaches its
// tools through the terms hook, which core reads again after people.updated. The fake AI client
// only; invented people.
import { describe, expect, it } from 'vitest'
import peoplePlugin from '../../../plugins/people/server/index.ts'
import { examplePlugin, testApp } from './helpers.ts'

describe('People on core', () => {
  it('a message naming a person reaches the portal’s tools through its terms (#140)', async () => {
    const t = await testApp({ plugins: [examplePlugin, peoplePlugin] })
    const ask = (chat: string, text: string) =>
      t.assistant.ask('telegram', chat, text, AbortSignal.timeout(10_000))
    // No keyword of the portal's in it, and no one by that name yet: nothing names People.
    const before = await ask('before', 'what does Quill Marrow like to drink')
    expect(before.portalReason).not.toBe('named')

    const added = await t.host.call('people.add', { name: 'Quill Marrow', nickname: 'Q' })
    expect(added.ok).toBe(true)
    expect(await ask('after', 'what does Quill Marrow like to drink')).toMatchObject({
      portals: ['people'],
      allPortals: false,
      portalReason: 'named',
    })
    const tools = (t.fakeAi.requests.at(-1)?.tools ?? []).map((tool) =>
      'name' in tool ? tool.name : '',
    )
    expect(tools).toContain('people_find')
    expect(tools).not.toContain('example_status')
  })
})
