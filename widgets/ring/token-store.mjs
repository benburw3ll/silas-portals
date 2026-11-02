// Shared token persistence. Use getApi() in the widget; it saves rotated refresh tokens automatically.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const dir = path.dirname(fileURLToPath(import.meta.url))
export const tokenPath = 'C:\\Users\\Ben\\widgetbutler\\secrets\\ring-token.json'
export function saveToken(refreshToken) {
  const tmp = tokenPath + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ refreshToken, updatedAt: new Date().toISOString() }))
  fs.renameSync(tmp, tokenPath)
  try { execFileSync('icacls', [tokenPath, '/inheritance:r', '/grant:r', `${process.env.USERNAME || 'Ben'}:F`], { stdio: 'ignore' }) } catch {}
}
export function loadToken() { return JSON.parse(fs.readFileSync(tokenPath, 'utf8')).refreshToken }
export async function getApi(opts = {}) {
  const { RingApi } = await import('ring-client-api')
  const api = new RingApi({ refreshToken: loadToken(), ...opts })
  api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { if (newRefreshToken) saveToken(newRefreshToken) })
  return api
}
