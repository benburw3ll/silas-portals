// __NAME__ widget, hub side: what the Telegram bot can read or do here. Reads the same files as __KEY__-widget.ps1.
import * as P from '../../shared/paths.mjs'
import { readJson, tool } from '../../hub/lib.mjs'
function __KEY__Data() { return { ok: true, ...readJson(`${P.DATA}\\__KEY__.json`) } }
export const tools = [
  tool('__KEY___data', '__NAME__ widget: <what it returns>. Use for <the questions it answers>.', {}, __KEY__Data),
]
// Short names for the Bot tab's switches.
export const labels = { __KEY___data: 'Read <thing>' }
