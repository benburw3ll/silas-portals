# The People portal

**Built** (#1007, outcome O30 People and birthdays, 2026-11-22): the design rules the body and every later change follow. The names live in `plugins/people/contract.ts`, every day and age in `plugins/people/dates.ts` and the search in `plugins/people/match.ts`. On a name, the contract wins; on a rule, this page does.

## 1. Why

The owner should see at a glance whose birthday is next, and find anyone in a second: by typing a few letters of whatever they remember, or by looking down the circle they belong to. Adding someone right after meeting them takes one line; the rest is filled in later. The card is where a person's notes and gift ideas are read before a birthday.

| Need                    | The answer                                                                      |
| ----------------------- | ------------------------------------------------------------------------------- |
| "What was their name?"  | One search over names, nicknames, circles, how you know them and notes.         |
| Whose birthday is next  | Coming up at the top: the day, the name and the days to it.                     |
| Adding someone just met | One line, the name alone. Everything else can wait.                             |
| Before a birthday       | The card: notes newest first, gift ideas marked.                                |
| Guilt                   | None: nothing is late, red or counted against the owner, and no age is guessed. |

## 2. Days and ages

- **Today is the owner's day from the server** (`today` in `people.list` and `people.upcoming`), never the screen's clock, so the body counts days the way the server and the birthday texts do.
- **A birthday is a month and a day,** with the year only when the owner knows it. The year is never invented, and never asked for.
- **An age needs a year.** Without one, a birthday says the day and nothing more: no "turns", no age, no guess.
- **29 February** is a real birthday. In a year without one it falls on 28 February.
- **The words** come from `dates.ts`: "15 Apr" for a birthday (never with its year), "Sat 29 Nov" for a coming day, "20 Nov 2026" for a day with its year, "in 6 days" and "today" for the distance.

## 3. The screens

The body sits in the pane (656 by 632, scrolling inside; `desktop-console.md` section 8) in the `console` family, and on the wide page.

| Part          | Holds                                                                                                                                                                                                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header        | "People", subtitle "Next: Person B in 6 days", or "Birthday today: Person A".                                                                                                                                                                                                                                                                 |
| Search        | At the top. Filters everything as the owner types, with `match.ts` over the loaded list. Enter opens the first hit; Escape clears it. No hit says "No one matches" and offers "Add `<words>` as a person".                                                                                                                                    |
| Coming up     | The birthdays in the next 30 days, at most five rows: the day in the number face ("Sat 29 Nov", or "Today"), the name, "turns 40" only with a year, and the days to it at the right ("6d"). One muted line under it says when the texts go out, from the `texts` part of `people.upcoming`.                                                   |
| Everyone      | One switch with three views. **Circles** (the default): a header per circle with its count, the people in it by name, "No circle" last. **A–Z**: one list. **Recent**: by the day they met, else when added, newest first. Each row: the name (the nickname after it, muted), one muted line of how you know them, and "15 Apr" at the right. |
| Archived      | A closed fold at the foot of Everyone.                                                                                                                                                                                                                                                                                                        |
| Add a person  | One row, Name first; Enter saves with the name alone. "More" opens the form (section 4) and a first note.                                                                                                                                                                                                                                     |
| Empty home    | "No one here yet. Add a person by name; the rest can wait."                                                                                                                                                                                                                                                                                   |
| A person      | The card (section 5), in place of the list, with Back (Escape).                                                                                                                                                                                                                                                                               |
| The wide page | Two columns (`useWidgetPage`): the search, Coming up and Everyone on the left; the open card on the right, the first coming-up person when none is open; under it all, the year by month (section 6).                                                                                                                                         |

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

1. **The top row:** Back (in the pane only; Escape too), then Edit, Archive (Bring back for an archived person) and Delete, as quiet buttons.
2. **The name** as the title, the nickname after it, muted. Under it the circle and "Met 20 Nov 2026", then how you know them. An archived person says "Archived: kept here, but out of the lists and the birthday texts."
3. **Birthday:** "15 Apr · turns 31 in 144 days" with a year, "15 Apr" without one, the numbers in the number face, and the **Birthday text** switch (`remind`) at the right. With none yet: "No birthday yet. Edit adds one, the year only if you know it."
4. **Notes:** the add-note row first (one line, a **Gift idea** tick, Add; Enter adds), then the notes newest first, each with its day in the number face, a "Gift idea" mark, and Delete, which asks once more on the button itself ("Yes, delete it"). More notes than the card holds say "The newest 50 of 63 notes."
5. **Edit** turns the name and the facts into the form in place: the name, then section 4, with Save and Cancel. Escape cancels.
6. **Archive** keeps the person but takes them out of the lists and the texts; Bring back undoes it. Nothing asks: nothing is lost.
7. **Delete** asks first, in place, in these words: "Delete Person A and their 3 notes? This can't be undone." ("their 1 note"; no "and their…" part with none), with Delete and Cancel. The keyboard lands on Cancel. Delete removes the person and every note (`people.remove`) and closes the card.

The keyboard lands on the name when the card opens in place of the list, never on the wide page, where it opens beside the search.

## 6. The year by month

On the wide page, under it all: "Birthdays by month", the twelve months January to December, each with its birthdays by day, the day in the number face and the name; a press opens the person. This month's name is in the bright text. Archived people and people without a birthday are left out; with no birthday at all, one line: "No birthdays yet. A person's card takes one, the year only if you know it."

## 7. Words

| Where     | Text                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The card  | Edit · Archive · Bring back · Delete · Save · Cancel · Add · Gift idea · Birthday text · Back                                  |
| The form  | Nickname · Circle · No circle · New circle… · How you know them · Birthday · Met on · Today · Clear                            |
| The texts | "Texts at 09:00, and 7 days before", or "Birthday texts are off: set a time and switch them on in the hub's People page."      |
| No notes  | "No notes yet. What they like, what they said, a gift idea."                                                                   |
| Always    | "Birthday", never "DOB". "How you know them". A portal, a nudge, Silas: the Terms.                                             |
| Never     | An age without a year, a year shown in a birthday, an id, or a count of anything missed: no "forgot", no "late", no "overdue". |

## 8. Colour

- **A circle is a text label, never a colour:** no dot, no bar, no tint.
- **Nothing here is red or amber.** The console's state colours keep their meaning (red is overdue or failing, amber waits on the owner), and a birthday is neither. A failed save says the server's words plainly, with a muted rule beside them.
- **Gold is the one primary action** of what is on screen: Add on the card's notes, Save in Edit, Delete in its question.
- **Numbers** (days, ages, counts, dates) are in the number face; words in the UI face.

## 9. The glance views

From one payload module, `plugins/people/glance.ts`, shared by the server and the body, in the manifest's `scene`:

| View                         | Shows                                                                                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line` (its own)             | Value "Today", "6d" or "--"; state "Person B's birthday" or "No birthdays yet"; tone neutral.                                                                           |
| `due` `next` "Next birthday" | Title "Person B · Sat 29 Nov", `at: null` (a birthday has no clock time, so the strip never counts down to it), state "in 6 days" or "today".                           |
| `card` `coming` "Coming up"  | The next three birthdays on one tile, the day in the number face and the name; a press opens the body. The owner picks it in the hub; it never fills a slot by default. |

## 10. Changing this

These rules are the portal's contract with the owner. A change that guesses an age, asks for a year, adds a colour to a circle, or counts something against the owner needs its reason in the PR.
