// @vitest-environment jsdom
// The Settings page's browser link line (ADR-0051): not linked, open, and closed.
import { describe, expect, it } from 'vitest'
import { drawnLines, linkLine, olderLine } from './BrowserLinkCard.tsx'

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

  it('says per allowed site whether drawn reading is on, and when the extension is older (ADR-0052)', () => {
    const live = {
      connected: true,
      paused: false,
      lastSeenAt: null,
      version: '0.1.0',
      allowed: ['shop.example.com', 'store.example.net'],
      drawn: ['shop.example.com'],
      drawnSites: ['shop.example.com', 'store.example.net', 'other.example.org'],
    }
    expect(drawnLines({ ...base, linked: true, live })).toEqual([
      'shop.example.com: reads pages after the browser draws them.',
      'store.example.net: fetches only (drawn reading is off in the extension).',
    ])
    expect(olderLine({ ...base, linked: true, shippedVersion: '0.2.0', live })).toMatch(/Reload/)
    expect(olderLine({ ...base, linked: true, shippedVersion: '0.1.0', live })).toBeNull()
  })
})
