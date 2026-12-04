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
        'Home or away since when, named devices last seen, the Apple sign-in state, by presence.status: no address.',
        // How home or away is known, and how the owner's rule on leaving is made (#1410).
        "Home or away comes from the owner's phone seen on the home Wi-Fi; nothing else decides it.",
        'The away time: minutes with no sighting before presence.left (default 12), set in the Presence body.',
        'A rule "after N minutes away" is an automation on presence.left: its wait is the away time, set in the body.',
        // A rule's check (#1419): switches only, no time or device.
        'A rule "only while I am away" asks presence.now: known, home and paused, from the stored state.',
      ],
      // The data catalog (#106): every table is activity (ADR-0036), as its README and schema
      // record, the away minutes and the pause too.
      data: [
        {
          name: 'presence_changes',
          kind: 'table',
          about: 'Each arrival home and departure, with its time and day',
          granularity: 'moment',
          class: 'activity',
          readBy: ['presence.status', 'presence.kept', 'presence.now'],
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
          name: 'presence_settings',
          kind: 'table',
          about:
            'The minutes with no sighting that count as away, the pause, and when the Apple sign-in began or Apple ended it',
          granularity: 'latest',
          class: 'activity',
          readBy: ['presence.status', 'presence.now'],
        },
      ],
    },
    // A sense (ADR-0036): what is kept, the pause, the delete and the settings are the owner's
    // alone, in the widget. Never: no automation, portal or nudge may call them (the host's guard).
    may: {
      // Silas's one read (#1083): home or away, since when, and the pause.
      'presence.status': 'auto',
      // A rule's check (#1419): home, known and paused as switches, nothing else.
      'presence.now': 'auto',
      'presence.kept': 'never',
      'presence.setPaused': 'never',
      'presence.setSettings': 'never',
      'presence.forget': 'never',
      // The search for the phone and the named devices (ADR-0087 decision 2): the owner's alone,
      // in the body. No other caller learns what is on the home network.
      'presence.searchStart': 'never',
      'presence.searchStatus': 'never',
      'presence.searchKeep': 'never',
      'presence.removeDevice': 'never',
      // Apple (ADR-0087): the sign-in, the device list and Play sound are the owner's alone, in
      // the body.
      'presence.appleSignIn': 'never',
      'presence.appleSignOut': 'never',
      'presence.appleDevices': 'never',
      'presence.playSound': 'never',
    },
  }),
  // Off in every home until the owner switches it on (ADR-0036 decision 1).
  offByDefault: true,
})
