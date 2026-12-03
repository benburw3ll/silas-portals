import { describe, expect, it } from 'vitest'
import {
  formatLock,
  LockError,
  parseLock,
  parsePins,
  pthText,
  pythonTooNew,
  tooNew,
  wheelFits,
  withoutLaunchers,
  type LockedWheel,
} from './findmy-stage.ts'

/** Made-up hashes and URLs in PyPI's shape: no real package. */
const hex = (c: string): string => c.repeat(64)
const wheel = (name: string, file: string, c: string): LockedWheel => ({
  name,
  version: file.split('-')[1] ?? '',
  file,
  url: `https://files.pythonhosted.org/packages/aa/bb/${hex('0').slice(0, 60)}/${file}`,
  sha256: hex(c),
  uploaded: '2026-01-01T00:00:00.000000Z',
})
const WHEELS = [
  wheel('example-pure', 'example_pure-1.0.0-py3-none-any.whl', 'a'),
  wheel('example-native', 'example_native-2.0.0-cp313-cp313-win_amd64.whl', 'b'),
  wheel('example-abi3', 'example_abi3-3.0.0-cp311-abi3-win_amd64.whl', 'c'),
]

describe('parseLock', () => {
  it('reads back the lock formatLock writes, sorted by name', () => {
    expect(parseLock(formatLock(WHEELS)).map((w) => w.name)).toEqual([
      'example-abi3',
      'example-native',
      'example-pure',
    ])
    expect(parseLock(formatLock(WHEELS))).toEqual(expect.arrayContaining(WHEELS))
  })

  it('fails on a package line without its hash, so staging stops before pip runs', () => {
    const noHash = formatLock(WHEELS).replace(/ --hash=sha256:a{64}/, '')
    expect(() => parseLock(noHash)).toThrow(LockError)
    expect(() => parseLock(noHash)).toThrow(/example-pure needs exactly one --hash/)
    const shortHash = formatLock(WHEELS).replace(/a{64}/, 'a'.repeat(63))
    expect(() => parseLock(shortHash)).toThrow(/needs exactly one --hash/)
  })

  it('fails on a wheel from another host, an sdist, or a wheel for another platform', () => {
    const text = formatLock(WHEELS)
    expect(() => parseLock(text.replaceAll('files.pythonhosted.org', 'example.com'))).toThrow(
      /only https:\/\/files.pythonhosted.org/,
    )
    expect(() => parseLock(text.replace('py3-none-any.whl', 'tar.gz'))).toThrow(/isn't a wheel/)
    expect(() => parseLock(text.replace('cp313-win_amd64', 'cp313-manylinux_2_28_x86_64'))).toThrow(
      /isn't a wheel/,
    )
    expect(() => parseLock('')).toThrow(/pins no package/)
  })
})

describe('the staged Python', () => {
  it('takes wheels for CPython 3.13 on Windows amd64, or pure Python 3, and nothing else', () => {
    expect(wheelFits('a-1-py3-none-any.whl')).toBe(true)
    expect(wheelFits('a-1-py2.py3-none-any.whl')).toBe(true)
    expect(wheelFits('a-1-cp37-abi3-win_amd64.whl')).toBe(true)
    expect(wheelFits('a-1-cp313-cp313-win_amd64.whl')).toBe(true)
    expect(wheelFits('a-1-cp314-cp314-win_amd64.whl')).toBe(false)
    expect(wheelFits('a-1-cp315-abi3-win_amd64.whl')).toBe(false)
    expect(wheelFits('a-1-cp313-cp313-win_arm64.whl')).toBe(false)
    expect(wheelFits('a-1-py2-none-any.whl')).toBe(false)
  })

  it('puts only its own library and site-packages on the path', () => {
    expect(pthText('3.13.17')).toBe('python313.zip\r\n.\r\n../site-packages\r\n')
  })

  it('refuses pins from anywhere but python.org and PyPI', () => {
    const pins = {
      python: {
        version: '3.13.0',
        url: 'https://www.python.org/ftp/python/3.13.0/python-3.13.0-embed-amd64.zip',
        sha256: hex('d'),
      },
      pip: {
        version: '1.0',
        url: 'https://files.pythonhosted.org/packages/aa/bb/cc/pip-1.0-py3-none-any.whl',
        sha256: hex('e'),
      },
    }
    expect(parsePins(JSON.stringify(pins)).python.version).toBe('3.13.0')
    const elsewhere = { ...pins, python: { ...pins.python, url: 'https://example.com/python.zip' } }
    expect(() => parsePins(JSON.stringify(elsewhere))).toThrow(/only https:\/\/www.python.org/)
  })

  it('drops the removed launchers from a RECORD, so a stage is the same bytes from any folder', () => {
    const record = [
      '../../bin/example.exe,sha256=abc,100',
      'example/__init__.py,sha256=def,10',
      '../../Scripts/example.exe,sha256=ghi,100',
      'example-1.0.dist-info/RECORD,,',
      '',
    ].join('\r\n')
    expect(withoutLaunchers(record)).toBe(
      'example/__init__.py,sha256=def,10\r\nexample-1.0.dist-info/RECORD,,\r\n',
    )
  })

  it('counts a file under 3 days old as too new', () => {
    const now = new Date('2026-01-10T00:00:00.000Z')
    expect(tooNew('2026-01-08T00:00:00.000Z', now)).toBe(true)
    expect(tooNew('2026-01-07T00:00:00.000Z', now)).toBe(false)
  })

  it('refuses a Python python.org published under 3 days ago, or one it gives no date for', () => {
    const now = new Date('2026-01-10T00:00:00.000Z')
    expect(pythonTooNew('3.13.0', 'Wed, 07 Jan 2026 00:00:00 GMT', now)).toBeNull()
    expect(pythonTooNew('3.13.0', 'Thu, 08 Jan 2026 12:00:00 GMT', now)).toBe(
      'Python 3.13.0 was published 1.5 days ago: under 3 days.',
    )
    expect(pythonTooNew('3.13.0', null, now)).toMatch(/no date for Python 3\.13\.0/)
    expect(pythonTooNew('3.13.0', 'yesterday', now)).toMatch(/no date/)
  })
})
