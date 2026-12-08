# @silas/sdk

Everything a plugin needs, on both sides of core's API.

| Import                  | For                 | What                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@silas/sdk`            | contracts, server   | `defineManifest`, `defineAction`, `defineEvent` (with `EventId` and `checkPayload`, ADR-0026), `defineJob`, `defineCommand` (Telegram, ADR-0014), `definePlugin`, `ActionError`, `PluginContext` (`ctx.ai`, `ctx.db` with `ctx.db.batch`, `ctx.exports`, `ctx.secrets`, `ctx.blobs`, `ctx.loopback`, `ctx.owner()`, `ctx.dayOf()`, `ctx.wants()`), the owner profile schemas |
| `@silas/sdk/client`     | UIs, without React  | `CoreClient`: typed action calls and events over one shared, reconnecting socket; `CoreError`                                                                                                                                                                                                                                                                                |
| `@silas/sdk/react`      | UIs                 | `CoreProvider` and the hooks below                                                                                                                                                                                                                                                                                                                                           |
| `@silas/sdk/testing`    | tests               | `MockCore` for UI tests: answers actions from handlers and plays the event protocol in memory. `fakeContext()` for server tests, which checks each emit as core does                                                                                                                                                                                                         |
| `@silas/sdk/testing/db` | server tests (Node) | `testDb(migrations)`: an in-memory database with a plugin's migrations applied, for `fakeContext({ db })`                                                                                                                                                                                                                                                                    |

Contracts have no Node or server code in them, so a widget imports the very contract its plugin's server implements.

`@silas/sdk` also has the small text and number helpers every portal needs, for a server and a widget alike: `squash(text)` (whitespace to one space, trimmed), `oneLine(text, max)` (squashed, and cut with "…" without splitting an emoji) and `clamp(n, lo, hi)`. Import them instead of writing your own: `pnpm check` refuses a plugin file that defines one of those three names. A helper that works differently takes a name that says how.

## On the server

Details are in `apps/core/README.md` ("Plugins", "The assistant", "Telegram").

- **Chat photos:** give an action's output a top-level `chatPhoto: ChatPhoto` (`{ type: 'image/jpeg' | 'image/png', data: base64, caption? }`, field name `CHAT_PHOTO_FIELD`); the assistant sends it to the chat and Claude sees one of `CHAT_PHOTO_NOTES` instead. For several, such as products to choose from, give it `chatPhotos: ChatPhotos` instead (one to five, `CHAT_PHOTOS_FIELD`, `MAX_CHAT_PHOTOS`): they go as one album in order, and Claude sees a note per photo. Both fields at once, or more than five, send nothing and say so (`pickChatPhotos` reads an output as core does).
- **Photos in command replies:** `CommandReply.photo` (`CommandPhoto`: `{ mediaType, data: Uint8Array }`) is sent with the reply's text as its caption and the buttons under it.
- **Blobs:** `ctx.blobs.put(bytes, { types? })` keeps JPEG, PNG, GIF and WebP images and MP4 videos (`sniffBlobType`); pass `{ types: IMAGE_BLOB_TYPES }` to take images only, and narrow a `get` with `isImageBlobType`.
- **Signed-in pages** (ADR-0051): list the exact https hosts in the manifest's `browserHosts`, then `await ctx.browser.get(url)` answers `{ status, url, html }` from the owner's linked browser at a person's pace; parse the HTML and drop it, never store or log it. `ctx.browser.state()` says whether a browser is linked, away, and which hosts the owner allowed. A refusal is a `BrowserError` with a `code` (`BROWSER_ERROR_CODES`). A site whose pages fill in after loading (ADR-0052): list it in `browserDrawnHosts` too (it must be in `browserHosts`) and call `ctx.browser.getDrawn(url, { ready, gone })`, which the extension reads in a background tab of its own once the browser drew it, only after the owner turned drawn reading on for the site; `ready` and `gone` are CSS selectors (data, at most `MAX_DRAWN_SELECTOR_CHARS`), and `state()` adds `drawn` and `extensionOld`. `state().paused` says the owner paused the extension (every ask answers `paused` until they press Resume reading on its page). Its own refusals are `drawn-not-declared`, `drawn-not-granted`, `extension-too-old` and `bad-selector`. Tests: `fakeContext({ browser: { state, page: (url, how) => ... } })`, where `how.drawn` tells a drawn read from a fetch, with `fake.fetched` and `fake.drawnReads` the URLs asked for.
- **State** (#206): `definePlugin({ status })` answers `READY`, `needsSetup(step)` or `failing(cause)` (`PortalStatus`), from what the portal stored, within `STATUS_TIMEOUT_MS`. An action that can't run until the owner sets the portal up throws `NotSetUpError(step)` (code `not_set_up`); a status hook may throw it too. `cleanStatus()` is what core makes of an answer: one line each, at most `MAX_STATUS_TEXT_CHARS`.
- **Portal master** (ADR-0025): `defineMaster()` builds the manifest's `master` (knows, wants, watches, nudges, may, learns; data only, so widgets read it too), and `definePlugin({ knows: { dailyLine, met, active, nudgeText } })` adds its hooks: `nudgeText(run, ctx)` (#780) is one of its nudges' message at send time, a string to send (cut at a line end to `MAX_NUDGE_TEXT_CHARS`), `''` for nothing to say now (the step is skipped) or null for the declared `text`. `masterProblems()` is the check core and `pnpm check` run; `MAX_DAILY_LINE_CHARS` and `MASTER_HOOK_TIMEOUT_MS` are its limits. `plugins/example` shows every part.
- **Nudges** (ADR-0033): a master's `nudges` (`MasterNudge`: a ladder of `message`, `cue` and `lock` steps and a window: minutes, or `untilDayEnd`, the default for a lock ladder, so a lock nudge ends with its event, Not today, a switch or its owner day; nudges go at any hour, ADR-0066) start at a time-of-day want (`startAt`), or from the portal's own code when something happens (#525): `await ctx.nudges.start('<id>.<name>', key)` with a key of 1 to `MAX_NUDGE_KEY_CHARS` characters that tells runs apart (one per nudge, key and owner day; never a bare day, `YYYY-MM-DD`, which is a timed run's key). It answers `NudgeStartAnswer`: `{ started: true, held? }` (the budget holds its first step), or `{ started: false, reason }` (`off`, `running`, `ended`, `dodged`, `unknown`). Every nudge ships off: a start does nothing until the owner switches it on. Another portal's nudge throws. Log the key's length, never the key. `await ctx.nudges.end('<id>.<name>', key)` ends one of its own open runs with that key (a timed run's key is its owner day) as `dismissed`, when the owner closed what it was about another way, such as ending the day (#1216); it answers whether a run ended. `fakeContext({ nudges })` sets the answer, `{ started: true }` by default, and `nudgesStarted` records the starts, `nudgesEnded` the ends. An owner's automation starts any portal's nudge with the action `{ nudge: { name, key? } }`, only one the owner switched on (one that is off fails the run); its key is the automation's id and the day unless the spec gives one.
- **Experimental:** a manifest's `experimental` is one sentence on why the plugin can break without notice (an unofficial API); it's shown wherever plugins are listed.
- **Sizes on the desktop** (ADR-0069): a manifest's `sizes` (`PortalSizes`) is `{ compact: { width }, wide: { width, height }, tile }`, in logical pixels. `compact.width` is the least width the body lays out at with nothing cut off or scrolling sideways, in the console's pane and kept open: `SIZES_COMPACT`, 280 to the pane's 656. `wide` is the pane it asks for while the console is grown: `SIZES_WIDE`, 656 to 1600 wide and 632 to 1000 tall; a body with one layout asks for the pane's width and only more height. The shell gives the whole grid columns that hold it, inside the screen. `tile` is its glance tile's width in grid columns, 1 or 2. `defineManifest()` refuses values out of bounds (`sizesProblems()`), `pnpm check` refuses a portal with a body (`ui/index.tsx`) and no `sizes`, and core answers them to the shell in `GET /v1/layout`'s `portalSizes`. `kept` (ADR-0046) stays a field of its own: a cap on one kept body, not a layout.
- **Listening to other portals** (ADR-0026, #156): list the exact topics in the manifest's `listens` (`['ring.ding']`: another plugin's, no wildcards), then `definePlugin({ listeners: [defineListener({ topic, description, timeoutMs?, run(event, ctx) })] })`. A listener may name only its own events or its `listens`. The event is a `ListenerEvent` (`{ topic, payload: unknown, at, seq }`): parse `payload` with your own zod schema, never by importing the other plugin's contract. Core runs it after `emit` returns, one event at a time in publish order, within `timeoutMs` (`DEFAULT_LISTENER_TIMEOUT_MS`, 30 s), at most once: tolerate a lost or repeated event. Its `ctx.ai` refuses with `ActionError('no_ai')`. A widget's token may subscribe to its portal's `listens` too.
- **Renamed events:** `defineEvent({ aliases: ['<id>.oldName'] })` keeps the old topic working for `listens`, listeners and widget subscriptions.
- **An event's words** (#1351): `defineEvent({ label: "a room's lights go on or off" })` is what happened, as a clause that reads after "When": an automation waiting for Save names its trigger by it. At most `EVENT_LABEL_CHARS` (80) characters, with no full stop at its end (`pnpm check`); without one, the description's first clause is read. The catalog carries it.
- **Calling other portals** (ADR-0026, #157): list the exact action names in the manifest's `uses` (`['hue.lightFor']`: another plugin's, never `assistant.*` or `core.*`), then `await ctx.call('hue.lightFor', input, { output: MySchema })`. Core checks the input and output against the target's contract; `output`, your own zod schema, parses and types the result (never import the other plugin's contract). A name not in `uses` throws; a refusal throws `ActionError` with the target's code and status (`portal_off`, `loop` past depth 5, `needs_ok` for a write the owner didn't start, `not_allowed`, `timeout`, …). The call ends with your `ctx.signal`. Writes are audited. Your widget's token may call your `uses` over `/v1/actions` too, and an action the owner set to Never answers it `not_allowed` (409), as it answers `ctx.call` (#565). Tests: `fakeContext({ calls: { 'hue.lightFor': (input) => output } })` and `fake.called`.
- **Renamed actions:** `defineAction({ aliases: ['<id>.oldName'] })` keeps the old name working for calls and `uses`.

In a listener's test, `fakeEvent(topic, payload)` from `@silas/sdk/testing` builds the event: `await listener.run(fakeEvent('ring.ding', { id: 'cam1' }), fake.ctx)`.

## In a widget

```tsx
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, useAction, useConnection, useQuery } from '@silas/sdk/react'
import { history, log, updated } from '../contract.ts'

const client = new CoreClient({ baseUrl, token, plugin: 'weight' }) // from the shell
root.render(
  <CoreProvider client={client}>
    <Weight />
  </CoreProvider>,
)

function Weight() {
  const recent = useQuery(history, {}, { refreshOn: [updated] })
  const save = useAction(log, { invalidates: [history] })
  const offline = useConnection() === 'offline'
  // recent.data, recent.dataUpdatedAt (for a StaleBadge), save.mutate({ weight: 80.4 })
}
```

- **`useQuery(action, input, { refreshOn, enabled, refetchIntervalMs })`**: TanStack Query underneath. `refreshOn` events refetch every query of that action; the replay of a retained event on subscribe doesn't count.
- **`useAction(action, { invalidates })`**: runs an action; on success, refetches the queries of the actions in `invalidates`.
- **`useEvent(event, listener)`** and **`useLatest(event)`**: an event's payloads, retained value first.
- **`useConnection()`** is `idle`, `connecting`, `open` or `offline`. `useHost()` adds the window's plugin and core's URL.
- **Errors** are `CoreError`s with core's `status`, `code` and `message`, plus `issues` for bad input. The client checks input before sending (`invalid_input`) and output after receiving (`invalid_output`). It reports `offline` (status 0) when core can't be reached.
- **The socket** connects on the first subscription, re-subscribes after every reconnect, and backs off from 0.5 s to 30 s with jitter while core is down.

## In a test

```tsx
const mock = new MockCore().handle(history, () => ({ unit: 'kg', count: 0 }))
mock.emit(updated, { at: '2026-01-02T08:00:00.000Z', count: 1 }) // retained, so a late subscriber gets it
render(
  <CoreProvider client={mock.client()}>
    <Weight />
  </CoreProvider>,
)
mock.disconnect({ stayDown: true }) // core goes away; mock.up() brings it back
```
