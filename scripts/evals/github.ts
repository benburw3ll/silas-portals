// The GitHub portal in an eval pass (#1250): wired to a made-up GitHub (the portal's own test
// fake, plugins/github/test/fake-board.ts), so the board scenarios read made-up repositories and
// nothing reaches the real GitHub, whatever a scenario asks. Its token is a made-up value, stored
// in the pass's own eval home only. A move Silas asks for waits behind Run there, as anywhere.
import type { RunningCore } from '../../apps/core/src/core.ts'
import { PLUGINS } from '../../apps/core/src/plugins/plugins.gen.ts'
import { githubPlugin } from '../../plugins/github/server/index.ts'
import { boardFetch } from '../../plugins/github/test/fake-board.ts'
import { TOKEN } from '../../plugins/github/test/fake-github.ts'
import type { PluginDef } from '../../packages/sdk/src/index.ts'

const GITHUB = 'github'

/** The plugins a pass's core runs: the compiled ones, with GitHub's on the made-up GitHub. */
export function evalPlugins(plugins: readonly PluginDef[] = PLUGINS): PluginDef[] {
  const fake = boardFetch()
  return plugins.map((p) => (p.manifest.id === GITHUB ? githubPlugin({ fetch: fake.http }) : p))
}

/** Stores the made-up token in the pass's home, and reads the boards once from the made-up GitHub. */
export async function seedGitHub(core: Pick<RunningCore, 'secrets' | 'plugins'>): Promise<void> {
  if (!core.plugins.registry.plugins.some((p) => p.manifest.id === GITHUB)) return
  await core.secrets.set(`${GITHUB}.token`, TOKEN)
  const read = await core.plugins.call(`${GITHUB}.refreshBoards`, {})
  if (!read.ok) throw new Error(`The eval's boards weren't read: ${read.error}`)
}
