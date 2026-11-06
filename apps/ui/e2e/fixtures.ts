// Each page gets window.__WB__ before any script runs, as the shell's init script gives it
// (apps/desktop/src-tauri/src/windows.rs): core's address, a token and core's API version. And
// no test passes while the page breaks core's content security policy (apps/core/src/http/ui.ts).
import { test as base, expect } from '@playwright/test'

export { expect }

export const test = base.extend({
  page: async ({ page, baseURL }, provide) => {
    const coreUrl = baseURL ?? ''
    const health = (await (await fetch(`${coreUrl}/v1/health`)).json()) as { apiVersion: number }
    const boot = {
      coreUrl,
      token: process.env.SILAS_E2E_TOKEN ?? '',
      apiVersion: health.apiVersion,
    }
    await page.addInitScript((b) => {
      ;(window as { __WB__?: unknown }).__WB__ = Object.freeze(b)
    }, boot)
    const violations: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) {
        violations.push(msg.text())
      }
    })
    await provide(page)
    expect(violations).toEqual([])
  },
})
