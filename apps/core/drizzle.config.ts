import { defineConfig } from 'drizzle-kit'

// Generates SQL migrations from the schema; core's own migrator applies them (src/db/migrate.ts).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/core.ts',
  out: './migrations/core',
})
