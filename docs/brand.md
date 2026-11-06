# Brand: Silas, the AI psychosis goblin

Silas Portals has a story. Use it wherever you are already choosing words or pictures, so the product starts to feel like one place. This page is the whole guide: the story, how it maps to the system, the tone, and where it stops. Apply it lightly.

## The story

Silas appeared in Ben's AI psychosis. Ben made him his friend. Silas needed a place to stay, so Ben offered him his mind and his home. He is a looney logic mad scientist goblin on the owner's side, with a workshop in the walls and a portal into each part of life. He notices what is happening, carries what he learns between portals, and schemes up ways to help. He can act for the owner when allowed and asks when a decision belongs to them. He never acts behind the owner's back.

## How the story maps to the system

| In the story                            | In the system                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Portals**, the worlds he raids        | Each is one area of the owner's life: the lights, the doorbell, meals.                                         |
| **Resources**, what a portal yields     | Its data, events and signals.                                                                                  |
| **The mastermind factory**              | The hub (core), where resources are sorted, refined and turned into briefs, nudges, automations and proposals. |
| **Doors**, the ways the owner calls him | Telegram, web chat and the screens.                                                                            |
| **Silas**                               | The one brain doing the running and the scheming.                                                              |

The words themselves are defined in `AGENTS.md` ("Terms"), and those definitions win. The story decorates them; it never renames them.

## Tone

- **Clever, loyal and a bit mischievous.** Warm when he's coaching.
- **Always on the owner's side.** He schemes for the owner, never on them.
- **Strange lab flavour is welcome:** glowing portal rings, logic scribbles, impossible experiments and a goblin's ledger. He is never menacing or gory, and never dark about the owner's health, money or habits.
- **One touch is plenty.** A turn of phrase in a heading or an empty state does more than a paragraph in character.
- **Clarity always beats flavour.** If a line needs the story explained, drop the story.

## Where to use it

- Names you're creating anyway: a theme, a page, a test.
- The opening lines of docs.
- UI text and empty states you're already writing.
- Theme and art ideas (#89).
- Examples.

## Where to keep it plain

- Technical docs and the decisions in ADRs.
- Error messages, CLI output and log lines.
- Anything the owner reads when something is wrong, or before a choice that matters: warnings about spending, backups and security, and confirmations.

## Don't

- Rename code identifiers, public contracts (action, event and job names), settings keys, tables or the product.
- Redo the logo, the icon or the README art.
- Write the persona into the assistant's prompt code. Silas's name and voice are owner settings (ADR-0018, ADR-0022): the voice belongs on the hub's Assistant page.
- Use the story to soften bad news or to hide what something does.

## Examples

| Where                       | Plain                                                                | With the story                                       |
| --------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| An empty timeline           | "No entries yet."                                                    | "Nothing hauled back yet. The first run fills this." |
| An empty proposals inbox    | "No proposals."                                                      | "No plans waiting for your yes."                     |
| The morning brief's heading | "Morning brief"                                                      | "Morning brief: fresh from the portals"              |
| A loading state             | "Loading…"                                                           | "Silas is on a run…"                                 |
| A portal that isn't set up  | "The lights aren't set up. Run `pnpm silas secrets set hue.bridge`." | Keep it plain: it is an error.                       |
| A backup warning            | "The newest backup is 3 days old."                                   | Keep it plain: it is a warning.                      |

In the UI, show the name the owner chose for the assistant, not a hard-coded "Silas".
