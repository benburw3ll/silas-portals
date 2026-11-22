// @vitest-environment jsdom
// The Settings page's browser link line (ADR-0051): not linked, open, and closed.
import { describe, expect, it } from 'vitest'
import { linkLine } from './BrowserLinkCard.tsx'

const base = {
  registered: { chrome: true, edge: true },
  extensionFolder: 'C:\\Example\\home\\browser\\extension',
  extensionId: 'a'.repeat(32),
}

describe('the browser link line', () => {
  it('says not linked, open, or closed', () => {
    expect(linkLine({ ...base, linked: false, live: null })).toMatch(/^Not linked/)
    expect(
      linkLine({
        ...base,
        linked: true,
        live: { connected: true, paused: false, lastSeenAt: null },
      }),
    ).toBe('Linked, and the browser is open.')
    expect(
      linkLine({
        ...base,
        linked: true,
        live: { connected: false, paused: false, lastSeenAt: null },
      }),
    ).toMatch(/closed/)
  })
})
