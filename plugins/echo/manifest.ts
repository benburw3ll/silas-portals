import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'echo',
  name: 'Echo',
  version: '0.1.0',
  description:
    'A Matter bridge an Echo pairs with, and named switches a voice can turn on and off.',
  apiVersion: SDK_API_VERSION,
  keywords: ['switch', 'voice'],
  scene: { glyph: 'generic' },
  master: defineMaster({
    // Every write waits for the owner's OK; the codes and the pairing are the owner's, in the widget.
    may: {
      'echo.addSwitch': 'ask',
      'echo.removeSwitch': 'ask',
      'echo.setSwitch': 'ask',
      'echo.status': 'never',
      'echo.pair': 'never',
      'echo.forgetPairing': 'never',
      'echo.setAdapter': 'never',
    },
  }),
  // ADR-0034's conditions all hold (docs/security/echo-bridge.md). Only the home's own switch for
  // the portal, never a default, starts the bridge (condition 12).
})
