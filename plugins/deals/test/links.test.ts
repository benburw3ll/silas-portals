import { describe, expect, it } from 'vitest'
import { cleanUrl, hostOf } from '../server/links.ts'

describe('offer links', () => {
  it('strips trackers and Amazon tags but keeps what picks the product', () => {
    expect(
      cleanUrl(
        'https://www.example-store.com/p/oats-24oz?sku=123&utm_source=x&gclid=abc&fbclid=y#r',
      ),
    ).toBe('https://www.example-store.com/p/oats-24oz?sku=123')
    expect(
      cleanUrl('https://www.amazon.com/dp/B000TEST00/ref=sr_1_1?tag=aff-20&psc=1&qid=99&th=1'),
    ).toBe('https://www.amazon.com/dp/B000TEST00?psc=1&th=1')
    expect(hostOf('https://www.example-store.com/p/1')).toBe('example-store.com')
  })

  it('refuses http, shorteners, redirects, IPs, local hosts and ports', () => {
    expect(cleanUrl('http://example-store.com/p/1')).toBeNull()
    expect(cleanUrl('https://bit.ly/abc')).toBeNull()
    expect(cleanUrl('https://amzn.to/abc')).toBeNull()
    expect(cleanUrl('https://example-store.com/go?url=https%3A%2F%2Fother.example%2Fx')).toBeNull()
    expect(cleanUrl('https://192.0.2.1/p/1')).toBeNull()
    expect(cleanUrl('https://localhost/p/1')).toBeNull()
    expect(cleanUrl('https://example-store.com:8443/p/1')).toBeNull()
    expect(cleanUrl('not a link')).toBeNull()
  })

  it('refuses a hop to another site by any parameter or path, and keeps a link to its own site', () => {
    const hops = [
      'https://deals.example/click?lno=12&u2=https%3A%2F%2Fstore.example%2Fp%2F1',
      'https://search.example/aclk?sa=l&ai=abc&adurl=https://store.example/p/1',
      'https://hop.example/track?id=9&dl=https%3A%2F%2Fother.example%2Fp',
      'https://hop.example/ck?u=a1aHR0cHM6Ly9zdG9yZS5leGFtcGxlL3AvMQ',
      'https://deals.example/out/https%3A%2F%2Fstore.example%2Fp%2F1',
      'https://www.amazon.com/gp/redirect.html?location=https%3A%2F%2Fother.example%2Fp',
    ]
    for (const hop of hops) expect(cleanUrl(hop)).toBeNull()
    expect(
      cleanUrl('https://store.example/p/1?img=https%3A%2F%2Fcdn.store.example%2F1.jpg&sku=7'),
    ).toBe('https://store.example/p/1?img=https%3A%2F%2Fcdn.store.example%2F1.jpg&sku=7')
    expect(cleanUrl('https://shop.example/p/1?utm_referrer=https%3A%2F%2Fdeals.example')).toBe(
      'https://shop.example/p/1',
    )
    expect(cleanUrl('https://store.example//p/1?sku=7')).toBe('https://store.example//p/1?sku=7')
  })

  it('refuses a hop however it is spelled, encoded or carried', () => {
    const hops = [
      // Spellings the URL parser takes as a link.
      'https://deals.example/c?u2=https:\\\\evil.example/p',
      'https://deals.example/c?u2=https:/evil.example/p',
      'https://deals.example/c?u2=https:evil.example/p',
      'https://deals.example/c?u2=ht%09tps://evil.example/p',
      // A link as a parameter's name.
      'https://deals.example/c?https://evil.example/p',
      // Encoded three times.
      'https://deals.example/c?u2=https%25253A%25252F%25252Fevil.example%25252Fp',
      // A second link in the path, after one to the hop's own site, as text and as base64.
      'https://deals.example/out/https%3A%2F%2Fdeals.example%2Fa/https%3A%2F%2Fevil.example%2Fp',
      'https://deals.example/go/aHR0cHM6Ly9kZWFscy5leGFtcGxlL2E/aHR0cHM6Ly9ldmlsLmV4YW1wbGUvcA',
    ]
    for (const hop of hops) expect(cleanUrl(hop), hop).toBeNull()
  })

  // noLinks, which takes every link out of page text, is @silas/sdk's: its test is there (DC-22).
})
