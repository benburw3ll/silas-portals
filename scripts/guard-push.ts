// pre-push hook: main only changes through merged PRs.
import { readFileSync } from 'node:fs'
import { checkPushRefs } from './lib/guards.ts'

const problem = checkPushRefs(readFileSync(0, 'utf8'))
if (problem !== null) {
  console.error(problem)
  process.exit(1)
}
