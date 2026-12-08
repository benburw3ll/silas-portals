// Which way a check-in photo faces, and the one order photos are put in by it: front, back, side,
// then the rest as they came. Everything that shows, judges or compares a check-in's photos goes
// through inPlace(), so "photo 1" is the front wherever a front was sent. Pure: the labelling
// itself (one small AI call) is server/side-detect.ts.
import { PHOTO_SIDES, type PhotoSideT } from '../contract.ts'

/** A stored side, or null when there is none or it isn't one of PHOTO_SIDES. */
export const sideOf = (v: unknown): PhotoSideT | null =>
  typeof v === 'string' && (PHOTO_SIDES as readonly string[]).includes(v) ? (v as PhotoSideT) : null

/** The sides photos are placed and paired by: "other" was looked at, and is no view. */
export type View = Exclude<PhotoSideT, 'other'>

export const viewOf = (side: PhotoSideT | null | undefined): View | null =>
  side === 'front' || side === 'back' || side === 'side' ? side : null

const PLACE: Readonly<Record<View, number>> = { front: 0, back: 1, side: 2 }
const placeOf = (side: PhotoSideT | null): number => {
  const view = viewOf(side)
  return view === null ? 3 : PLACE[view]
}

/** Photos in place: front, back, side, then every other one, each group in the order it came. */
export const inPlace = <T extends { side: PhotoSideT | null }>(photos: readonly T[]): T[] =>
  [...photos].sort((a, b) => placeOf(a.side) - placeOf(b.side))

/** A photo's partner in an earlier check-in, and whether it is a real match or a stand-in. */
export interface Partner {
  /** The partner's place in `before`. */
  index: number
  /** False when it stands in: the earlier check-in has no photo in the same place or count. */
  exact: boolean
}

/** A photo as partnerOf sees it: its side, and where it came in its check-in (its place when not given). */
export interface Paired {
  side: PhotoSideT | null
  at?: number
}

/**
 * The photo of `before` that photo `p` of `after` goes beside (both in place). A photo with a view
 * takes the earlier check-in's photo of the same view: its first front beside the first front, a
 * second beside the second, or the first again when there is only one. Without one of that view
 * (or without a view of its own) it goes, as before labels, beside the photo that came in the same
 * place in its check-in, or the first that came: by arrival on both sides, so one check-in with
 * labels and one without still line up as they always did. A photo with a view only ever goes
 * beside one of the same view or one with none: a back never goes beside a front, and there is no
 * partner when that is all the earlier check-in has.
 */
export function partnerOf(
  after: readonly Paired[],
  before: readonly Paired[],
  p: number,
): Partner | null {
  const photo = after[p]
  if (photo === undefined || before.length === 0) return null
  const view = viewOf(photo.side)
  if (view !== null) {
    const nth = after.slice(0, p).filter((a) => viewOf(a.side) === view).length
    const same = before.flatMap((b, i) => (viewOf(b.side) === view ? [i] : []))
    const match = same[nth]
    if (match !== undefined) return { index: match, exact: true }
    const first = same[0]
    if (first !== undefined) return { index: first, exact: false }
  }
  const open = before.flatMap((b, index) =>
    view === null || viewOf(b.side) === null ? [{ index, at: b.at ?? index }] : [],
  )
  const [earliest] = [...open].sort((a, b) => a.at - b.at)
  if (earliest === undefined) return null
  const came = open.find((o) => o.at === (photo.at ?? p))
  return came === undefined
    ? { index: earliest.index, exact: false }
    : { index: came.index, exact: true }
}
