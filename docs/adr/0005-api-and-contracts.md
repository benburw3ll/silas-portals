# 0005. Hono API, zod contracts, actions as the single unit of behaviour

- Status: Accepted; amended by [0026](0026-portals-talk-through-core.md) (events, aliases)
- Date: 2026-11-01
- Deciders: Benny

## Context

In v0.1, one behaviour (for example "set the lights") is written several times: a Telegram command, a bot AI tool, an action in `hub/actions.mjs`, a panel button and the widget's own PowerShell. The copies drift apart. The API has no schemas.

The audit found these security holes:

- `POST /alert` is unauthenticated.
- `Bearer constructor` counts as a valid token, because tokens are looked up in a plain object.
- The admin token is served at `GET /`.
- The Ring server checks neither auth nor Host.

## Decision

- **HTTP:**
  - Hono on `@hono/node-server`, version 2.0.10 or later. WebSocket support is built into it; `@hono/node-ws` is deprecated.
  - Bound to `127.0.0.1` only.
  - Routes are versioned under `/v1`.
- **Contracts:** each plugin's `contract.ts` holds zod v4 schemas for its actions, events and settings. Core and UI import the same schemas. The UI client is typed from these contracts, not from `hc<typeof app>` inference, which slows down and breaks as routes grow.
- **Actions are the unit.** `defineAction({ name, input, output, scopes, run })` is written once and becomes:
  - an HTTP route, `POST /v1/actions/<plugin>.<name>`, with input and output checked against the schema;
  - a Claude tool, via `toClaudeTool()`. It uses `z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' })`. For strict tools it moves unsupported limits into the description and sets `additionalProperties: false`. Inputs are always re-checked with zod.
  - a Telegram command and a UI hook (`useAction`).
- **Action names are a public contract:** prompts, rules and chat memory mention them, so a rename keeps an alias.
- **Events** are typed topics on the `/v1/events` WebSocket. Core keeps the last value per topic, so new subscribers get the current state at once and widgets stop polling.
- **Security:**
  - Core accepts only Host `127.0.0.1:<port>` and the app's own Origins (`http://tauri.localhost`, plus the Vite dev server in development).
  - Tokens are stored as SHA-256 hashes, looked up in a `Map`, and carry scopes.
  - Each widget window gets a token limited to its own plugin, injected by the shell's init script. Tokens never appear in a URL or in HTML.
  - Nothing is unauthenticated except `/v1/health`.

## Consequences

- One definition per behaviour, so the bot, the UI and the API can't drift apart.
- Schema snapshot tests catch accidental API changes.
- Contract types are maintained by hand next to the routes; check-plugins verifies that each declared action is registered.

## Alternatives considered

- **Fastify:** a mature JSON-schema ecosystem, but it is tied to Node. Hono's standard Request/Response lets `app.request()` tests run without ports and can move to a hosted proxy later.
- **tRPC:** strong typing, but it doesn't map cleanly onto Claude tools or Telegram commands.
- **Inferred Hono RPC types:** don't scale to many plugins.
