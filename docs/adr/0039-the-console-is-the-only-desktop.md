# 0039. The console is the only desktop

- Status: Accepted (2026-11-19: the owner's decision; on 2026-11-26 [0069](0069-the-desktop-grows-as-one.md) changes decision 4's focus places to `pane`, `grown` and `kept`)
- Date: 2026-11-19
- Deciders: Benny (owner: asked on 2026-11-19, after installing the console build, for the old looks and the widget windows to be removed); drafted by Claude from that request and the code as built
- Supersedes: [0010](0010-shell-spike-results.md) as the owner-facing mode (one window per widget), and the `windows` default and the `door` and `classic` styles of [0030](0030-the-desktop-scene.md)
- Amends: [0038](0038-the-console-and-pinned-bodies.md), decision 1 (`door` stays the default) and decision 2 (what gives way in `console` style only)

## Context

The desktop has had three looks and two modes. ADR-0010 and ADR-0030 gave the shell one window per widget (`windows` mode) and a scene (`scene` mode) with two gate styles, `door` and `classic`. ADR-0038 added a third style, `console`, and kept the other two one setting away, with `door` as the default until the owner had used the console.

The owner has now used the console. On 2026-11-19, after installing the build that carried it:

> "decomm the old style completely as it will get outdated fast and its ugly and we are building it more"

About the widget windows: "brings a whole old school style back thats very unpleasant and i didnt even knwo was installed still. decomm that."

What is true today:

- `scene.mode` is `windows` or `scene`, and the default is `windows`. `scene.gate.style` is `door`, `classic` or `console`, and the default is `door`.
- `door` and `classic` own most of the scene's geometry and art: the round gate and its ring, the belt's orbs, sockets and shelf, the door and its board, the `ring` focus place and the art layers they draw. `doorScale`, `idleSize` and `entryScale` belong to them, and the belt's `limit` bounds their orbs.
- `windows` mode owns one OS window per widget, dragging, the lock pin, tidy, compact widgets and the dock, with their saved rows (positions, locks, sizes, compact, tidy, dock).
- When the scene cannot start, the shell falls back to `windows` mode. A change of mode restarts the shell's scene.
- Every look that is kept costs a branch in the shell, the scene page, the hub and the tests, and each new feature of the console would have to be built or refused three times.

## Decision

1. **One look.** The console is the desktop's only look. `door`, `classic`, the belt's orbs, sockets and shelf, the round gate and its ring, the door's board and the art layers they draw are removed, in code and in assets.
2. **One mode.** The scene is the only mode. `windows` mode, with one OS window per widget, dragging, the lock pin, tidy, compact widgets and the dock, is removed.
3. **Saved settings stay readable, with no migration.** Core reads `scene.mode` as `scene` whatever is saved, and `scene.gate.style` as `console` whatever is saved. `doorScale`, `idleSize`, `entryScale` and `belt.limit` are ignored when read and no longer written. Rows that only `windows` mode used (positions, locks, sizes, compact, tidy, dock) stay in the database untouched and unread. Nothing is deleted from the owner's data.
4. **What stays.**
   - The belt's saved order, called in prose the **portal order**. It orders the rail, the tiles and the kept bodies.
   - The clusters (Body, Mind, Home). They group the hub's Portals page and are the order's fallback.
   - The hotkey that hides and shows the scene's windows.
   - The focus places `pane`, `stage`, `page`, `slot` and `kept`. Only `ring` goes.
5. **The fall back.** When the scene cannot start (its window was not created, its page was never ready twice, or its renderer failed twice in a minute), the shell no longer opens widget windows. It opens the hub with one plain line: "The desktop couldn't start (<reason>). It tries again at the next start." It logs the reason and opens nothing else.
6. **No restart on a mode change.** There is no mode to change, so the restart that followed one goes. `core.sceneChanged` still goes out for the parts that remain.
7. **The hub.** The Desktop page loses the mode, the gate style, the door scale, the belt (orbs and sockets), the widget-windows card and the dock card. Ordering moves to the one list of [0040](0040-one-list-for-what-sits-on-the-desktop.md); until that lands the order cannot be changed in the hub, which is acceptable for a short time. The console skin is always on: no orb, lever or brass anywhere in the hub.
8. **The command line.** `layout scene set mode` and the gate style and size commands go, with the commands that only `windows` mode used. The rest stays.
9. **The records.** This ADR supersedes ADR-0010 as the owner-facing mode, and ADR-0030's `windows` default and its two styles; ADR-0038's decision 1 no longer keeps `door` as the default or the old styles one setting away, and its decision 2 stops being a list of what gives way "in `console` style only": it is the whole of the desktop. ADR-0035 (the board, Proposed) becomes Rejected, because O16 is closed. `docs/design/desktop-scene.md` is kept for history, and `docs/design/desktop-console.md` is the one design page.

## Consequences

- **What goes:** the `door` and `classic` styles, the belt's orbs, sockets, shelf and limit, the round gate, `windows` mode and every command, route, tray item and page that only it used, the `ring` place, the windows chrome (`ShellChrome`, `CompactChrome`, the lock pin) and the art and its registry, with the tests and the end-to-end steps that existed only for them. Core, shell, hub, scene page and widget page each lose their branch, in separate pull requests.
- **What stays:** the scene window and its read-only `scene` token, the focus window under a portal's own token, the glance views, the kept bodies, the hub's pages on the hub screen, the hotkey, the portal order and the clusters.
- **The owner's data is untouched.** A home that saved `windows`, `door` or `classic` opens as the console. Its old rows stay in the database and are not read; a later change can read them again. There is no migration to run and nothing to back out.
- **The fall back is plainer.** A scene that cannot start used to give the owner a column of widget windows; now it gives the hub and a line saying why. The cost is that a broken scene shows less; the gain is that the old path, which nothing exercised after the console, is gone. The self-test's fall back check changes with it, and its kept-body check no longer switches to the classic style.
- **No way back by setting.** The owner who wants a look back asks for it as a new design, or reverts the change; it is not one setting away any more.
- **Until the list lands** (0040) the hub cannot reorder the portals. The saved order still works.
- **Less to hold true.** ADR-0030's decisions on the gate's size and form, and ADR-0031's and ADR-0032's mentions of the old looks, describe what is removed; their status lines say so.

## Alternatives considered

- **Keep the old styles one setting away, as ADR-0038 did.** The owner's words are that they will get outdated fast while the console is built further. Each console feature would have to be built or refused three times.
- **Remove the looks and keep `windows` mode.** The owner named the widget windows as the old school style that came back unseen, and `windows` is what the fall back opened.
- **Migrate the saved rows to the console's.** There is nothing to migrate to: a position or a lock means nothing in the console. Leaving the rows unread is safer than deleting them.
- **Fall back to a minimal scene when the scene cannot start.** The scene is what failed; a second scene would be a second path to keep honest. The hub works without it, and says why.
