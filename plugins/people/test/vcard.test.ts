// Reading a contacts file (../vcard.ts) in the body: names, nicknames and birthdays only. Every
// card here is invented and written in the test, never an export.
import { describe, expect, it } from 'vitest'
import { ImportPerson } from '../contract.ts'
import { parseVcards } from '../vcard.ts'

const THIS_YEAR = 2026
const vcf = (...lines: string[]) => lines.join('\r\n')
const card = (...lines: string[]) => vcf('BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD')

describe('reading a contacts file', () => {
  it('reads a birthday in every form phones write', () => {
    const text = vcf(
      card('FN:Person A', 'BDAY:19900415'),
      card('FN:Person B', 'BDAY:1991-05-16T00:00:00Z'),
      card('FN:Person C', 'BDAY:--0617'),
      card('FN:Person D', 'BDAY:--07-18'),
      card('FN:Person E', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-08-19'),
      card('FN:Person F', 'item1.BDAY:1604-02-29'),
      card('FN:Person G'),
    )
    expect(parseVcards(text, THIS_YEAR)).toEqual({
      people: [
        { name: 'Person A', nickname: null, birthday: { month: 4, day: 15, year: 1990 } },
        { name: 'Person B', nickname: null, birthday: { month: 5, day: 16, year: 1991 } },
        { name: 'Person C', nickname: null, birthday: { month: 6, day: 17, year: null } },
        { name: 'Person D', nickname: null, birthday: { month: 7, day: 18, year: null } },
        { name: 'Person E', nickname: null, birthday: { month: 8, day: 19, year: null } },
        { name: 'Person F', nickname: null, birthday: { month: 2, day: 29, year: null } },
        { name: 'Person G', nickname: null, birthday: null },
      ],
      noName: 0,
      badBirthdays: 0,
    })
  })

  it('unfolds lines, decodes a QUOTED-PRINTABLE name and builds a name from N', () => {
    const text = vcf(
      'BEGIN:VCARD',
      'VERSION:2.1',
      'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Example;Caf=C3=A9;;;',
      'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Caf=C3=A9 Ex=',
      'ample',
      'END:VCARD',
      card('N:Example;Person;G;Dr.;', 'NICKNAME:Gee\\, the Second,Other', 'BDAY:1985-03-0', ' 4'),
      card('FN:Person Fol', ' ded'),
    )
    expect(parseVcards(text, THIS_YEAR).people).toEqual([
      { name: 'Café Example', nickname: null, birthday: null },
      {
        name: 'Person G Example',
        nickname: 'Gee, the Second',
        birthday: { month: 3, day: 4, year: 1985 },
      },
      { name: 'Person Folded', nickname: null, birthday: null },
    ])
  })

  it('leaves off an impossible or future birthday and a card with no name, and counts them', () => {
    const long = 'Person '.repeat(20)
    const out = parseVcards(
      vcf(
        card('FN:Person H', 'BDAY:2001-02-29'),
        card('FN:Person I', 'BDAY:2099-01-01'),
        card('FN:Person J', 'BDAY:--1332'),
        card('TEL:555-0100'),
        card(`FN:${long}`, `NICKNAME:${'Nick '.repeat(20)}`),
      ),
      THIS_YEAR,
    )
    expect(out.people.slice(0, 3).map((p) => p.birthday)).toEqual([null, null, null])
    expect(out).toMatchObject({ noName: 1, badBirthdays: 3 })
    // Cut to the contract's limits: every person passes people.import's input.
    for (const p of out.people) expect(ImportPerson.safeParse(p).success).toBe(true)
  })

  it('never puts a phone number, email, address, note or photo in its output', () => {
    const text = card(
      'FN:Person K',
      'TEL;TYPE=CELL:555-0123',
      'EMAIL;TYPE=HOME:someone@example.invalid',
      'ADR;TYPE=HOME:;;1 Example Street;Exampletown;;00000;',
      'NOTE;ENCODING=QUOTED-PRINTABLE:private words=',
      'NICKNAME:not a nickname',
      'PHOTO;ENCODING=b;TYPE=JPEG:UEhPVE9EQVRB',
      ' UEhPVE9NT1JF',
    )
    const out = parseVcards(text, THIS_YEAR)
    expect(out.people).toEqual([{ name: 'Person K', nickname: null, birthday: null }])
    const seen = JSON.stringify(out)
    for (const secret of [
      '555-0123',
      'example.invalid',
      'Example Street',
      'private',
      'not a nickname',
      'UEhPVE9',
    ]) {
      expect(seen).not.toContain(secret)
    }
  })

  it('reads thousands of cards with large photos in one pass', () => {
    const photo = Array.from({ length: 100 }, () => ` ${'A'.repeat(74)}`)
    const cards = Array.from({ length: 2000 }, (_, i) =>
      card(`FN:Person ${String(i)}`, 'BDAY:--0101', 'PHOTO;ENCODING=b;TYPE=JPEG:QUFB', ...photo),
    )
    const out = parseVcards(vcf(...cards), THIS_YEAR)
    expect(out.people).toHaveLength(2000)
    expect(out.people.every((p) => p.birthday?.month === 1)).toBe(true)
  })
})
