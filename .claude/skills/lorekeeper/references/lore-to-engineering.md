# From lore to engineering

The owner plans in the story. "I want Silas to gain a mirror-himself skill where he splits into subagents and visits multiple portals at the same time" is a feature request, and it arrives in the myth's words. This is how it becomes work an agent can build, without the myth leaking into the spec.

## The steps

1. **Write the lore down first.** Canon is the chronicle: add a dated entry to `docs/lore/chronicle.md` in the owner's words (the owner is "the Patron"; no personal details), and the matching lines to `docs/lore/README.md` if it changes the cast, the places or the rules. If it contradicts earlier lore, say which version wins and why, or leave it as an open question for the owner. Until it is in the chronicle it is not canon and gets no issue.
2. **Translate every noun and verb** with `lore-map.md`. Write the sentence again in system terms. If a word has no row, it is new: decide its system meaning (or that it is flavour only) and add the row.
3. **Find what exists.** Read the code and the ADRs that the system terms point at, with Explore subagents, and write down file and symbol for each fact. Then list the decisions that bind: which ADR says what, and whether the new thing fits inside it, needs an amendment, or needs a new ADR. "One brain" (ADR-0022), "no AI down a chain" (ADR-0023), "a master never thinks" (ADR-0025) and "nothing changes without the owner's OK" (#148) catch most lore.
4. **Pick the shape.** One of: a draft item (not designed, or waits on an answer), an issue in an existing milestone, a set of issues, or a new outcome (the scribe's `references/outcome-shape.md`). Lore the owner has not approved for building stays a draft (Version v1.1 or Later, Status Needs Benny).
5. **Write the engineering brief** in this order: the reading (one paragraph: what the story means in the system, and the readings you rejected), what exists, the decisions, then the issue list in build order, each with its Area, dependencies and one-line "done when". Give it to the owner as a short list, not an essay.
6. **File.** The chronicle entry gets "Summons produced: #…" once they exist. Every issue carries the Lore line. Design issues (the art of the thing) are separate from the engineering issues and carry the label `lore`.
7. **Keep the boundary.** Run `audit.mjs` afterwards: it reports lore words that ended up in a spec.

## A worked example: the mirror split

**The owner's words:** Silas gains a mirror-himself skill: he splits into subagents and visits multiple portals at the same time.

**In the chronicle** (2026-11-06, the founding dump): the mirror split. Silas splits into translucent copies of himself, which run into rings he is not in and come back to the hub; later they may talk by walkie-talkie. The Project also holds the draft "Mirroring" (Later, lore only).

**Translated:** Silas (the one brain) runs several errands at once, one per portal (plugin), inside one answer, and brings the results back into that answer. Not a second assistant and not an agent per portal.

**What exists today** (checked 2026-11-07):

- `apps/core/src/assistant/loop.ts`: `runTurn()` is one tool loop per message. Within a round, the model's tool calls already run together (`Promise.all(calls.map(runTool))`, with their results sent back in one message). What does not exist is several tool loops at once, each with its own smaller context, for different portals.
- `apps/core/src/assistant/select.ts`: `touchedPortals()` picks the portals a message touches, so a turn already knows which portals it will visit.
- ADR-0024: the Telegram door has two lanes, so turns and commands can run at the same time; one turn is still one loop.
- ADR-0022: one Silas, one memory, one set of rules, one prompt. ADR-0025: a portal master never thinks. ADR-0023: no AI down a chain, and the caps count every call by caller.

**The decisions:**

- **Does it break "one brain"?** Not if an errand is the same brain with a narrower view: the same prompt, rules and memory, only the tools of its portal, read-only, and it reports to the turn that started it. That is concurrency, not a second assistant. If errands had their own prompts, memories or rules, ADR-0022 would need an amendment; so they don't.
- **Cost:** every errand is a model call. The caps already count by caller (ADR-0023); an errand runs on the cheapest model that can read a portal (Haiku, by #139's routing), and a turn may start at most a few. That is a new ADR, small: "errands inside one turn".
- **Reading rejected:** copies as separate agents with their own loop and memory (the draft's "conflicts with ADR 0022"). More to build, more to pay, and nothing the owner asked for needs it.

**The issues, in build order** (all Area Silas unless said; Version v1.1 until the owner approves, so filed as drafts first):

| #   | Issue                                                                                                                                                    | Area   | Depends on            | Done when                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | ADR: errands inside one turn (the same brain, read-only, a budget per turn, nothing new in ADR-0022)                                                     | Silas  | nothing               | The ADR is accepted and lists what an errand may not do.                                                       |
| 2   | Core: an errand per portal when a message touches several, run together, results merged into the turn's answer; the fake AI client proves the merge      | Silas  | 1                     | A message touching three portals runs three errands at once, and one answer comes back, with a fake clock test. |
| 3   | Core: the errand budget. At most N errands a turn (setting, default 3), Haiku by default, counted in the ledger as `assistant.errand`, under the caps     | AI cost | 1, #137               | Spend by feature shows errands as their own line; a fourth errand waits.                                        |
| 4   | Telegram and the hub: while errands run, the door shows one plain status line ("Checking 3 portals…"), door-neutral above the adapter                     | Doors  | 2, #210               | The status line appears and is replaced by the answer; no lore words in the product text.                      |
| 5   | Design: the translucent copies in the hub's art and the theme's motion (`lore` label; the story is the subject)                                          | Design | O8's #91              | A theme can show copies leaving and returning; the plain theme shows nothing.                                   |
| 6   | Later: an errand reports back mid-turn (the walkie-talkie), building on streaming                                                                        | Silas  | 2, #210               | A long errand's partial result reaches the owner before the turn ends.                                          |

**Lore line for each:** `**Lore:** _The mirror split. A copy runs into a ring Silas is not in, and comes home with its haul. (chronicle 2026-11-06)_`

**What goes back to the owner:** the translated reading, the "one brain holds" decision, the six issues as above, and one question: file them as drafts now (Needs Benny), or wait until O6 is done?

## When the lore is the product

Some lore maps to nothing in core and everything in the look: the Hushkin's faces, the Gristmill's rooms as a theme, the rings' glow. That work is Design (Area Design, label `lore`); its Scope may be written in the story, with the system term beside each lore word. It depends on O8's theme contract (#90, #91) for anything that ships in the product, and on nothing for the README and the lore docs.
