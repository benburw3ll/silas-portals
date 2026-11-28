// Builds the extension's test build (build.ts --test-grants, into e2e/dist) before the spec runs.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export default function setup(): void {
  const here = fileURLToPath(new URL('..', import.meta.url))
  execFileSync(process.execPath, ['build.ts', '--test-grants'], { cwd: here, stdio: 'inherit' })
}
