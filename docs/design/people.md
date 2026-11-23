# The People portal

**Built** (#1007 and #1008, outcome O30 People and birthdays, 2026-11-22): the design rules the body and every later change follow. The names live in `plugins/people/contract.ts`, every day and age in `plugins/people/dates.ts` and the search in `plugins/people/match.ts`. On a name, the contract wins; on a rule, this page does.

## 1. Why

The owner should see at a glance whose birthday is next, and find anyone in a second: by typing a few letters of whatever they remember, or by looking down the circle they belong to. Adding someone right after meeting them takes one line; the rest is filled in later. The card is where a person's notes are read before a birthday, and where gift ideas come from them on a press.

| Need                    | The answer                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| "What was their name?"  | One search over names, nicknames, circles, how you know them and notes.                     |
| Whose birthday is next  | Coming up at the top: the day, the name and the days to it.                                 |
| Adding someone just met | One line, the name alone. Everything else can wait.                                         |
| Before a birthday       | The card: notes newest first, and gift ideas from them when the owner asks.                 |
| Birthdays in the phone  | Import contacts: a `.vcf` file read on the PC; only the ticked names and birthdays come in. |
| Guilt                   | None: nothing is late, red or counted against the owner, and no age is guessed.             |

## 2. Days and ages

- **Today is the owner's day from the server** (`today` in `people.list` and `people.upcoming`), never the screen's clock, so the body counts days the way the server and the birthday texts do.
- **A birthday is a month and a day,** with the year only when the owner knows it. The year is never invented, and never asked for.
- **An age needs a year.** Without one, a birthday says the day and nothing more: no "turns", no age, no guess.
- **29 February** is a real birthday. In a year without one it falls on 28 February.
- **The words** come from `dates.ts`: "15 Apr" for a birthday (never with its year), "Sat 29 Nov" for a coming day, "20 Nov 2026" for a day with its year, "in 6 days" and "today" for the distance.

## 3. The screens

The body sits in the pane (656 by 632, scrolling inside; `desktop-console.md` section 8) in the `console` family, and on the wide page in its own `panel` family (numbers in the fixed-width face there too).

| Part            | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header          | "People", subtitle "Next: Person B in 6 days", or "Birthday today: Person A" ("Person A and Person B", "Person A, Person B and 1 more" when several share the day), or "No birthdays yet".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Search          | At the top, once anyone is here. Filters everything as the owner types, with `match.ts` over the loaded list (names, nicknames, circles, how you know them). Notes aren't in the list, so from two letters `people.find` is asked too, after a short pause, and the people only a note found are added under the rest, the note's words under the name; until it answers, one muted line says "Looking through the notes…". While the owner types, the hits take the place of the add row, Coming up, Everyone and the import (the add row keeps what was typed in it). Enter opens the first hit; Escape clears it. No hit says "No one matches" and offers "Add `<words>` as a person", which adds them, clears the search and opens their card. |
| Add a person    | Under the search. One row, Name first; Enter saves with the name alone. "More" opens the form (section 4) and a "First note", in a box of its own under the row. Once saved, one muted line says "Added Person A." with "Open their card", so a name added alone is a press away from its birthday.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Coming up       | The birthdays in the next 30 days, at most five rows: the day in the number face ("Sat 29 Nov", or "Today"), the name, "turns 40" only with a year, and the days to it at the right ("6d"; nothing on today's row, whose day already says it). More than five say "+2 more in the next 30 days"; none, "No birthdays in the next 30 days." One muted line under it says when the texts go out, from the `texts` part of `people.upcoming`.                                                                                                                                                                                                                                                                                                         |
| Everyone        | One switch with three views. **Circles** (the default): a header per circle with its count, the people in it by name, "No circle" last; a circle with no one in it has no header (the form's dropdown still lists it). **A–Z**: one list. **Recent**: by the day they met, else when added, newest first; the muted line starts "Met 20 Nov 2026 · " when the day they met is known. Each row: the name (the nickname after it, muted), one muted line of how you know them, and "15 Apr" at the right. The view picked stays picked when a card opens in place of the list and closes again.                                                                                                                                                      |
| Archived        | A closed fold at the foot of Everyone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Import contacts | A closed fold under Everyone (section 7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Empty home      | "No one here yet. Add a person by name (the rest can wait), or bring birthdays in from a contacts file." The last words are a button that opens Import contacts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A person        | The card (section 5), in place of the list, with Back (Escape).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| The wide page   | Two columns (`useWidgetPage`): the search, Coming up, Everyone and the import on the left; on the right the open card: the one pressed, else the first coming-up person, else the person whose birthday is next in the year, else "Pick someone to see their card."; under it all, the year by month (section 6). A person pressed far down the list (or in the year) brings their card into view, clear of the frame's header.                                                                                                                                                                                                                                                                                                                    |

## 4. The form

One form, `PersonFields` in `plugins/people/ui/fields.tsx`, drawn by the add row's "More" and by the card's Edit, so the two can't drift.

- **Nickname:** one line.
- **Circle:** a dropdown of the owner's circles (the dark one of #981), "No circle" first and "New circle…" last, which opens a field for its name. The new circle is made when the person is saved.
- **How you know them:** one line, placeholder "Barista at the café on the corner, mornings".
- **Birthday:** a month dropdown, a day and an optional year. Never a date picker that forces a year. A birthday is sent only with both a month and a day, and only when they make a real day; otherwise one muted line under it says why ("There's no 30 Feb, so the birthday won't be saved.", "A birthday needs a month and a day, so it won't be saved yet.") and the rest of the form saves as usual.
- **Met on:** empty, or one press for **Today**; any other day from the day field; **Clear** empties it.
- **What is sent:** adding sends only what is set (`draftInput`). Edit sends only what changed (`draftPatch`), with null for a field the owner emptied. A half-typed birthday, or "New circle…" with no name, leaves the stored one as it was.

## 5. A person's card

`PersonView` in `plugins/people/ui/person.tsx` loads one person with `people.get` and reads again on `people.updated`.

1. **The top row:** Back (in the pane only; Escape too), then Gift ideas (only when the person has notes), Edit, Archive (Bring back for an archived person) and Delete, as quiet buttons.
2. **Gift ideas** come on request, never on their own: a press asks `people.giftIdeas` and lists the ideas under the buttons, one line each, with "From 3 notes" ("From 1 note") under them and Hide at the right. With no ideas the answer's own reason shows instead, in plain words (a cap reached, Claude down). Nothing is saved, and opening a card never asks.
3. **The name** as the title, the nickname after it, muted. Under it the circle and "Met 20 Nov 2026", then how you know them. An archived person says "Archived: kept here, but out of the lists and the birthday texts."
4. **Birthday:** "15 Apr · turns 31 in 144 days" with a year, "15 Apr" without one, the numbers in the number face, and the **Birthday text** switch (`remind`) at the right. With none yet: "No birthday yet. Edit adds one, the year only if you know it."
5. **Notes** are plain: something they said, like or want, with no gift mark. The add-note row first (one line and Add; Enter adds), then the notes newest first, each with its day in the number face and Delete, which asks once more on the button itself ("Yes, delete it"). More notes than the card holds say "The newest 50 of 63 notes."
6. **Edit** turns the name and the facts into the form in place: the name, then section 4, with Save and Cancel; the Birthday part makes way while it is open, since the form holds the birthday. Escape cancels.
7. **Archive** keeps the person but takes them out of the lists and the texts; Bring back undoes it. Nothing asks: nothing is lost.
8. **Delete** asks first, in place, in these words: "Delete Person A and their 3 notes? This can't be undone." ("their 1 note"; no "and their…" part with none), with Delete and Cancel. The keyboard lands on Cancel. Delete removes the person and every note (`people.remove`) and closes the card.

The keyboard lands on the name when the card opens in place of the list, never on the wide page, where it opens beside the search.

## 6. The year by month

On the wide page, under it all: "Birthdays by month", the twelve months January to December, each with its birthdays by day, the day in the number face and the name; a press opens the person. This month's name is in the bright text. Archived people and people without a birthday are left out; with no birthday at all, one line: "No birthdays yet. A person's card takes one, the year only if you know it."

## 7. Import contacts

Most of the birthdays the owner cares about are already in the phone's contacts, and typing dozens of them in by hand is the step that would stop the portal being used. **Import contacts**, a closed fold under Everyone (and the empty home's last words), takes a contacts file (vCard, `.vcf`).

- **The picker:** "Choose a contacts file", with a short how-to beside it: iPhone (on icloud.com, Contacts, select everyone, Export vCard), Google Contacts (on contacts.google.com, Export, vCard) and Android (the Contacts app's Export, often under Manage contacts). One muted line says the file is read here and only the ticked names, nicknames and birthdays are kept.
- **Read in the body:** the file is read with `file.text()` and parsed by `plugins/people/vcard.ts` on the PC; its text never goes to core. A birthday may not be later than the server's `today`, never this window's clock.
- **The preview:** "Found 40 people, 34 with a birthday.", then one muted line of counts only when the file had cards without a name or birthdays it could not read ("1 card without a name left out; 2 birthdays could not be read, so those people come in without one."). Then, in a box that scrolls on its own: **With a birthday**, ticked, then **No birthday in the file**, unticked, each in the file's order with its count and a "Tick all" or "Untick all" that leaves the people already here as they are. Each row: a tick, the name and nickname, the birthday ("15 Apr", never the year) and what adding them does: "new", "fills a birthday", "fills a nickname" or "already here". The words come from `planImport` against everyone loaded (archived people too), the plan the server runs; "already here" starts unticked. A name the file has twice is spoken for by its row with a birthday.
- **Add:** "Add 34" (gold) sends the ticked people's name, nickname and birthday to `people.import`, 2,000 at a time, and adds the answers up; Cancel drops the preview. Nothing else of a card leaves the body: no phone numbers, emails, addresses, notes or photos.
- **The result line:** "Added 34, filled 6 birthdays, skipped 2" ("filled in 6" when a fill brings only a nickname). A file with no cards says "That file has no contacts in it."; one whose cards have no name, "None of the contacts in that file has a name."
- **Nothing runs on its own:** the owner picks the file and presses Add, and nothing in the import is red or amber.

## 8. Words

| Where       | Text                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The card    | Gift ideas · "From 3 notes" · Hide · Edit · Archive · Bring back · Delete · Save · Cancel · Add · Birthday text · Back                                                                    |
| The add row | Add a person by name · More · Add · First note · "Added Person A." · Open their card                                                                                                      |
| The form    | Nickname · Circle · No circle · New circle… · How you know them · Birthday · Met on · Today · Clear                                                                                       |
| The import  | Import contacts · Choose a contacts file · With a birthday · No birthday in the file · new · fills a birthday · fills a nickname · already here · Tick all · Untick all · Add 34 · Cancel |
| The texts   | "Texts at 09:00, and 7 days before", or "Birthday texts are off: set a time and switch them on in the hub's People page."                                                                 |
| No notes    | "No notes yet. What they like, what they said, what they want." A note is plain: no "Gift idea" tick or mark.                                                                             |
| Always      | "Birthday", never "DOB". "How you know them". A portal, a nudge, Silas: the Terms.                                                                                                        |
| Never       | An age without a year, a year shown in a birthday, an id, or a count of anything missed: no "forgot", no "late", no "overdue".                                                            |

## 9. Colour

- **A circle is a text label, never a colour:** no dot, no bar, no tint.
- **Nothing here is red or amber.** The console's state colours keep their meaning (red is overdue or failing, amber waits on the owner), and a birthday is neither. A failed save says the server's words plainly, with a muted rule beside them.
- **Gold is the one primary action** of what is on screen: Add in the add row, Add on the card's notes, Save in Edit, Delete in its question, "Add 34" in the import's preview.
- **Numbers** (days, ages, counts, dates) are in the number face; words in the UI face.

## 10. The glance views

From one payload module, `plugins/people/glance.ts`, shared by the server and the body, in the manifest's `scene`:

| View                         | Shows                                                                                                                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line` (its own)             | Value "Today", "6d" or "--"; state "Person B's birthday" or "No birthdays yet"; tone neutral.                                                                                                                                                                                      |
| `due` `next` "Next birthday" | Title "Person B · Sat 29 Nov", `at: null` (a birthday has no clock time, so the strip never counts down to it), state "in 6 days" or "today".                                                                                                                                      |
| `card` `coming` "Coming up"  | The next three birthdays on one tile, one line each: the day in the number face ("Today", "Sun 29 Nov"), the name and the days to it at the right ("6d"), or "No birthdays yet"; a press anywhere opens the body. The owner picks it in the hub; it never fills a slot by default. |

## 11. Changing this

These rules are the portal's contract with the owner. A change that guesses an age, asks for a year, adds a colour to a circle, or counts something against the owner needs its reason in the PR.
