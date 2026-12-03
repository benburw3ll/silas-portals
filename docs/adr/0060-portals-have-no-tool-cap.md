# 0060. Portals have no tool cap: what one turn loads is what is bounded

- Status: Accepted (2026-11-23, in the pull request that builds it)
- Date: 2026-11-23
- Deciders: Benny (owner: "i want my portals to get much bigger than this"); drafted by Claude
- Supersedes: [0058](0058-silas-tools-stay-bounded.md) decision 5, its per-portal cap and its ceiling on the whole catalogue. The rest of 0058 stands.

## Context

ADR-0058 decision 5 refused a portal past 40 tools and a catalogue past 122,000 characters. That measured the wrong thing: after 0058's own decision 1 no turn loads the whole catalogue, and the owner means the portals to grow. On its first day To-do passed 40 and the catalogue stood at 92%.

## Decision

1. A portal may have any number of tools, and the catalogue any size. `pnpm check` neither warns nor refuses on either.
2. `ALL_TOOLS_CHARS` bounds what one turn loads in full, and the tests keep that.
3. `cli assistant tools` still prints every portal's count and size, and what the largest turn loads.
4. A message that names a big portal still loads all of that portal's tools. Loading a big portal's own tools on demand is #1176.
   - Amended 2026-12-03 by [0085](0085-big-portals-load-everyday.md): a portal past `PORTAL_LOADED_TOOLS` loads its everyday tools, and its other tools are found by search.

## Consequences

- Nothing stops a portal growing.
- Until #1176, a turn that names a big portal pays for all of its tools (To-do: 41 tools, about 33,600 characters), and tool choice gets worse past 30 to 50 loaded tools. #1176 is what makes growth cheap.
- Revisit when a single named portal's tools near `ALL_TOOLS_CHARS`.

## Alternatives considered

- **Raise the cap.** The same wall, later.
- **Keep a warning.** Noise against a decision already made.
