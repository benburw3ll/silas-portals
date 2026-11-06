import { describe, expect, it } from 'vitest'
import { buildStamp, type Git } from './build-stamp.ts'

const now = new Date('2026-01-02T03:04:05.000Z')
/** A git that answers for one made-up commit, with this `git status --porcelain` output. */
const git =
  (status: string): Git =>
  (args) =>
    args[0] === 'rev-parse' ? '1a2b3c4\n' : args[0] === 'log' ? '1767225600\n' : status

describe('buildStamp', () => {
  it('names the commit, and says when the tree was dirty', () => {
    const clean = {
      id: '1a2b3c4',
      commit: '1a2b3c4',
      commitTime: '2026-01-01T00:00:00.000Z',
      dirty: false,
      builtAt: '2026-01-02T03:04:05.000Z',
    }
    expect(buildStamp(git(''), now)).toEqual(clean)
    expect(buildStamp(git(' M apps/core/src/core.ts\n'), now)).toEqual({
      ...clean,
      id: '1a2b3c4-dirty',
      dirty: true,
    })
  })

  it('still makes a stamp when git cannot be read', () => {
    const noGit: Git = () => {
      throw new Error('git is not here')
    }
    expect(buildStamp(noGit, now)).toEqual({
      id: 'unknown',
      commit: null,
      commitTime: null,
      dirty: null,
      builtAt: '2026-01-02T03:04:05.000Z',
    })
  })
})
