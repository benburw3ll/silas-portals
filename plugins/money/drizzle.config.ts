import { defineConfig } from 'drizzle-kit'

// Generates this plugin's SQL migrations; core applies them after its own (ADR-0012).
export default defineConfig({
  dialect: 'sqlite',
  schema: './server/schema.ts',
  out: './migrations',
})
