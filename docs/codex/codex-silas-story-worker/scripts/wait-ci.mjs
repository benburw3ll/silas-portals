#!/usr/bin/env node
// Waits for CI on one commit over REST, once a minute, instead of `gh pr checks --watch`
// (GraphQL every few seconds, which trips GitHub's secondary rate limit).
//
//   node wait-ci.mjs <sha> [--timeout-min 30]
//
// Prints each check run's name and conclusion at the end. Exit 0 when every run passed (success,
// skipped or neutral), 1 when one failed, 2 on a timeout or when GitHub could not be read.
import { execFileSync } from 'node:child_process'

const REPO = 'benburw3ll/silas-portals'
const GATE = 'pnpm check'
const args = process.argv.slice(2)
const sha = args.find((a) => /^[0-9a-f]{7,40}$/i.test(a))
const at = args.indexOf('--timeout-min')
const timeoutMin = at === -1 ? 30 : Number(args[at + 1])
if (!sha) {
  console.error('usage: node wait-ci.mjs <commit sha> [--timeout-min 30]')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const read = () =>
  JSON.parse(
    execFileSync('gh', ['api', `repos/${REPO}/commits/${sha}/check-runs?per_page=100`], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  ).check_runs
const OK = new Set(['success', 'skipped', 'neutral'])

const deadline = Date.now() + timeoutMin * 60_000
let misses = 0
for (;;) {
  let runs
  try {
    runs = read()
    misses = 0
  } catch (err) {
    misses += 1
    console.error(
      `could not read checks (${misses}): ${String(err.stderr || err.message).split('\n')[0]}`,
    )
    if (misses >= 5) process.exit(2)
    await sleep(120_000)
    continue
  }
  const done = runs.length > 0 && runs.every((r) => r.status === 'completed')
  const gate = runs.find((r) => r.name === GATE)
  if (done && gate) {
    for (const r of runs)
      console.log(`${OK.has(r.conclusion) ? 'ok  ' : 'FAIL'} ${r.name}: ${r.conclusion}`)
    const failed = runs.filter((r) => !OK.has(r.conclusion))
    if (failed.length) {
      console.log(`\nFailed: ${failed.map((r) => `${r.name} ${r.html_url}`).join('\n')}`)
      console.log('Read the log: gh run view --log-failed --job <job id from the url>')
    }
    process.exit(failed.length ? 1 : 0)
  }
  if (Date.now() > deadline) {
    console.log(
      `Timed out after ${timeoutMin} min; ${runs.filter((r) => r.status !== 'completed').length} still running.`,
    )
    process.exit(2)
  }
  const pending = runs.filter((r) => r.status !== 'completed').map((r) => r.name)
  console.error(`waiting: ${runs.length ? pending.join(', ') || GATE : 'no checks yet'}`)
  await sleep(60_000)
}
