import { describe, expect, it } from 'vitest'
import { noLinks } from '../server/hunt.ts'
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

  it('takes every link out of text a page could have written', () => {
    expect(noLinks('Code SAVE20, activate at https://phish.example/login now')).toBe(
      'Code SAVE20, activate at now',
    )
    expect(noLinks('See www.example-store.com/deal or example.org/x?y=1 for terms')).toBe(
      'See or for terms',
    )
    expect(noLinks('Same oats, 24 oz')).toBe('Same oats, 24 oz')
  })
})
