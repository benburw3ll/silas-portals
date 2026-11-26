// The stored token's kind and scopes (ADR-0067, #1244), against a fake GitHub. Synthetic data.
import { describe, expect, it } from 'vitest'
import { Snapshot } from '../contract.ts'
import { boardAccess } from '../server/store.ts'
import { fakeGitHub, harness, later, world } from './fake-github.ts'

function setup(scopes: string | null) {
  const w = world()
  w.scopes = scopes
  return harness(fakeGitHub(w), w)
}

type Harness = ReturnType<typeof setup>
const snapshot = async (t: Harness) => Snapshot.parse(await t.call('github.status'))

describe('the token', () => {
  it.each([
    ['repo, project', 'classic', ['repo', 'project'], 'ready'],
    ['repo', 'classic', ['repo'], 'needs-project'],
    [null, 'fine-grained', [], 'needs-classic'],
  ] as const)(
    'with X-OAuth-Scopes %j reads as %s, and pull requests read all the same',
    async (scopes, kind, list, access) => {
      const t = setup(scopes)
      expect(boardAccess(await snapshot(t))).toBe('unknown')
      await t.job('github.poll')
      const snap = await snapshot(t)

      expect(snap).toMatchObject({ tokenKind: kind, scopes: list, error: null })
      expect(boardAccess(snap)).toBe(access)
      expect(snap.totals.open).toBe(1)
      expect(await t.plugin.status?.(t.make().ctx)).toEqual({ state: 'ready' })
    },
  )

  it('keeps the kind through a 304, and Look again asks afresh while boards are out of reach', async () => {
    const t = setup('repo')
    await t.job('github.poll')
    await t.job('github.poll', later(1))
    const users = () => t.gh.calls.filter((c) => c.path === '/user')
    expect(users().map((c) => c.status)).toEqual([200, 304])
    expect((await snapshot(t)).tokenKind).toBe('classic')

    // The owner adds the project scope to the same token, whose ETag still matches.
    t.w.scopes = 'repo, project'
    await t.call('github.refresh', {}, { now: later(2) })
    const last = users().at(-1)
    expect(last?.headers.has('if-none-match')).toBe(false)
    expect(last?.status).toBe(200)
    expect(boardAccess(await snapshot(t))).toBe('ready')
  })
})
