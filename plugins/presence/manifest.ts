import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'presence',
  name: 'Presence',
  version: '0.1.0',
  description: 'Whether the owner is home, from a named device seen on the home network.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 340 }, wide: { width: 656, height: 760 }, tile: 1 },
  keywords: ['home', 'away'],
  scene: { glyph: 'house' },
  master: defineMaster({
    knows: {
      catalog: [
        'Home or away since when, named devices last seen, the Apple sign-in state, by presence.status: no place or address.',
      ],
      // The data catalog (#106): every table is activity (ADR-0036), as its README and schema
      // record, the away minutes and the pause too.
      data: [
        {
          name: 'presence_changes',
          kind: 'table',
          about: 'Each arrival and departure, home or a named place, with its time and day',
          granularity: 'moment',
          class: 'activity',
          readBy: ['presence.status', 'presence.kept'],
        },
        {
          name: 'presence_sightings',
          kind: 'table',
          about: 'When each named device was last seen on the home network, kept a day',
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.status', 'presence.kept'],
        },
        {
          name: 'presence_fixes',
          kind: 'table',
          about:
            'The last location the owner shared or Find My pulled: coordinates, accuracy and the place it is in',
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.kept'],
        },
        {
          name: 'presence_places',
          kind: 'table',
          about: "The owner's named places: label, centre, radius and whether it counts as home",
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.places'],
        },
        {
          name: 'presence_settings',
          kind: 'table',
          about:
            'The minutes with no sighting that count as away, the pause, and when the Apple sign-in began or Apple ended it',
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.status'],
        },
        // Find My (O45, ADR-0084): no action that reads these is a tool.
        {
          name: 'presence_items',
          kind: 'table',
          about: "The owner's Find My items: the owner's label for each and when it was added",
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.items'],
        },
        {
          name: 'presence_item_reports',
          kind: 'table',
          about:
            "Each item's last report: coordinates, accuracy and the place it is in, kept a day",
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.kept', 'presence.items'],
        },
        {
          name: 'presence_item_changes',
          kind: 'table',
          about: "Each item's arrival at and departure from a named place, with its time and day",
          granularity: 'moment',
          class: 'activity',
          readBy: ['presence.kept', 'presence.items'],
        },
      ],
    },
    // A sense (ADR-0036): what is kept, the pause, the delete and the settings are the owner's
    // alone, in the widget. Never: no automation, portal or nudge may call them (the host's guard).
    may: {
      // Silas's one read (#1083): home or away, since when, and the pause.
      'presence.status': 'auto',
      'presence.kept': 'never',
      'presence.setPaused': 'never',
      'presence.setSettings': 'never',
      'presence.forget': 'never',
      // The search for the phone and the named devices (ADR-0086 decision 2): the owner's alone,
      // in the body. No other caller learns what is on the home network.
      'presence.searchStart': 'never',
      'presence.searchStatus': 'never',
      'presence.searchKeep': 'never',
      'presence.removeDevice': 'never',
      // The places are the owner's settings (ADR-0036 decision 5): no other caller reads them.
      'presence.places': 'never',
      'presence.savePlace': 'never',
      'presence.deletePlace': 'never',
      // Apple (ADR-0086): the sign-in, the device list and Play sound are the owner's alone, in
      // the body.
      'presence.appleSignIn': 'never',
      'presence.appleSignOut': 'never',
      'presence.appleDevices': 'never',
      'presence.playSound': 'never',
      'presence.items': 'never',
      'presence.renameItem': 'never',
      'presence.removeItem': 'never',
      'presence.importItems': 'never',
    },
  }),
  // Off in every home until the owner switches it on (ADR-0036 decision 1).
  offByDefault: true,
})
