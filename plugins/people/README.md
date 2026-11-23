# People

The people the owner knows: the circle each is in, how the owner knows them, their birthday (a month and a day, the year only when known) and dated notes, so a name or a detail comes back months later. A person is found by any word the owner remembers, not only by name. Nothing to connect: the portal is `ready` on an empty home. There is no AI anywhere in it; Silas's own turn is the only AI, under the caps.

## Data

Every table follows ADR-0020: UUIDv7 text ids, UTC ISO times, `created_at` and `updated_at` on each.

| Table            | Sensitivity | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `people_people`  | `general`   | One row per person: `name` (not unique: two people may share one), `nickname`, `circle_id` (null for no circle), `how_met` (where and how the owner knows them), `met_on` (a day), `birthday_month` and `birthday_day` (both set or both null, the day checked against the month, 29 February allowed), `birth_year` (only with a birthday), `remind` (default on: whether the birthday is in the texts), `source` (`widget`, `silas`, `telegram`, `import`), `archived_at` (kept, hidden, never in a text). |
| `people_circles` | `general`   | How the owner groups people (Family, Friends, Work): `name`, `name_key` (the name's words in lower case, unique, so "Family" and "family" are one circle) and `sort`. A person is in one circle or none.                                                                                                                                                                                                                                                                                                     |
| `people_notes`   | `general`   | Dated notes about one person: `person_id`, `text`, `kind` (`note`, or `gift` for a gift idea) and `day` (the owner's day it was written). Deleted with the person.                                                                                                                                                                                                                                                                                                                                           |

A birthday in the contract is `{ month, day, year }` with `year` null when it isn't known, or null: never a date with an invented year.

## Actions

Reads (`may: auto`):

- `people.find` `{ query, archived }`: up to 10 people whose name, nickname, circle, how the owner knows them or a note has the query's words (each word the start of a word, in any order, case and accents ignored), name and nickname hits first; each hit says where it matched, with the matching note as a snippet. For "what was the name of…" questions.
- `people.get` `{ id }`: one person with their notes, newest first (at most 50), and how many notes they have.
- `people.list` `{ circle, archived }`: everyone by name without their notes, or only one circle's people; archived people only when asked. Answers the owner's day too.
- `people.upcoming` `{ days }`: the birthdays in the next `days` (30 unless asked), today first, with the age turned only when the year is known; a 29 February birthday falls on 28 February in a year without one. Archived people are left out. Also `texts` `{ at, daysAhead }`: when the birthday texts go out, from the wants (null when not set).
- `people.circles`: the circles in the owner's order with how many people each holds, and how many are in no circle.

Writes (`may: ask`, the default, so Silas shows what it will save and waits for the owner's OK):

- `people.add` `{ name, nickname, circle, howMet, metOn, birthday, note }`: adds a person; only the name is needed. A circle name that is no circle yet makes it. Answers the person.
- `people.update` `{ id, name, nickname, circle, howMet, metOn, birthday, remind, archived }`: changes what it names; null clears a field. Answers the person.
- `people.note` `{ personId, text, gift }`: saves a dated note, or a gift idea.
- `people.removeNote` `{ noteId }`: deletes one note.
- `people.remove` `{ id }`: deletes the person and every note about them; answers how many notes went.
- `people.setCircle` `{ id, name }`: makes a circle, or renames one; a name another circle has is refused.
- `people.removeCircle` `{ id }`: deletes a circle; its people stay, in no circle.
- `people.import` `{ people }` (1 to 2,000 of `{ name, nickname, birthday }`; not a tool, not for automations): adds the people the owner ticked from a contacts file read in the body, and answers `{ added, filled, skipped }`. A name that is exactly one person's (case, spacing and accents aside, archived people included) only fills the birthday or nickname that person lacks, never overwriting one. A name that is nobody's is added with `source` `import`; so is a name several people share, unless one of them has everything the row brings already. Rows of one import with the same name are one person: the first speaks for it, the later ones only fill what it lacks and count as skipped. So importing the same file twice adds no one the second time. One batch, then `people.updated` once and `people.added` for each new person.

## Contacts import

The body reads a contacts file (vCard, `.vcf`, as iCloud, Google Contacts and Android export it) with `vcard.ts`, on the PC: it unfolds lines, decodes `QUOTED-PRINTABLE` names, and reads each card's `FN` (else a name built from `N`), first `NICKNAME` and `BDAY` (`19900415`, `1990-04-15`, `--0415`, `--04-15`; Apple's 1604 placeholder, with or without `X-APPLE-OMIT-YEAR`, is no year). A birthday that is an impossible day or a year still to come comes in without one, and is counted. Every other property of a card (phone numbers, emails, addresses, notes, photos) is skipped as it is read. The file never reaches core: only the names, nicknames and birthdays of the people the owner ticks are sent, through `people.import`. The preview's labels ("new", "fills a birthday", "already here") come from the same plan the server runs (`planImport`).

The deletes (`people.remove`, `people.removeNote`, `people.removeCircle`) are listed in the portal master's `may` as `ask`. When one waits for the owner's OK, it shows the person's name, the note or the circle it names.

## Events

- `people.updated` (retained): `{ at }`, when a person, a note or a circle changes, for the widget; core asks for the terms again on it.
- Named events (ADR-0026), ids, switches, enums and times only, never a name or a note:
  - `people.added` (not retained): `{ personId, hasBirthday, source, at }`, when a person is added.
  - `people.noted` (not retained): `{ personId, noteId, kind, at }`, when a note is saved (`kind` is `note` or `gift`).

## Widget

The body (`ui/index.tsx`; its rules are in `docs/design/people.md`) reads `people.list` (everyone, the archived too), `people.upcoming` and `people.circles`, again on every `people.updated`. Every day it shows comes from the server's `today`, never the window's clock.

- **Header:** "People", with "Birthday today: Person A" or "Next: Person B in 6 days" under it.
- **Search** at the top: as the owner types, `match.ts` filters the loaded list (names, nicknames, circles, how the owner knows them); from two letters `people.find` is asked too, after a short pause, and the people only a note found are added under the rest with the note's words. Enter opens the first hit, Escape clears it; no hit says "No one matches" and offers to add the words as a person. The rest of the list makes way while searching.
- **Add a person:** one row, the name first; Enter saves with the name alone. "More" opens the card's own form (`ui/fields.tsx`) and a first note.
- **Coming up:** the birthdays in the next 30 days, at most five rows: the day in the number face ("Sun 29 Nov", or "Today"), the name, "turns 40" only with a year, the days to it ("6d"). One muted line under it says when the birthday texts go out, from the `texts` part of `people.upcoming`.
- **Everyone:** Circles (the default; the owner's circles in their order, "No circle" last), A–Z, or Recent (the day they met, else the day they were added, newest first). Each row: the name and nickname, how the owner knows them, the birthday ("15 Apr", never a year). Archived people are in a closed "Archived" fold at the foot.
- **Import contacts** (`ui/contacts.tsx`): a closed fold under Everyone. The owner picks a contacts file (`.vcf`; a short how-to beside the picker says where iCloud, Google Contacts and Android export one), and the body reads it with `file.text()` and `vcard.ts`: the file's text never goes to core. The preview lists the people with a birthday first and ticked, the rest unticked under "No birthday in the file", each saying "new", "fills a birthday", "fills a nickname" or "already here" (`planImport` against everyone loaded; "already here" starts unticked), in a box that scrolls on its own, with one muted line of counts for cards without a name or birthdays it could not read. "Add <n>" sends only the ticked people's name, nickname and birthday to `people.import`, 2,000 a call, and the result line adds the answers up: "Added 34, filled 6 birthdays, skipped 2".
- **A person's card** (`ui/person.tsx`) opens in place of the list, with Back.
- **Empty home:** "No one here yet. Add a person by name (the rest can wait), or bring birthdays in from a contacts file." The last words open Import contacts.
- **The portal's page:** two columns, the list on the left; on the right the open card (the next birthday's person when none is open) and every birthday by month (`ui/year.tsx`).

A circle is a text label, never a colour, and nothing in the body is red or amber.

**Glance views** (`glance.ts`, shared by the server's hook in `server/glance.ts` and the body):

- `line` ("At a glance", in place of the free one): value "Today", "6d" or "--", state "Person B's birthday" or "No birthdays yet", always neutral.
- `next` ("Next birthday", `due`): title "Person B · Sun 29 Nov", state "in 6 days" or "today", and `at` null, since a birthday has no clock time: the strip never counts down to it. None without a birthday.
- `coming` ("Coming up", `card`): the next three birthdays on one tile (`cards.coming`, `ui/tile.tsx`); a press opens the body. The owner picks it for a slot in the hub; it fills none by default.

## Telegram

`/people` (`server/telegram.ts`, no AI):

- `/people`: today's birthdays and the next three within 30 days, one line each ("🎂 Today, Sun 22 Nov: Person A (turns 36)", "Sun 29 Nov, in 7 days: Person B").
- `/people <words>`: up to five people the words find, as `people.find` finds them, each with their nickname, circle, how the owner knows them and the note that matched ("Person A · Climbing · Belays on Tuesdays").
- `/people add <name>, <how you know them>`: adds one as the owner's own press (`source` `telegram`); the part after the first comma is how the owner knows them.

Nothing found says so in one line.

## Portal master

- **Knows:** the people the owner knows (name, nickname, circle and how they know them), birthdays (the month and day, and the year when known), and dated notes about each person, some marked as gift ideas. Its daily line: "Birthday today: <name> (turns <n>)", else "Next birthday: <name> in <n> days" within 30 days, else none.
- **Wants**, both no goal until the owner sets them (the hub's portal page or `cli masters set`): `textAt` ("Send birthday texts at", `HH:MM`) and `daysAhead` ("Also text this many days before a birthday", 1 to 30).
- **Nudges:** `people.birthdays` ("Birthdays"), shipped off. At `textAt`, one message with sound (a window of 720 minutes, so a Snooze can bring it back the same day), its text built at send time (`server/remind.ts`, no AI):
  - "🎂 Today: Person A turns 31 · Person C" (the age only with a year);
  - with `daysAhead` set, a line per person whose next birthday is exactly that many days away: "In 7 days (Sat 29 Nov): Person B, turns 40. Gift ideas: a climbing book · tea", with up to two of their newest gift ideas, each cut to 60 characters;
  - then "/people shows everyone coming up."

  Only people with `remind` on who are not archived are named. A 29 February birthday is texted on 28 February in a year without one, and its early text counts back from that day. `met` says a day with nothing to say is met, so no run sends an empty message; a person archived since then leaves the message skipped. No light, automation, named event or job.

- **May:** reads are `auto`, writes `ask`; nothing ships `auto`.
- **Learns:** no outcome counts: most days have nothing to say, which is no dodge worth learning from. No automations: nothing else in the portal talks first.

## Being found

A message reaches People's tools through its name, the manifest's `keywords` (`people`, `person`, `birthday`, `birthdays`, `bday`, `friend`, `friends`, `family`, `neighbour`, `neighbor`, `coworker`) and its terms: every name and nickname of the people not archived and every circle's name, read again after `people.updated`, leaving out a one-word one under 3 letters or that is also an everyday word ("Will", "May", "June": such a message goes to core's router instead of People alone), so "when is Person A's birthday" and "who is in the Climbing circle" find it.

Days, ages and the daily line come from `dates.ts`, and every search (`people.find`, `/people <words>`, the body's search box) from `match.ts`, so none of them can drift.

## Boundaries

- No phone numbers, emails, addresses or photos of people. Nothing is synced or sent anywhere.
- Nothing is on by default, and every write ships as `ask`.
- Logs hold ids and counts, never a name, a how-met or a note.
- Tests use invented people only ("Person A", "Café Example").
