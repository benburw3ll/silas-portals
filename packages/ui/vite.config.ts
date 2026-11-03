// Serves the gallery on its own: `pnpm --filter @widgetbutler/ui gallery`.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'gallery',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5180, strictPort: true },
})
