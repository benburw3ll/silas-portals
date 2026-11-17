// The tower door's place with no shell (dev in a browser, the e2e): the shell's rule (layout.rs,
// `place_door`, from the prototype's `placeDoor`) cut down to what the page draws, so the page
// shows the door as the shell would place it on a window of this size. The shell's own rects win
// whenever it sends them.
import type { DoorRects } from './rects.ts'
import type { Rect, Rects } from './Scene.tsx'

const PAD = 24
/** The door at full size, in its own px: its art and furniture are authored at this size. */
export const DOOR = { width: 760, height: 1000 }
const BAND = 0.2
const ORB = 72
const PITCH = 136
const PLATE = { width: 128, height: 48 }
const TIER = { rail: 14, gap: 6, foot: 8 }
export const TIER_HEIGHT = TIER.rail + ORB + TIER.gap + PLATE.height + TIER.foot
const END = 16
const LIP = 16
/** The glance slots, as the classic fallback places them: three, top right. */
const SLOT = { width: 320, height: 140, gap: 12 }

/** Sockets per tier: one row while it fits the width, else even rows. */
function tiersOf(width: number, sockets: number): number[] {
  const perTier = Math.max(1, Math.floor((width - 2 * PAD - 2 * END) / PITCH))
  const rows = Math.max(1, Math.ceil(sockets / perTier))
  const each = Math.ceil(sockets / rows)
  return Array.from({ length: rows }, (_, i) => Math.min(each, sockets - i * each))
}

/** The door at the bottom left of a `width` by `height` window, its shelf holding `sockets`. */
export function doorRects(width: number, height: number, orbs: number, sockets: number): Rects {
  const count = Math.max(orbs, sockets, 1)
  const slots = [0, 1, 2].map((i) => ({
    x: width - PAD - SLOT.width,
    y: PAD + i * (SLOT.height + SLOT.gap),
    ...SLOT,
  }))
  const tiers = tiersOf(width, count)
  const shelfHeight = tiers.length * TIER_HEIGHT
  const shelfTop = height - PAD - shelfHeight
  const scale = Math.max(
    0.3,
    Math.min(1, (shelfTop - PAD) / DOOR.height, (width - 2 * PAD - 2 * LIP) / DOOR.width),
  )
  const k = (n: number) => n * scale
  const shelf: Rect = {
    x: PAD,
    y: shelfTop,
    width: Math.max(2 * END + Math.max(...tiers) * PITCH, k(DOOR.width) + 2 * LIP),
    height: shelfHeight,
  }
  const gate: Rect = {
    x: shelf.x + LIP,
    y: shelf.y - k(DOOR.height),
    width: k(DOOR.width),
    height: k(DOOR.height),
  }
  const at = (x: number, y: number, w: number, h: number): Rect => ({
    x: gate.x + k(x),
    y: gate.y + k(y),
    width: k(w),
    height: k(h),
  })
  const band = (BAND * gate.width) / 2
  const spring = gate.y + gate.width / 2
  const sockets_: Rect[] = []
  const plates: Rect[] = []
  tiers.forEach((n, row) => {
    const y = shelf.y + row * TIER_HEIGHT
    for (let i = 0; i < n; i++) {
      const cx = shelf.x + END + PITCH * (i + 0.5)
      sockets_.push({ x: cx - ORB / 2, y: y + TIER.rail, width: ORB, height: ORB })
      plates.push({
        x: cx - PLATE.width / 2,
        y: y + TIER.rail + ORB + TIER.gap,
        ...PLATE,
      })
    }
  })
  const door: DoorRects = {
    scale,
    crown: { x: gate.x, y: gate.y, width: gate.width, height: gate.width },
    opening: {
      x: gate.x + band,
      y: spring,
      width: gate.width - 2 * band,
      height: gate.y + gate.height - spring,
    },
    board: at(160, 196, 440, 270),
    body: at(88, 380, 584, 544),
    controls: { hub: at(92, 936, 280, 52), all: at(388, 936, 280, 52) },
    shelf,
    tiers,
    sockets: sockets_,
  }
  const collectionWidth = Math.max(0, Math.min(720, width - shelf.x - shelf.width - 2 * PAD))
  return {
    style: 'door',
    door,
    gate,
    entered: gate,
    orbs: sockets_.slice(0, orbs),
    labels: plates.slice(0, orbs),
    slots,
    focusOpen: null,
    hubOpen: false,
    // With no shell nothing is clipped: the panel beside the door, as the hub screen goes.
    collection: {
      x: gate.x + gate.width + 2 * PAD,
      y: Math.max(PAD, gate.y),
      width: collectionWidth,
      height: Math.max(0, Math.min(644, shelf.y - PAD - Math.max(PAD, gate.y))),
    },
  }
}
