// The extension's manifest (Manifest V3), built by build.ts. Its permissions are exactly
// `nativeMessaging` (to reach core's host) and `alarms` (to reconnect), and every host a portal
// declares is an optional host permission, so the browser asks the owner before the first page
// of each. No content scripts, and none of cookies, tabs, scripting, webRequest or history.
import { originOf } from './fetch.ts'

export const PERMISSIONS = ['nativeMessaging', 'alarms'] as const

export function manifestOf(opts: { version: string; key: string; hosts: readonly string[] }) {
  return {
    manifest_version: 3,
    name: 'Silas Portals',
    version: opts.version,
    description: 'Fetches the signed-in pages your Silas portals ask for. Read-only.',
    // The public half of a key pair whose private half was never kept: it fixes the unpacked
    // extension's id, which the native host is bound to.
    key: opts.key,
    minimum_chrome_version: '116',
    background: { service_worker: 'worker.js', type: 'module' },
    action: { default_title: 'Silas Portals', default_popup: 'popup.html' },
    permissions: [...PERMISSIONS],
    optional_host_permissions: opts.hosts.map(originOf),
  }
}
