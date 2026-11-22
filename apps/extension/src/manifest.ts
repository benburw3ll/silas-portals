// The extension's manifest (Manifest V3), built by build.ts. Its permissions are exactly
// `nativeMessaging` (to reach core's host), `alarms` (to reconnect) and `storage` (the drawn
// switches, and the ids of the tabs a drawn read opened, which must not outlive the browser's
// session), and every host a portal declares is an optional host permission, so the browser asks
// the owner before the first page of each. When a portal declares a host drawn (ADR-0052),
// `scripting` is an optional permission, asked for only when the owner turns drawn reading on for
// a site; acting (ADR-0054) uses the same grant and asks for nothing more. No content scripts, no
// externally_connectable, and none of cookies, tabs, webRequest, history or declarativeNetRequest.
import { originOf } from './fetch.ts'

/** What the extension does, as the browser's extensions page shows it (ADR-0054). */
export const MANIFEST_DESCRIPTION =
  'Reads the pages your Silas portals ask for, and clicks and types where you switch it on. Places no order without your Buy now.'

export const PERMISSIONS = ['nativeMessaging', 'alarms', 'storage'] as const
/** Asked for in the owner's click on a site's drawn switch, never at load (ADR-0052). */
export const OPTIONAL_PERMISSIONS = ['scripting'] as const

export function manifestOf(opts: {
  version: string
  key: string
  hosts: readonly string[]
  /** The hosts a portal reads drawn: with none, `scripting` isn't even optional. */
  drawnHosts?: readonly string[]
}) {
  return {
    manifest_version: 3,
    name: 'Silas Portals',
    version: opts.version,
    // Chrome takes at most 132 characters here.
    description: MANIFEST_DESCRIPTION,
    // The public half of a key pair whose private half was never kept: it fixes the unpacked
    // extension's id, which the native host is bound to.
    key: opts.key,
    minimum_chrome_version: '116',
    background: { service_worker: 'worker.js', type: 'module' },
    action: { default_title: 'Silas Portals', default_popup: 'popup.html' },
    permissions: [...PERMISSIONS],
    ...((opts.drawnHosts ?? []).length > 0
      ? { optional_permissions: [...OPTIONAL_PERMISSIONS] }
      : {}),
    optional_host_permissions: opts.hosts.map(originOf),
  }
}
