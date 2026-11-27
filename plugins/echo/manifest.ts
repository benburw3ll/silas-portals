import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'echo',
  name: 'Echo',
  version: '0.1.0',
  description:
    'A Matter bridge an Echo pairs with, named switches a voice can turn on and off, and sayings the hub makes it speak.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 360 }, wide: { width: 656, height: 760 }, tile: 1 },
  keywords: ['switch', 'voice'],
  scene: { glyph: 'speaker' },
  master: defineMaster({
    // The data catalog (#106): names and switches only, never the words a saying speaks.
    knows: {
      data: [
        {
          name: 'echo_switches',
          kind: 'table',
          about: 'Named switches the Echo turns on and off by voice, and which are on',
          granularity: 'latest',
          class: 'general',
          readBy: [
            'echo.status',
            'echo.switches',
            'echo.addSwitch',
            'echo.removeSwitch',
            'echo.setSwitch',
          ],
        },
        {
          name: 'echo_sayings',
          kind: 'table',
          about: 'Named sayings an Echo routine speaks on, and when each was last said',
          granularity: 'latest',
          class: 'general',
          readBy: ['echo.sayings', 'echo.addSaying', 'echo.removeSaying', 'echo.say'],
        },
        {
          name: 'echo_settings',
          kind: 'table',
          about: 'The network adapter the bridge is pinned to, or none for every adapter',
          granularity: 'latest',
          class: 'general',
          readBy: ['echo.status'],
        },
      ],
    },
    // Every write waits for the owner's OK; the codes and the pairing are the owner's, in the widget.
    may: {
      'echo.addSwitch': 'ask',
      'echo.removeSwitch': 'ask',
      'echo.setSwitch': 'ask',
      // A saying speaks in a room: an automation or a nudge runs it only once the owner sets auto.
      'echo.addSaying': 'ask',
      'echo.removeSaying': 'ask',
      'echo.say': 'ask',
      'echo.status': 'never',
      'echo.pair': 'never',
      'echo.forgetPairing': 'never',
      'echo.setAdapter': 'never',
    },
  }),
  // ADR-0034's conditions all hold (docs/security/echo-bridge.md). Off in every home, dev ones
  // included, until the owner switches it on: only that switch starts the bridge (condition 12).
  offByDefault: true,
})
