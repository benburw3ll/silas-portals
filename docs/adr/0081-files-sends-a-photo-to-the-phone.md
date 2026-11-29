# 0081. Files sends a photo to the phone

- Status: Accepted (2026-11-28, in the pull request that builds it)
- Date: 2026-11-28
- Deciders: the owner (asked for a way to send a photo added on the PC to Telegram, to pick it up on the phone); drafted by Claude (#1342)
- Builds on: [0015](0015-alerts-in-core.md), [0041](0041-photos-keeps-every-door-photo.md), [0077](0077-consent-by-class.md) and [0078](0078-files-keeps-videos-and-files.md). Nothing in them changes.

## Context

Files (the portal with the id `photos`) is how a photo gets from the phone to the PC: sent to the bot, it is in the widget (ADR-0041, ADR-0078). Nothing went the other way. A photo on the PC had no path to the phone, and the widget could not take a photo at all: only the Telegram door reached the portal's `store()`.

The owner already has the chat open on the phone, and Telegram saves a photo there with one tap. So the way to the phone is the chat itself: the widget takes a photo on the PC, and the bot sends it.

## Decision

1. **The widget takes a photo.** `photos.add` keeps a photo the owner chose, pasted or dropped in the widget, exactly as one sent to the bot: one blob, one row, a copy in the portal's folder, the same bytes once. Its row says `source: 'desktop'`. It is not a tool and not automatable: only the widget calls it.
2. **Nothing is kept or sent before a press.** What was chosen, pasted or dropped waits as a preview with three buttons: **Send to Telegram** (keeps it, then sends it), **Just keep it** and **Cancel**. An enlarged photo has **Send to Telegram** too, so anything already kept can go.
3. **The send is the portal's own alert, with the photo.** `photos.send` raises `photos.toPhone` (closed as it goes, no buttons, no cooldown) with the photo and one line. Core sends every message through its own bot (ADR-0015), and an alert already carries a photo, is retried once when the door is down, respects the hourly ceiling and the owner's consent by class (ADR-0077), and has its switch in the alert settings. No new way to the chat is added to the SDK.
4. **Only the owner's press sends.** `photos.send` is not a tool and not automatable, and nothing in the portal raises `photos.toPhone` but that action. It is on from the start because it is the answer to a press, never a cue that starts by itself.
5. **Telegram's limits are met in the widget.** Telegram takes a JPEG or PNG of at most 10 MB whose sides add up to 10,000 px at most and that is at most 20 times longer than wide. A photo outside that (a GIF or WebP, a larger file, a very large picture, a long strip) goes as a JPEG copy the widget makes with a canvas, at most 2,560 px on its long side; the server checks the copy is a JPEG of at most 10 MB. The original stays in Files as it was added.
6. **Photos only.** Core's Telegram client sends photos; it has no call for a document. Videos and files are not sent, and a photo arrives as Telegram shows photos (shrunk), not as the original file.

## Consequences

- The widget says what happened from the alert's status: sent, Telegram not set up, switched off, held by the hourly limit, or not taken.
- With the `media` class kept off Telegram, core sends its neutral line and no photo (ADR-0077); the status still says `sent`. The owner's consent setting wins over the press.
- A photo sent this way is on Telegram's servers, like every photo that came in through the bot.
- Sending the original file, or a video or file, needs a document call in core's Telegram client: its own change, when the owner asks for it.

## Alternatives

- **A `ctx.telegram` for portals.** ADR-0015 already turned it down: every portal would rebuild retries, limits and consent.
- **Sending from the widget through Silas** (a `chatPhoto` in a tool's result). It needs a model turn for a button press, and costs money each time.
- **A shared folder or a web page for the phone.** Both need the phone on the home network or a new door; the chat is already on the phone.
