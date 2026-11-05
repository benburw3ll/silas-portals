// Ring on the server. Skeleton for M7: the server agent fills this in (see the M7 plan).
import { definePlugin } from '@widgetbutler/sdk'
import { updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

export default definePlugin({ manifest, events: [updated] })
