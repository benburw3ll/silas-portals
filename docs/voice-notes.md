# Voice notes

A voice note sent to Silas on Telegram becomes text. Silas shows the text back in one line, then answers it as if it had been typed (ADR-0028, #212). Voice notes are **off** until the owner sets them up. While they are off, a voice note gets one line that points here, and nothing is downloaded.

## What leaves the hub

- **While off:** nothing. No file is fetched from Telegram.
- **While on with Groq:** the recording, the model's name (`whisper-large-v3-turbo`) and the language hint go to Groq over HTTPS. Your name, the chat, your profile, Silas's prompt and earlier messages never do.
  - Groq says it keeps no customer data for these requests by default, and may log them for up to 30 days against abuse.
  - **Switch on zero data retention** in your Groq account's data controls, so even that log is skipped.
- **The audio is never kept** by core: not on disk, in backups or in logs. It stays in memory until Groq answers.
- **The text** is kept only where a typed message would be: in Silas's conversation memory, and in whatever a portal or Silas's tools store from it.

## What it costs

Groq charges $0.04 an hour of audio, at least 10 seconds a note: about $0.0007 a minute. Ten minutes of notes a day comes to about $0.20 a month.

Each note is reserved against the AI caps before it is sent, and recorded in the ledger as `core:voice` with the feature `transcribe`. The caps are the same ones Claude's calls count against (`cli ai caps`). A note the caps refuse is never sent.

## Turn it on

Run these on the hub with the installed app's command line:

1. `cli secrets set groq.api-key`: paste the key from your Groq account, then press Enter, Ctrl+Z and Enter.
2. `cli ai voice set transcriber=groq`: this prints who gets the audio and the price. It refuses while the key isn't stored.

A running core picks the change up with the next note. No restart is needed.

## Change or turn it off

- `cli ai voice` shows the setting, whether the key is stored, and these steps.
- `cli ai voice set language=en` makes Groq hear one language. `language=auto` lets it detect the language (the default).
- `cli ai voice set max-seconds=60` sets the longest note it takes, from 5 to 300 seconds (120 by default). A longer note gets one line and isn't downloaded.
- `cli ai voice set transcriber=off` turns voice notes off.
- `cli doctor` shows a "Voice notes" line: off, on with its key, or a warning when it is on but no key is stored.

## How a note is handled

1. **Too long, or not the usual format** (OGG): one line, and nothing is fetched.
2. **The text is shown back** quietly: 🎤 and exactly what was heard.
3. **Then it is handled as typed words:**
   - A portal's keyword claims it first, at no AI cost. The claim sees the text without its last full stop.
   - Otherwise Silas answers, told the words were spoken, so names and numbers may be misheard.
   - Spoken words never run a command, even ones that start with `/`.
4. **A caption on the note** goes first, as plain words.
5. **A note sent while the hub was away** is turned into text when core gets to it. A portal's claim asks first, and Silas's changes wait for your OK, as with a late typed message.
6. **A note cut off by a restart** is never run again by itself. Silas says so; send it again.

Audio files and video notes are still declined with one line (#260). A transcriber that runs on the hub itself is #258.
