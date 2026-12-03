// #1159: the ways people ask for a lower price name Deals, also beside Amazon, which "buy" and
// "order" name. Synthetic messages only.
import { describe, expect, it } from 'vitest'
import { namedPortals } from '../src/assistant/select.ts'
import { manifest as amazon } from '../../../plugins/amazon/manifest.ts'
import { manifest as deals } from '../../../plugins/deals/manifest.ts'

const real = [amazon, deals].map((m) => ({
  id: m.id,
  name: m.name,
  about: m.description,
  keywords: m.keywords ?? [],
}))

describe('asking where something is cheapest', () => {
  it.each([
    "where's the cheapest place to buy Example Kibble",
    'where is the cheapest place to order Example Kibble 15 lb',
    'lowest price on Example Kibble?',
    'best price for Example Kibble',
    'where to buy Example Kibble',
    'where can I buy Example Kibble',
    'price check on Example Kibble',
  ])('"%s" names Deals', (text) => {
    expect(namedPortals(text, real, new Map())).toContain('deals')
  })

  it('leaves a plain order to Amazon', () => {
    expect(namedPortals('order more Example Kibble', real, new Map())).toEqual(['amazon'])
  })
})
