// The hand-written pages under fixtures/pages/, by file name.
import { readFileSync } from 'node:fs'

export const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/pages/${name}`, import.meta.url), 'utf8')
