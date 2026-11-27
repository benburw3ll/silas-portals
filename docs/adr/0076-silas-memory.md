# 0076. Silas's memory

- Status: Accepted (2026-11-27: the owner asked for the memory outcome to be built and left the calls to the builder; the decisions are the ones planned in #150)
- Date: 2026-11-27
- Deciders: the owner (asked for O6's memory to be built); drafted by Claude from #150 and the code as built

## Context

Silas forgets everything except the last few turns of a chat and the owner's "about me" text. To coach focus, routines and habits it has to keep what it learns: what the owner tells it, and later what nudge outcomes and the weekly review show. Memory holds personal facts, so what goes in, who writes it, how it ages and how it leaves is decided here, before any table is built.

What exists today:

- **Chat memory.** `ChatMemory` (`apps/core/src/assistant/memory.ts`) keeps the last `memoryTurns` questions and answers of each chat (`LIMITS.memoryTurns`: default 6, at most 20) and short notes of what Silas sent outside a turn. `/reset` clears it. Every turn is also kept whole in `assistant_turns` ([0065](0065-every-turn-is-kept.md)), which is never sent to Claude.
- **"About me".** The profile's `aboutMe` text, up to 4,000 characters (`packages/sdk/src/profile.ts`). The assistant setting `aboutMe` adds it to the system prompt; a plugin gets it with `ctx.ai({ aboutOwner: true })`.
- **Silas's rules.** Standing instructions, sent whole with every message. "Remember …" is refused today: `REMEMBER` in `apps/core/src/assistant/prompt.ts` tells Silas it asks for a fact, never a rule, and that memory is coming.
- **The master's memory switch.** `learns.memory` in `packages/sdk/src/master.ts` says whether facts may be filed under a portal; the owner's override is `MasterValues.memory` ([0025](0025-portal-masters.md)).
- **Proposals.** The inbox is built (`apps/core/src/proposals/`, #148) with the kinds rule, automation, `may` and nudge. It has no memory kind.
- **Not built yet:** the data catalog with its sensitivity classes (#106) and consent by class (#112). The one piece that exists is the daily line's class: a line goes to the model only when `mayGoToAi()` allows it (`apps/core/src/daily/summary.ts`).

The decisions that bind: [0011](0011-assistant-and-telegram-in-core.md) (the assistant in core), [0013](0013-database-is-the-only-copy.md) (the database is the only copy), [0016](0016-plugin-secrets-callbacks-blobs.md) (media stays in blobs), [0020](0020-data-and-database-rules.md) (data rules), [0021](0021-encrypted-backups-recovery-key.md) (backups), [0022](0022-silas-one-assistant-many-doors.md) (one assistant, many doors) and [0025](0025-portal-masters.md) (masters).

## Decision

1. **A memory fact** is one row in core's `memory_facts` table with:
   - text: one line, 1 to 300 characters;
   - portal: a plugin id, or `general`;
   - source: `chat`, `owner`, `nudge-stats` or `weekly-review`;
   - confidence, from 0 to 1;
   - a sensitivity class: `general`, `health`, `finance` or `media`;
   - created, last confirmed and updated, in UTC;
   - pinned;
   - the proposal it came from, and the stats finding it came from, when there is one.

2. **Facts are not rules.** A fact is knowledge ("weigh-ins usually come before breakfast"). How Silas should behave stays one of Silas's rules ("from now on, keep replies short"). "Remember …" goes to memory; "from now on …", "always …" and "stop …" stay rules. Recall hands facts to the model marked as data the owner gave or approved, never as instructions.

3. **Never stored:**
   - secrets: passwords, keys, tokens, codes, account or card numbers. The `secret` class is refused, and so is text that holds a stored secret or looks like one;
   - media: photos and clips stay in blobs ([0016](0016-plugin-secrets-callbacks-blobs.md)). A fact never holds image data or a blob id;
   - copies of portal data: a weigh-in or a meal lives in its portal. Memory may hold a pattern about the data, never the values themselves;
   - chat transcripts, which are chat memory.

4. **Who writes.**
   - The owner writes directly: the hub's memory page (source `owner`), or "remember …" in a chat (source `chat`), which Silas saves at once, as rules are saved today.
   - Silas on its own, a portal master, nudge stats (#154) and the weekly review (#110) write only through a proposal (#148). The fact is saved when the owner approves it, with any edit the owner made first; a rejected proposal saves nothing.
   - A stats run may refresh the last-confirmed date of a fact it made earlier from the same finding. It never changes the fact's text.

5. **Scope.** Each fact is filed under one portal, or under `general`. A portal's facts are its master's `learns.memory` scope: a portal reads only its own facts, read-only, through `ctx.memory`, and gets an empty list when its memory switch is off. Only core and Silas read across portals. A portal never writes a fact; it suggests one through a proposal.

6. **Sensitivity.** A fact's class defaults to the most sensitive class in its portal's catalog (#106), and to `general` for general facts. The owner can change it. Consent by class (#112) decides where each class may go: the AI, Telegram, the screens and MCP. Until #106 and #112 are built, the default class is `general` for every portal and every class may go to every door: the store takes the default through one function and readers pass one policy function (class and destination in, yes or no out), so those two issues change one place each.

7. **Aging.**
   - Starting confidence follows the source: 1.0 for a fact from the owner or a chat; 0.5 to 0.9, the strength of its stats, for one from nudge stats or the weekly review.
   - Last confirmed is set when the fact is created, when it is edited, when the owner presses "Still true", and when the same stats finding shows up again. Recall never confirms a fact.
   - Effective confidence is the confidence halved for every half-life since the fact was last confirmed: 180 days for owner and chat facts, 60 days for stats facts. It is worked out on read and never stored.
   - A fact whose effective confidence is under 0.25 is stale. Stale facts are not recalled, and the weekly review may raise a re-confirm proposal (Keep or Forget). Pinned facts never go stale.
   - Only the owner deletes a fact: by forgetting it, by rejecting a re-confirm, or with delete-all. A stale fact stays visible in the hub until then.

8. **Memory, chat memory and "about me".**
   - Chat memory belongs to one chat: the last N turns, word for word, and `/reset` clears it.
   - Memory is shared by every door, curated, and kept until the owner forgets it. `/reset` never touches it.
   - "About me" folds in as pinned general facts. The hub offers a one-time "Turn about me into facts": the text is split into lines and sentences locally, with no AI, and the owner edits, drops and saves the pieces. After that Silas sends the pinned facts instead of the whole text, and `ctx.ai({ aboutOwner: true })` sends the owner's name and the pinned general facts the AI may see. Until the owner converts it, "about me" works as it does today.

9. **Size.** At most 1,000 facts, 30 of them pinned. Recall stays inside a token budget (the assistant setting `memoryTokens`, 0 to 2,000, default 600; 0 turns recall off), estimated as characters divided by 4.

10. **Recall** adds a `<memory>` block to the user turn, never to the system prompt, so the cached prefix stays byte-identical from message to message. It takes pinned facts first, then the facts of the portals the message touches (the same set that picks the tools and masters, #140) by effective confidence, then facts created or confirmed in the last 14 days, then general facts that share a keyword with the message. Chat memory still keeps only the raw message, so old blocks never pile up.

11. **Search** is keyword matching and portal scope. No embeddings.

12. **Export and delete.**
    - `cli memory export <file>` and a download in the hub write every fact as JSON, only to a place the owner chooses ([0013](0013-database-is-the-only-copy.md)).
    - Delete-all works from the hub (type to confirm) or with `cli memory forget --all`, for everything or for one portal. When a portal's data is deleted (#116), its facts go too.
    - Old backups ([0021](0021-encrypted-backups-recovery-key.md)) still hold deleted facts until they rotate out. The hub says so.

Logs, turn results and audit rows carry fact ids, portals and counts, never fact text.

## Consequences

- Silas can keep what the owner tells it across chats and doors, and the owner can see, correct and delete all of it in one place.
- Nothing Silas or a portal learns by itself is kept without the owner's press: the proposals rule (#148) covers memory too.
- Every message grows by at most the recall budget, in the user turn, so prompt caching is unchanged.
- Two more things can hold personal text: the `memory_facts` table and exports the owner makes. Both stay in the data home or where the owner puts them; tests use synthetic facts only.
- The secret-shaped patterns the commit guard uses are shared with core, so one list refuses a secret in a commit and in a fact.
- Until #106 and #112 land, a fact's class is only a label the owner can set: it filters nothing yet.
- We look again if facts pass about 1,000, or if recall starts missing facts that keyword matching cannot find.

## Alternatives considered

- **Embeddings or a vector store now.** Recall would find facts by meaning, but it needs an embeddings provider (another key and bill) or a local model on the hub, plus an index, for a few hundred short facts. Keyword matching, portal scope and pins cover that.
- **An outside memory service.** Facts would leave the data home, with another account and bill. Rejected: the data stays in the home.
- **Letting the model write its own memory files,** as the API's memory tool does. Silas would change what it knows without the owner's OK, which breaks the proposals rule.
- **More of Silas's rules.** Rules are instructions, sent whole with every message. Facts need a portal, a class and aging.
- **A longer "about me".** One block of text cannot be scoped by portal, classed or aged.
- **Waiting for the catalog (#106) and consent (#112) first.** Memory would arrive two issues later and work the same for one owner on day one. The two seams in decision 6 let them land after it.
