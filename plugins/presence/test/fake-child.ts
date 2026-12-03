// A fake Find My helper process for process.test.ts: three streams and an exit, with a test's own
// answers. It reads the request lines written to its stdin and answers what `respond` returns;
// nothing starts Python or reaches Apple.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { SpawnOptions } from 'node:child_process'
import type { SpawnHelper } from '../server/apple/process.ts'

export interface FakeRequest {
  id: number
  op: string
  [field: string]: unknown
}

/** What the fake does with one request: a line to answer with, or nothing to stay silent. */
export type Respond = (req: FakeRequest, child: FakeChild) => string | undefined

export const ok = (id: number, answer: unknown): string => JSON.stringify({ id, ok: true, answer })
export const failed = (id: number, error: string): string =>
  JSON.stringify({ id, ok: false, error })

export class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  /** Every request it read, in order. */
  readonly requests: FakeRequest[] = []
  killed = false

  constructor(respond: Respond) {
    super()
    let buffer = ''
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk: string) => {
      buffer += chunk
      for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
        const req = JSON.parse(buffer.slice(0, nl)) as FakeRequest
        buffer = buffer.slice(nl + 1)
        this.requests.push(req)
        this.answer(respond(req, this))
      }
    })
  }

  /** Writes one answer line, as the helper does on stdout. */
  answer(line: string | undefined): void {
    if (line !== undefined) this.stdout.write(`${line}\n`)
  }

  kill(): boolean {
    if (this.killed) return false
    this.killed = true
    queueMicrotask(() => this.emit('exit', null, 'SIGTERM'))
    return true
  }

  /** The helper ends by itself, as when Python crashes. */
  crash(): void {
    this.emit('exit', 1, null)
  }
}

/** A spawn that makes fake children and remembers how each was started. */
export function fakeSpawn(respond: Respond): {
  spawn: SpawnHelper
  started: { file: string; args: readonly string[]; options: SpawnOptions; child: FakeChild }[]
} {
  const started: {
    file: string
    args: readonly string[]
    options: SpawnOptions
    child: FakeChild
  }[] = []
  const spawn: SpawnHelper = (file, args, options) => {
    const child = new FakeChild(respond)
    started.push({ file, args, options, child })
    return child
  }
  return { spawn, started }
}
