import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./check-personal.ts', import.meta.url))

let repo: string
beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'wb-check-personal-'))
  execFileSync('git', ['init', '-q'], { cwd: repo })
})
afterEach(async () => {
  await rm(repo, { recursive: true, force: true })
})

/** Adds the files to the index, as a commit made without the hooks would hold them. */
async function track(files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(repo, file, '..'), { recursive: true })
    await writeFile(join(repo, file), text)
  }
  execFileSync('git', ['add', '--', ...Object.keys(files)], { cwd: repo })
}

const check = () => spawnSync(process.execPath, [script], { cwd: repo, encoding: 'utf8' })

describe('check-personal', () => {
  it('refuses a tracked file that must never be committed, which only the pre-commit hook saw', async () => {
    await track({ 'data/hub.json': '{}', 'secrets/bot.key': 'x', 'src/a.ts': 'export {}\n' })
    const run = check()
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('data/hub.json: never commit this')
    expect(run.stderr).toContain('secrets/bot.key: never commit this')
    expect(run.stderr).not.toContain('src/a.ts')
  })

  it('passes a clean repo', async () => {
    await track({ 'src/a.ts': 'export {}\n', 'README.md': '# A\n' })
    expect(check().status).toBe(0)
  })
})
