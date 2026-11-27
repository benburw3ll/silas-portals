# 0022. Silas, one assistant, many doors

- Status: Accepted; MCP as a door superseded in part by [0064](0064-mcp-is-not-a-door.md) (no MCP door is planned; the rest stands); the class grid's "finance on Telegram starts off" cell superseded by [0077](0077-consent-by-class.md)
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude
- Amends: the meaning of "portal" in [ADR-0018](0018-the-product-is-silas-portals.md), and chat memory per channel in [ADR-0011](0011-assistant-and-telegram-in-core.md)

## Context

Silas is becoming the main way the owner uses the hub. It will talk first (a morning brief, nudges, proposals: O5), and its memory and learning (O6) are the hub's brain. The code still treats it as a Telegram bot for desktop widgets:

- **No door interface.** `Channel` is the closed pair `'telegram' | 'hub'`, and Telegram's dispatcher calls `assistant.ask('telegram', …)` directly. `/help`, `/reset` and `/rules` live in Telegram's code, not the assistant's.
- **Alerts know Telegram.** The alert service holds the Telegram client, and `no-telegram` is one of the alert statuses in the public SDK (ADR-0015).
- **The prompt knows Telegram.** A default rule says "Write for a Telegram chat", and the prompt's first lines still call the doors "portals".
- **The owner is one Telegram chat id.** Besides token scopes, nothing else says who may talk to Silas.
- **Memory is split.** Chat memory is kept per channel and chat (ADR-0011).

Three things are about to lean on this: a web chat on the phone and the hub window (#101), an MCP server so long chats run on the owner's Claude subscription (#102), and an always-on relay built for one door (O9). New sources, such as an outside finance app, and new screens, such as a 3D view of the home, must not need a new bot each.

ADR-0018 also used "portal" for any way in. Since then the owner settled the words differently, and the docs and issues already use them (`AGENTS.md`, "Terms").

Before more is built on Telegram, #124 asked whether it is still the right front door. That review is part of this record.

## Decision

**The words.** This replaces ADR-0018's "a portal is any way in":

- **Silas** is the assistant, the one brain.
- A **portal** is one area of the owner's life: a plugin with its widgets, data, actions and portal master (#142).
- A **door** is a way to reach Silas: Telegram, web chat (#101), MCP (#102) and the screens.

**One Silas, in core.** There is one assistant, with one memory, one set of rules and one prompt. It stays in core (ADR-0011), next to every action and the data. It is not a service of its own, not a plugin, and not one agent per portal.

**Its name, picture and voice are owner settings,** never code (#125). Every door shows the same name. Telegram's bot name, description and command menu follow those settings.

**Chat doors are adapters behind one interface.**

- **In:** a conversation, text, photos and the press of a button Silas sent.
- **Out:** text, buttons and photos. A door can also send first, without a message to answer, send quietly, and change a message it already sent (to "Done" or "Expired"). Nudges (#145) and proposals (#148) need all of these.
- **Everything above a door is door-neutral:** the assistant, plugin commands (ADR-0014), alerts (ADR-0015), nudges and proposals. They produce text, buttons and photos, and the door shows them its own way. A door may add one line to the prompt about how to write for it.
- **Each door proves it is the owner in its own way:** Telegram by the one allowed chat, the screens and web chat by a paired device's token (ADR-0019), MCP by its own token (#102). Silas answers nobody else.
- **One conversation.** The owner has one conversation with Silas across the chat doors, and each turn remembers the door it came through (#101). This replaces ADR-0011's memory per channel. The hub's "Try it" box stays a separate test chat.
- **The same caps, limits and model routing behind every chat door** (O3).
- **The interface is built with the second chat door** (#101), from two real cases instead of a guess. Until then, what talks first goes through the alert path (ADR-0015), so Telegram's parts stay in one place, and new code adds nothing that only Telegram could satisfy.

**MCP is a door of another kind** (#102). The owner's Claude app does the thinking, with Silas's prompt, and calls the portals' tools directly. It shares the tool switches and the sensitivity classes. It does not share the conversation or the memory, and it spends nothing against the caps.

**Silas can reach any portal, with or without a widget.**

- **A connector portal,** when the brain must keep and compare an outside app's data on the shared timeline (#105).
- **An outside MCP server** that Silas calls, when a live lookup is enough.
- Both obey the tool switches, the AI caps and the sensitivity classes (#112).
- **Portals reach each other through core, not through Silas** (#155). Silas speaks for a portal through its portal master (#142).
- **A new screen is a page core serves** (#99) over portal actions, so Silas reaches it like any other area.

**The prompt describes portals and doors,** not desktop widgets or one channel (#144).

**Which doors.** The review from #124 compared eight candidates, as of November 2026:

| Door                            | Cost                           | Talks first, with buttons            | Photos, voice, location       | Charts                | Phone, Mac and PC           | Bot API                            | Where messages rest                    | While the hub is off                                       |
| ------------------------------- | ------------------------------ | ------------------------------------ | ----------------------------- | --------------------- | --------------------------- | ---------------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| Telegram                        | Free                           | Yes, with buttons and a command menu | All three                     | A web view (mini app) | All                         | Official and stable                | Telegram's servers, not end-to-end     | Holds updates for 24 hours; a relay can take messages      |
| The hub's web chat (#101, #104) | Free                           | Web push; on iOS only once installed | Photos; the rest to build     | It is a web page      | All, on the private network | Ours                               | The hub only                           | Nothing arrives                                            |
| WhatsApp Business Platform      | Charged for messages it starts | Approved templates only, few buttons | All three                     | Forms only            | All                         | For businesses; bars AI assistants | Meta's servers                         | A relay can take messages                                  |
| Signal                          | Free                           | No buttons                           | Photos and voice              | No                    | All                         | None official                      | The devices only, end-to-end           | Needs the hub                                              |
| Discord                         | Free                           | Yes, with buttons                    | Photos and voice; no location | No                    | All                         | Official                           | Discord's servers, not end-to-end      | Buttons and commands only; messages need a live connection |
| Matrix                          | Free on a public server        | Yes; no real buttons                 | All three                     | No                    | All                         | Open; hard with encryption         | A homeserver; end-to-end possible      | The homeserver holds them                                  |
| iMessage through a Mac          | Needs an always-on Mac         | No buttons                           | Photos and voice              | No                    | Apple devices only          | None; bridges are unofficial       | Apple's servers, end-to-end            | No                                                         |
| SMS                             | Per message, plus a number     | No buttons                           | Photos at extra cost          | Links only            | The phone                   | Through a provider                 | Carriers and the provider, unencrypted | A relay can take messages                                  |

The answer is more than one winner:

- **Telegram stays the everyday door.** It is the only candidate that is free, talks first with one-tap buttons, has an official bot API and can take plain messages through a relay while the hub is off. O9 keeps Telegram, and #82 is unblocked.
- **The hub's own web chat is the private door** (#101). Its messages rest nowhere but the hub, and it is where charts live. It can't replace Telegram for talking first until web push (#104) proves dependable on the owner's phone.
- **MCP is the long-chat door** (#102), on the owner's Claude subscription.

**Which door may carry which class by default.** The classes are ADR-0020's. The owner can change every cell except `secret` (#112):

| Class     | The hub's screens and web chat | Telegram                        | MCP                             |
| --------- | ------------------------------ | ------------------------------- | ------------------------------- |
| `general` | Yes                            | Yes                             | Yes                             |
| `health`  | Yes                            | Yes, as today                   | No, until the owner turns it on |
| `media`   | Yes                            | Yes, as today                   | No, until the owner turns it on |
| `finance` | Yes                            | No, until the owner turns it on | No, until the owner turns it on |
| `secret`  | Never                          | Never                           | Never                           |

- **What a door carries today, it keeps,** so nothing the owner uses stops working.
- **A class that is new to a door starts off on any door whose messages rest outside the hub.** Finance is new everywhere: it arrives with O10 and starts on the private doors only. MCP is a new door, and its chats rest in the owner's Claude account, so it starts with `general` alone.
- **This sharpens #112's "defaults keep today's behaviour".** For what flows today, nothing changes. The cells that start off are all new: finance on Telegram, and everything but `general` on MCP.

## Consequences

- **Easier:**
  - A new chat door is one adapter. A new source is a portal. Neither needs a second assistant.
  - Every chat door gets nudges, proposals, commands and alerts as soon as it exists.
  - O9 can start: its door is decided.
- **Harder:**
  - Telegram's assumptions have to come out of alerts, commands and the prompt when the interface is built (#101).
  - One conversation across doors means a turn's door is data, and recall must not assume one chat.
  - When the owner sets up MCP, health and media have to be turned on there before long chats can use them.
- **Watch:**
  - **Telegram bot chats are not end-to-end encrypted.** Health data and photos the owner already sends there rest on Telegram's servers. The class grid is the owner's control, and the private door is the alternative.
  - **Buttons differ by door.** What a door can't show as a button, it shows as text the owner can answer.
  - **Finance in chat** (O10) works on the private doors from the start, and on Telegram only after the owner turns it on.
- **Revisit if:**
  - Telegram starts charging for bots, restricts them, or puts advertising into bot chats;
  - web push proves dependable on the owner's phone, so the private door could carry nudges too;
  - Signal or another end-to-end encrypted messenger offers an official bot API with buttons.

## Alternatives considered

- **Silas as its own service or repository:** every question would cross an API to reach the data, with two deployments and either two databases or a sync between them.
- **Silas as a plugin:** rejected in ADR-0011. It needs every action, the AI service and the doors, which is core's position, not a plugin's.
- **One AI agent per portal:** more prompts and more calls, agents that disagree, and no view across portals, which is the point of the hub. The owner chose one brain with a charter per portal (#142).
- **Building the door interface now, before a second chat door exists:** it would be shaped by Telegram alone and reworked when web chat arrives.
- **Leaving Telegram for the web chat alone:** the most private choice, but nothing reaches the owner while the hub is off, and nudges would depend on web push from the first day.
- **WhatsApp:** charged for the messages a business starts, a business account and a dedicated number to set up, and since January 2026 its terms bar general-purpose AI assistants.
- **Signal:** the best privacy, but there is no official bot API and no buttons. An unofficial client would be a rotating-token problem of our own making.
- **Discord:** the closest to Telegram, with no gain in privacy, and a relay could take only button presses and commands, not plain messages.
- **Matrix:** encrypted bots and a homeserver are more to run than the hub's own web chat, which is as private.
- **iMessage and SMS:** no buttons and no official way in for one, a cost per message and no privacy for the other.
