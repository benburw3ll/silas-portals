// Hue on the shared timeline (#105, #1402, ADR-0086): a room or zone turning on or off, as a
// `room_on` or `room_off` moment by its id, written where hue.roomSwitched goes out: the poll's
// track(), and the two turn-offs that delete a room's on-since row themselves (onTooLong's Turn
// off, a room's own timer). Ids only: never a room's name.
//
// Hue keeps no history (hue_onsince holds only what is on now), so the moments are appended as
// they happen, never rewritten, and the backfill has nothing to rebuild: a room on when this
// shipped gets no back-dated `room_on`. hue_onsince survives a restart, so a room on across one
// writes nothing, and one that went off while core was down gets its `room_off` at the first poll
// that sees it off. Logs hold room ids, never a name.
import type { PluginContext } from '@silas/sdk'

/**
 * A room's switch on the timeline, beside its hue.roomSwitched. A failure never fails the poll or
 * the turn-off: it is logged with the room's id, and that moment is not kept.
 */
export async function roomMoment(
  ctx: PluginContext,
  roomId: string,
  on: boolean,
  at: string,
): Promise<void> {
  try {
    if (on) await ctx.timeline.event('room_on', { at, subject: roomId })
    else await ctx.timeline.event('room_off', { at, subject: roomId })
  } catch (err) {
    ctx.log.warn({ room: roomId, on, kind: (err as Error).name }, 'Hue timeline not written')
  }
}

/**
 * The timeline's backfill: nothing to rebuild, since Hue keeps no history, and nothing cleared,
 * so the moments written as they happened stay.
 */
export function backfill(ctx: PluginContext): Promise<void> {
  ctx.log.info({ days: 0 }, 'Hue timeline has no history to backfill')
  return Promise.resolve()
}
