# 0063. Every portal stays in reach: a named turn defers the rest

- Status: Accepted (2026-11-24, in the pull request that builds it)
- Date: 2026-11-24
- Deciders: the owner (#1184); drafted by Claude
- Amends: [0058](0058-silas-tools-stay-bounded.md) decision 2. The rest of 0058 stands, with [0060](0060-portals-have-no-tool-cap.md).

## Context

ADR-0058 decision 2 kept a message that names its portals as it was: those portals' tools and nothing else. A product's name is one of a store portal's terms, so food words that were also products named the store alone, the meal portal was "not attached", and Silas asked the owner to send the message again starting with "Meal" (#1184). The words a portal only knows about (a product's or a person's name) are a weak signal, and nothing should ever be out of reach of a message.

## Decision

1. **Nothing is unreachable.** A turn that loads only some portals sends every other switched-on portal's tools deferred, beside the search tool, as an unsure turn does; its prompt says they are found by search. Where tool search is off (the fallback, 0058 decision 4) such a turn carries its picked portals only, as before.
2. **Weak names.** A portal that reads an outside service (any action with `outside: true`: today Amazon, Deals, GitHub, People and To-do) is named only by its own name, id and keywords. A match on one of its terms alone is a hint (reason `hint`): that portal is loaded with the chat's recent portals, up to `MAX_PORTALS`, and the rest go deferred.
   - Revised 2026-12-03 (#1388): beside a portal the message names, a hint loads nothing, and the hinted portal stays in reach through search (decision 1). A weak portal's generic words can be given as terms, so they hint instead of naming it: Amazon's "shop" and "shopping", which loaded Amazon beside To-do on every shopping-list message.
3. **Recent portals join named ones.** The portals of the chat's last turn, and of a portal's reply or alert, under `RECENT_MS` ago are loaded beside what a message names, named first, up to `MAX_PORTALS`.
4. **No resend.** Silas never asks the owner to send a message again with a portal's name; it searches for the tool.
5. The masters loaded stay those of the picked portals: a deferred portal's charter is not in the prompt.

## Consequences

- A food message with a product's name in it reaches the meal portal, by search or loaded.
- A named turn's request is larger by the deferred definitions, which the API does not put in context until searched.
- A chat that moves between portals quickly carries up to four of them for ten minutes.
- To-do's own items count as hints, since its price lookup reads outside: To-do still loads, with the recent portals beside it.

## Alternatives considered

- **A flag in the manifest for weak terms.** A contract change for every portal, when the `outside` flag already says which portals know things from outside.
- **Drop product names from the store's terms.** "Buy more oat milk" would no longer reach the store.
