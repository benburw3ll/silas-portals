// Every portal wears a glyph of its own on the rail (the owner, 2026-11-26: rows that drew the
// fallback ring, or another portal's glyph, read as placeholders). The example portal is for
// development only and keeps `generic`.
import { describe, expect, it } from 'vitest'
import { SCENES } from '../widgets.gen.ts'

describe('the rail’s glyphs', () => {
  it('gives every portal but the example a glyph no other portal wears', () => {
    const wearers = new Map<string, string[]>()
    for (const [id, scene] of Object.entries(SCENES)) {
      if (id === 'example') continue
      wearers.set(scene.glyph, [...(wearers.get(scene.glyph) ?? []), id])
    }
    const shared = [...wearers].filter(([glyph, ids]) => glyph === 'generic' || ids.length > 1)
    expect(shared).toEqual([])
  })
})
