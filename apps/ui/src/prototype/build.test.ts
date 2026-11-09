import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../../vite.config.ts'

// Core serves whatever the built UI folder holds (ADR-0027), so the dev-only prototype (#385)
// must never be a build input; scripts/bundle-core.ts refuses a build that holds it as well.
describe('the scene prototype', () => {
  it('exists for the dev server', () => {
    expect(existsSync(join(import.meta.dirname, '..', '..', 'prototype.html'))).toBe(true)
  })

  it('is not a build input', () => {
    expect(Object.keys(config.build?.rolldownOptions?.input ?? {}).sort()).toEqual([
      'hub',
      'scene',
      'widget',
    ])
  })
})
