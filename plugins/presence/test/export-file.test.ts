// @vitest-environment jsdom
// The body's reader of the Find My export (#1377, ADR-0084 decision 8): the exporter's zip, its
// stored and deflated entries, the names and alignments, and what it refuses. Synthetic bytes
// only: Item A and Item B with made-up keys.
import { describe, expect, it } from 'vitest'
import { BINARY, readExport, TOO_BIG } from '../ui/export-file.ts'
import {
  alignmentPlist,
  itemPlist,
  namingPlist,
  privateKeyOf,
  zip,
  type Beacon,
} from './export-zip.ts'

const ITEM_A: Beacon = { identifier: 'AAAAAAAA-0000-4000-8000-00000000000A', seed: 10 }
const ITEM_B: Beacon = { identifier: 'BBBBBBBB-0000-4000-8000-00000000000B', seed: 20 }
const enc = new TextEncoder()

describe('reading the Find My export', () => {
  it("reads each item's key, name and alignment from the zip, stored or deflated", async () => {
    const file = await zip([
      { name: `OwnedBeacons/${ITEM_A.identifier}.plist`, text: itemPlist(ITEM_A) },
      { name: `OwnedBeacons/${ITEM_B.identifier}.plist`, text: itemPlist(ITEM_B), deflate: true },
      { name: 'OwnedBeacons/broken.plist', text: '<plist><dict><key>x</key></dict>' },
      {
        name: `BeaconNamingRecord/${ITEM_A.identifier}/record.plist`,
        text: namingPlist(ITEM_A.identifier, 'Item A'),
        deflate: true,
      },
      {
        name: `KeyAlignmentRecords/${ITEM_A.identifier}/record.plist`,
        text: alignmentPlist(1234),
      },
    ])
    const out = await readExport([{ name: 'export.zip', bytes: file }])
    if (!out.ok) throw new Error(out.why)
    // The unnamed item is numbered; the file that doesn't read is counted, not guessed at.
    expect(out.items.map((i) => i.name)).toEqual(['Item A', 'Item 1'])
    expect(out.unread).toBe(1)
    const [a, b] = out.items
    expect(a?.key).toMatchObject({
      privateKey: privateKeyOf(ITEM_A),
      identifier: ITEM_A.identifier,
      model: 'Example1,1',
      pairedAt: '2026-01-02T03:04:05.000Z',
      alignedAt: '2026-01-03T00:00:00.000Z',
      alignedIndex: 1234,
    })
    expect(b?.key).toMatchObject({ privateKey: privateKeyOf(ITEM_B), alignedIndex: null })
  })

  it('names a loose plist after its file, and refuses binary plists, declared entities and big picks', async () => {
    // A name that would read backwards (U+202E) comes out without the character that does it.
    const loose = await readExport([
      { name: 'Item \u202EB.plist', bytes: enc.encode(itemPlist(ITEM_B)) },
      {
        name: 'odd.plist',
        bytes: enc.encode('<!DOCTYPE plist [<!ENTITY x "y">]><plist><string>&x;</string></plist>'),
      },
    ])
    expect(loose).toMatchObject({ ok: true, unread: 1, items: [{ name: 'Item B' }] })
    const binary = await readExport([
      { name: 'Item A.plist', bytes: enc.encode('bplist00 and the rest of it') },
    ])
    expect(binary).toEqual({ ok: false, why: BINARY })
    const many = Array.from({ length: 65 }, (_, i) => ({
      name: `${String(i)}.plist`,
      bytes: enc.encode(''),
    }))
    expect(await readExport(many)).toEqual({ ok: false, why: TOO_BIG })
  })
})
