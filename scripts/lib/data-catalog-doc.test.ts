import { describe, expect, it } from 'vitest'
import type { DataEntry } from '../../packages/sdk/src/data-catalog.ts'
import { renderDataCatalog } from './data-catalog-doc.ts'

const entry = (name: string, more: Partial<DataEntry> = {}): DataEntry => ({
  name,
  kind: 'table',
  about: 'Synthetic rows | one per day',
  granularity: 'day',
  class: 'health',
  readBy: [],
  ...more,
})

describe('docs/catalog.md (#106)', () => {
  it('lists core first, then each portal by id, with a row per entry', () => {
    const md = renderDataCatalog(
      [{ ...entry('core_facts', { class: 'media' }), perRow: true }],
      [
        {
          id: 'zorbulon',
          name: 'Zorbulon',
          entries: [entry('zorbulon_moods', { readBy: ['zorbulon.moods', 'zorbulon.log'] })],
        },
        { id: 'blip', name: 'Blip', entries: [] },
      ],
    )
    const headings = md.split('\n').filter((l) => l.startsWith('## '))
    expect(headings).toEqual(['## Core', '## Blip (`blip`)', '## Zorbulon (`zorbulon`)'])
    expect(md).toContain(
      '| `zorbulon_moods` | table | Synthetic rows \\| one per day |  | day | health | `zorbulon.moods`, `zorbulon.log` |',
    )
    expect(md).toContain('| media, per row |')
    expect(md).toContain('## Blip (`blip`)\n\nNo entries yet.')
  })
})
