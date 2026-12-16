import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'money',
  name: 'Money',
  version: '0.1.0',
  description:
    "Adds cash in to the owner's money site: a Telegram message that is only a dollar amount. Shows the last ones sent.",
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 380 }, wide: { width: 656, height: 760 }, tile: 1 },
  // It writes to a site outside, and takes a bare dollar amount away from Silas: off until the
  // owner switches it on (the hub's Portals page).
  offByDefault: true,
  keywords: ['cash in'],
  // Its own line on the rail, so a quiet day says the month's cash in, not "No data yet" (#1272).
  scene: { glyph: 'banknote', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // The portal master (ADR-0025): what it knows. No wants, nudges or automations, and no action
  // that writes: only the owner's own message adds cash in (ADR-0096).
  master: defineMaster({
    knows: {
      data: [
        {
          name: 'money_cash_in',
          kind: 'table',
          about:
            'Each cash-in amount sent from Telegram, in cents: its day and whether the money site has it',
          unit: 'minor',
          granularity: 'moment',
          class: 'finance',
          readBy: ['money.recent'],
        },
      ],
    },
    may: { 'money.recent': 'auto' },
  }),
})
