import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'whoop',
  name: 'WHOOP',
  version: '0.1.0',
  description:
    "Recovery, strain and sleep from WHOOP's developer API (v2), with HRV, resting heart rate and a 7-day chart.",
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's WHOOP widget (ADR-0012): shadow mode until `cli plugins mode whoop write`.
  replaces: { widget: 'whoop', actions: ['whoop_data'] },
  // WHOOP's registered redirect URI, http://localhost:8767/callback (ADR-0016).
  callbackPorts: [8767],
})
