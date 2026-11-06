# 0028. Voice notes become text

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Records: #212, in the milestone N4, "The door fits a phone". Adds a path that isn't priced by tokens to the AI service of ADR-0008 and ADR-0023.

## Context

Speaking is faster than typing on a phone. Today a voice note gets one line and nothing else:

- **The door.** `#receive()` in `apps/core/src/telegram/service.ts` answers a message with no text and no caption with `unreadLine()` (`telegram/kinds.ts`): "I can't read voice notes yet. Type it out as text and I'll answer that." `TgMessage` (`telegram/client.ts`) reads only whether `voice` is there, and until #211 `TelegramClient` has no way to fetch a file.
- **What Telegram hands over** (the Bot API's `Voice`, read 2026-11-06): `file_id`, `duration` in seconds, and, optionally, `mime_type` and `file_size`. Telegram's apps record OGG with Opus. A bot fetches a file of up to 20 MB with `getFile`; the link holds the bot token.
- **The AI service counts tokens only.** `#call()` in `apps/core/src/ai/service.ts` counts the prompt, reserves the worst case (`Budget.reserve()`), makes the call and records it (`Budget.settle()`) as a row in `ai_usage`. Prices are per million tokens (`ai/pricing.ts`), and the row's four token columns are required. A call that fails is charged only when the answer had begun (`AiResponseError`); otherwise its reservation is freed.
- **Claude can't hear.** The Messages API takes text, images and documents. It has no audio block and no speech-to-text endpoint (`platform.claude.com/docs/en/api/messages`, read 2026-11-06). So a provider means a second company and a second key.
- **The bundle is plain.** `scripts/bundle-core.ts` builds core into single ESM files with one native module beside them, the keyring. Core ships no WebAssembly file and downloads no model, and the data home has no folder for one (`apps/core/src/paths.ts`). No dependency may run an install script, and a version must be three days old (`allowBuilds` and `minimumReleaseAge` in `pnpm-workspace.yaml`).
- **The class.** A recording is `media`: "photos, clips and audio of people or the home" (ADR-0020, rule 8). Telegram may carry `media` (ADR-0022).
- **Setup states are for portals.** `needs-setup` (#206, `packages/sdk/src/status.ts`) is a portal's state. Core's own features have none: without a Claude key the owner gets "No Claude API key is set up yet." (`ai_not_configured` in `ai/client.ts`), behind the door's ⚠️.
- **A plain message that starts with `/` is a command.** `#command()` in `telegram/dispatch.ts` sends any other text to the plugins' claims and then to Silas. A claim matches a whole message exactly (ADR-0014).
- **A cut-off update with no words runs again.** `#recover()` in `telegram/service.ts` takes in again every cut-off update for which `rerunOf()` finds neither words nor a press, because until now such an update only ever got a line of core's (#202). One with words is reported by `cutOff()` with a Run again button, and a voice note with a caption counts as its caption.

**What each way costs,** as list prices for recorded audio, read on 2026-11-06:

| Transcriber                       | A minute | Takes Telegram's OGG | What it says about the audio                                         |
| --------------------------------- | -------- | -------------------- | -------------------------------------------------------------------- |
| Groq, `whisper-large-v3-turbo`    | $0.00067 | Yes                  | Not kept by default; logs for up to 30 days; a zero-retention switch |
| AssemblyAI, Universal-2           | $0.0025  | Yes                  | Some files train its models unless switched off; two calls           |
| OpenAI, `gpt-4o-mini-transcribe`  | $0.003   | Not listed           | Not kept, not used for training                                      |
| Mistral, Voxtral Mini Transcribe  | $0.0035  | Not confirmed        | Not used for training on a paid plan, by choice                      |
| ElevenLabs, Scribe v2             | $0.0037  | Yes                  | Kept by default                                                      |
| Deepgram, Nova-3                  | $0.0043  | Yes                  | Trains its models unless each request opts out                       |
| Google Cloud Speech-to-Text, V2   | $0.016   | Not confirmed        | Needs cloud credentials, not one key                                 |
| On the hub (WebAssembly, a model) | $0       | After decoding       | Nothing leaves the hub                                               |

- Groq bills $0.04 an hour with a 10-second minimum for each request, takes `ogg` up to 25 MB in one multipart POST, and its data page doesn't say whether audio trains models (`console.groq.com/docs/speech-to-text` and `/docs/your-data`). The other prices are from each provider's pricing page.
- Ten minutes of notes a day is about $0.20 a month at Groq's price, and $0.90 at $0.003 a minute.
- **On the hub**, the one path found with no native module is `sherpa-onnx` 2.0.1 (WebAssembly, one thread, 15 MB) with `ogg-opus-decoder` 1.7.5 (WebAssembly, 10 MB) and a model: 43 MB for the smallest, which is English only, and over 100 MB for a small Whisper. Neither package has an install script (npm registry). `@huggingface/transformers` pulls in a native module with an install script. None of this was run: this decision was made without downloading a package or a model.

## Decision

**Speech becomes text in core's AI service, behind one `Transcriber` interface that a setting picks. It is off until the owner sets it up. The first transcriber is a provider, Groq. One that runs on the hub is #258.**

**Why not on the hub first.** The packages pass the dependency rules on paper. But the path needs two WebAssembly files that the bundle script would have to copy beside the bundle, core's first download of a model, and a small model whose speed and mistakes on the hub nobody has measured. A builder couldn't prove it today. The interface keeps the door open: #258 is a spike, then a second transcriber.

**The interface** lives in `apps/core/src/ai/transcribe.ts`:

```ts
export interface VoiceAudio {
  data: Uint8Array
  mediaType: 'audio/ogg'
  /** Its length, as the door states it. */
  seconds: number
  /** ISO 639-1, or absent to let the transcriber detect it. */
  language?: string
}

export interface Transcriber {
  /** The ledger's `model`, such as "groq:whisper-large-v3-turbo". */
  readonly model: string
  /** The list price of `seconds` of audio, in US dollars. 0 for one that runs on the hub. */
  priceUsd(seconds: number): number
  /** Rejects with a TranscribeSentError when the audio may have reached the provider. */
  transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<{ text: string }>
}
```

Doors call `AiService.transcribe(caller, audio, signal)`, which answers `{ text, usd, model }`. It is core's own, like `converse()`: plugins don't get it.

**The setting** is one `settings` row, owner `ai`, key `voice`, beside the caps. It is read for every note, so a change needs no restart, and read field by field: a value that doesn't fit is its default.

| Field         | Default | Values                       |
| ------------- | ------- | ---------------------------- |
| `transcriber` | `off`   | `off`, `groq`                |
| `language`    | `auto`  | `auto`, or an ISO 639-1 code |
| `maxSeconds`  | 120     | 5 to 300                     |

- **The size cap** is a constant, `MAX_VOICE_BYTES`, 5 MB.
- **`language`** is checked by shape only: two lower-case letters. A code the provider refuses fails the note like any provider error.
- **The key** is the secret `groq.api-key`, or `groq.dev-api-key` when `SILAS_AI_KEY=dev`, as `AI_KEY_SECRETS` does for Claude. It is read on each call.
- **Only the owner changes the setting,** with the `cli` now and in the hub later (#259). No assistant tool, plugin, automation or proposal can: it decides whether audio leaves the hub.

**The Groq transcriber** (`apps/core/src/ai/transcribe-groq.ts`) is one `fetch` and no new dependency: a multipart POST to `https://api.groq.com/openai/v1/audio/transcriptions` with the key as a bearer token and the fields `file` (named `voice.ogg`), `model=whisper-large-v3-turbo`, `response_format=json`, `temperature=0` and, when set, `language`. Its price is a constant in `ai/pricing.ts` with the date it was read: $0.04 an hour, at least 10 seconds a request.

**Caps and the ledger** (hard rule 3). `AiService.transcribe()`:

1. refuses with `voice_not_set_up` when the setting is `off`, and with `voice_too_long` when the audio is over `maxSeconds` or `MAX_VOICE_BYTES`, whatever the door checked;
2. reserves `priceUsd(seconds)` for the caller `core:voice` with `Budget.reserve()`. The price by length is known before the call, so it is both the worst case and the charge. A cap that refuses answers `ai_cap_reached`, as for any call;
3. makes the call in one of the service's two slots, with a 60-second limit and no retry;
4. settles with a row in `ai_usage`: `source` `core:voice`, `model` the transcriber's, the four token columns 0, `usd` the price, `stop` `transcribed`, `feature` `transcribe`. No new column.

- **A call that fails** frees its reservation when the provider refused it or was never reached. When the audio may have arrived (a time limit, an abort, a connection lost after sending, an answer that can't be read), the row is written with `estimated` set and `stop` `failed` or `aborted`.
- **Errors are `ActionError`s:** `voice_key_invalid` for a 401 or 403, `voice_rate_limited` for a 429, and `voice_unavailable` for any other status, no connection, or the 60-second limit. When the caller's own signal ended the call, its reason is passed on, as `toActionError()` does for Claude.
- **A price of 0** reserves and records nothing.
- **Logs** carry the model, seconds, bytes, dollars and milliseconds, never the text.

**In the Telegram door.** `TgMessage.voice` is read as `file_id`, `duration`, `mime_type` and `file_size`. A voice note from the owner's chat waits its turn in the turn lane, under the turn's deadline (`limits.turnSeconds`), which covers the download, the transcription and the answer. Core shows "typing…" from the start. Then, in order:

1. **Not set up:** one line, and nothing is downloaded: "Voice notes aren't set up yet. On the hub, `cli ai voice` shows the two steps. Until then, type it out." This is #206's idea for a feature of core's: say the step, don't fail.
2. **Not OGG** (a `mime_type` other than `audio/ogg`; a note without one counts as OGG): "I can't read that kind of voice note. Type it out as text and I'll answer that."
3. **Too long or too large** (`duration` over `maxSeconds`, or `file_size` over the size cap): "That voice note is too long: I take up to 2 min. Send a shorter one, or type it out." The cap is the home's own, written as "45 s", "2 min" or "1 min 30 s".
4. **Download** with `getFile`, as #211 adds it, stopping at the size cap. The audio stays in memory. The link holds the bot token and is never logged.
5. **Transcribe** with `AiService.transcribe('voice', …)`.
6. **No words** (the text is empty once trimmed): "I couldn't make out any words in that voice note." Its cost is recorded, and no turn runs.
7. **Show the text back,** before anything else, in a message of its own: `🎤` and the text, plain and escaped, sent without a sound with `deliver()`, which splits a long one. It is the transcriber's text, never a rewrite. It is not a #208 note: the text enters chat memory as the turn's question.
8. **Handle it as a typed message,** through a new `TelegramDispatch.spoken()`: a portal's claim first (ADR-0014), then Silas. It never reaches `#command()`'s slash branch, so spoken text is never a command, whatever its first character. The quote of a reply travels with it.

- **A caption** on a voice note goes first, then the text on a new line, both as plain words: a command in a caption doesn't run. While voice notes are off, the caption alone runs, as today, with no setup line.
- **Claims see the text without its last full stop, question mark or exclamation mark,** because a claim matches exactly and a transcriber punctuates. Silas gets the text as it was shown. A claim still decides for itself about capitals.
- **Silas is told it was spoken.** `Assistant.ask()` gains `spoken`, and `userTurn()` adds one line beside the time, outside the cached system prompt: "[Spoken: a voice note turned into text. Names and numbers may be misheard.]"
- **Changes run as for typed text.** Silas's tool calls follow the portal master's `may` (ADR-0025), and a portal's claim runs as it does for typed words. The owner has seen the text first.
- **The daily question limit** (`limits.asksPerDay`) is not checked first. A portal may still claim the note for free, so it is transcribed and shown, and Silas then answers with its limit line.
- **A late note** (#86), sent over 5 minutes before core gets to it, is transcribed, since that changes nothing and is capped. Then it is handled as a late typed message is: a claim is asked about first, and Silas's changes are held.
- **A cut-off note** (#202) is never transcribed or run again by itself. `rerunOf()` answers a new shape for any update with `voice`, with or without a caption, and `cutOff()` says "a voice note" and ends with "Send it again to run it.", the branch it already has for no button. There is no Run again, because core keeps neither the audio nor the text. A note that hadn't begun is taken in again, like any update.
- **A failure** gets one line, and the conversation records nothing: the cap's own message for `ai_cap_reached`; for the three `voice_` errors and a failed download, "⚠️ I couldn't turn that voice note into text. Send it again, or type it out.", with the code in core's log. When the turn's deadline or a stop ends it, the owner gets today's line from `cancelText()`.
- **Audio files and video notes** stay declined with today's lines (#260).

**What is kept, and what leaves the hub**

- **The audio is never kept:** not on disk, not in blobs, backups or logs. It is in memory until the call returns.
- **The text is kept only where a typed message would be:** in chat memory (`assistant_messages`, as the owner's words, with no new column), and in whatever a portal's claim or Silas's tools store. The line that shows it back rests in the Telegram chat like any message.
- **With `off`,** nothing new leaves the hub and no file is fetched.
- **With `groq`,** the recording, the model's name and the language hint go to Groq over HTTPS. The owner's name, the chat, the profile, the prompt and earlier messages never do. Groq says it keeps no customer data for these requests by default, may log them for up to 30 days against abuse, and lets every customer switch on zero retention. The setup doc tells the owner to switch it on.
- **The text then goes where typed text goes:** to Claude with the turn, unless a portal claims it.
- **Until #112 builds the class grid,** the `transcriber` setting is the owner's switch for `media` going to a transcription provider. #112 then lists that provider as one more place a class may go.

**Other doors.** A door hands over a recording and gets text back, so nothing above a door learns about audio. The web chat (#101) decides how it records.

**Setup** is two commands and a short doc, `docs/voice-notes.md` (what leaves the hub, the price, the steps, how to turn it off):

- `cli secrets set groq.api-key`
- `cli ai voice set transcriber=groq`, which says who gets the audio and the price per minute, and refuses while the key isn't stored (unless `SILAS_AI_CLIENT=fake`). Also `language=<code>|auto` and `max-seconds=<n>`. `transcriber=off` turns it off.
- `cli ai voice` shows the setting, whether the key is stored, and the steps.
- `cli doctor` gains a "Voice notes" line: off; on with its key stored; a warning when it is on with no key; or that the fake answers.

**Tests and dev.** `FakeTranscriber` (`apps/core/src/ai/fake-transcribe.ts`) stands in whenever `SILAS_AI_CLIENT=fake` and the setting isn't `off`. There is no new environment variable.

- It reads the audio's bytes as UTF-8 and answers them as the text, so a test says what a note "says". It uses Groq's price, so the reservation and the ledger row are tested, and a test can make its next call fail or wait.
- `FakeTelegramClient` serves a file's bytes by `file_id`. The terminal chat (`pnpm dev:chat`) gains `:voice <seconds> <text>`.
- An empty home answers a voice note with the setup line. Rule 5 of "Built for one, ready for two" is about portals; this keeps its spirit for a feature of core's.
- A dev run with the real AI client reaches the real transcriber only when that dev home's setting is on and `groq.dev-api-key` is stored. No session does that. The owner checks the real path with one note after installing.

## Consequences

- **Easier:**
  - A thought said into the phone reaches Silas, and the owner sees what was heard before anything acts on it.
  - A second transcriber is one file and one value of the setting. Its price lives beside Claude's.
  - Voice shows in the spend as its own caller and feature.
- **Harder:**
  - A second company, key and price table. The owner's voice leaves the hub once they turn it on.
  - `ai_usage` now holds rows with no tokens. Anything that sums tokens must expect zeros.
  - A misheard word can run a portal's claim or a tool. The text shown back is the owner's check.
- **Watch:**
  - **The reservation trusts Telegram's `duration`.** Only the owner's chat is answered and the size cap bounds a file, but the ledger counts the stated seconds, and Groq bills what it hears.
  - **The ledger counts list price,** also when the owner's plan at the provider is free.
  - **The price is a copy** of the provider's, like Claude's in `pricing.ts`.
  - **A forwarded voice note** is transcribed like the owner's own, as a forwarded text is read today.
- **Revisit if:**
  - #258's spike shows a model on the hub is fast and right enough: `local` then becomes the default the setup doc recommends;
  - Claude's API starts taking audio, which would end the second key;
  - the provider changes its price, its formats or what it keeps.

## Alternatives considered

- **A model on the hub first:** the most private and free per note. It lost only on proof: core's first WebAssembly files and model download, with speed and accuracy unmeasured, in a run that may not download them. It is #258, behind the same interface.
- **OpenAI:** it says the most about not keeping audio, but it costs four to nine times as much, and its guide doesn't list OGG. It fits the interface if the owner prefers it.
- **Deepgram, AssemblyAI, ElevenLabs:** dearer, and each keeps or trains on audio unless told otherwise.
- **Sending the audio to Claude:** the API takes no audio.
- **On by default, or an environment variable:** audio would leave the hub before the owner chose it. Rule 2 keeps environment variables for how core runs.
- **`AiService.ask()` with an audio block:** it would put a price by length into a path that counts tokens, and offer audio to every plugin.
- **A new column for seconds in `ai_usage`:** the seconds follow from the dollars and the price, and a migration isn't worth it for that.
- **Reserving by file size instead of stated length:** Opus can go nearly silent, so bytes don't bound seconds. The reservation would be many times the charge and still no true worst case.
- **Keeping the audio in blobs:** nothing reads it again, and it would add `media` to the data home and its backups for no use.
- **Holding every change from a spoken message for an OK:** "lights off" by voice would take two steps. Showing the text first is the check.
- **A Run again button for a cut-off note:** it needs the audio or the text kept, or a second download and a second charge.
