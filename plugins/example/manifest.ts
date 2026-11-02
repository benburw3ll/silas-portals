import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'example',
  name: 'Example',
  version: '0.1.0',
  description: 'A fixture plugin that exercises the SDK. Loaded only in dev and tests.',
  apiVersion: SDK_API_VERSION,
  devOnly: true,
})
