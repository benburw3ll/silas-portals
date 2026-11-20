import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'amazon',
  name: 'Amazon',
  version: '0.1.0',
  description: 'Your Amazon orders, and a cart built from what you usually buy.',
  apiVersion: SDK_API_VERSION,
  // Words besides the name that mean this portal, such as 'lamp' or 'scene': a message with one
  // of them gets this portal's tools. Words from the owner's data come from definePlugin's terms.
  keywords: [],
  // Its face in the desktop scene (#388): the orb's glyph (lamp, door, dish, scale, band, frame,
  // chain, jar, hourglass or generic) and its glance views, each { id, label, shape } with shape
  // line, still, graph or due and a payload from definePlugin's `glance` hook. With a widget it
  // already has the free `line` view, from its state and daily line.
  scene: { glyph: 'generic' },
  // The portal master (ADR-0025): what it knows, wants, watches, nudges, may do and learns. Wants
  // default to no goal, nudges and automations ship off, and a write ships as ask, never auto.
  master: defineMaster({}),
})
