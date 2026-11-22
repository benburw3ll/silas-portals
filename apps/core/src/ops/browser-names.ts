// The browser link's fixed names (ADR-0051, #1015), shared by core, the CLI and the native
// messaging host program, which loads as little of core as it can.
import { join } from 'node:path'
import { keyringAccount } from '../secrets/key-provider.ts'

/** The native messaging host's name: what the extension connects to. */
export const HOST_NAME = 'com.silasportals.browser'
/** The extension's fixed id, from the `key` in its manifest (apps/extension/identity.txt). */
export const EXTENSION_ID = 'mlblklnmnmjhmgkkchgalobloeppljbh'
/** The only caller the host program answers: the browser passes it as the first argument. */
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`

/** The Credential Manager account of a home's link token, beside its master key. */
export const linkAccount = (home: string): string =>
  keyringAccount(home).replace(/^master-key-/, 'browser-link-')

/** The folder the link keeps in the home: the host's manifest and .cmd, the extension's copy. */
export const linkFolder = (home: string): string => join(home, 'browser')
/** Where a dev home keeps the token instead of Credential Manager. */
export const linkKeyFile = (home: string): string => join(linkFolder(home), 'link.key')
