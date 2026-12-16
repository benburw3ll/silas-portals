// The orb glyphs (#394, docs/design/desktop-scene.md section 11): one silhouette for each of the
// manifest's names (GLYPHS in @silas/sdk), re-authored from the designer's 48 px study of
// 2026-11-08; `bulb` (#491) is drawn in the lamp's style, and so are the eight of 2026-11-26
// (`monitor` to `house`) and `banknote`, so no two portals share one. One colour (currentColor), no status
// colour, main marks 3.5 to 5 px on the 48 grid.
// Any use under 40 px draws the separate simplified 24 grid drawing, never a shrink.
import type { Glyph } from '@silas/sdk'
import type { ReactNode } from 'react'

const F = { fill: 'currentColor' } as const
const S = (w: number) =>
  ({
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: w,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  }) as const

/** The 48 grid drawings, for the orbs and anything 40 px or larger. */
const FULL: Record<Glyph, ReactNode> = {
  lamp: (
    <g {...F}>
      <path d="M17 10h14l6 15H11z" />
      <rect x="22" y="25" width="4" height="10" rx="1" />
      <path d="M17 35h14l3 5H14z" />
    </g>
  ),
  bulb: (
    <g {...F}>
      <path d="M24 5A14 14 0 0 0 16 30.5V33h16v-2.5A14 14 0 0 0 24 5z" />
      <rect x="17" y="35" width="14" height="3.5" rx="1.75" />
      <rect x="19" y="40" width="10" height="3.5" rx="1.75" />
    </g>
  ),
  door: (
    <>
      <rect x="13" y="5" width="22" height="38" rx="7" {...S(3.5)} />
      <circle cx="24" cy="19" r="7" {...F} />
      <circle cx="24" cy="34" r="3.3" {...F} />
    </>
  ),
  dish: (
    <g {...F}>
      <circle cx="24" cy="11" r="3" />
      <path d="M8 31c0-9 7-16 16-16s16 7 16 16z" />
      <rect x="6" y="34" width="36" height="5" rx="2.5" />
    </g>
  ),
  scale: (
    <>
      <rect x="9" y="7" width="30" height="35" rx="7" {...S(4)} />
      <path d="M17 20a7 7 0 0 1 14 0M17 32h14" {...S(4)} />
      <path d="m24 15 4 7" {...S(3.5)} />
    </>
  ),
  band: (
    <>
      <rect x="13" y="4" width="22" height="40" rx="9" {...S(4)} />
      <path d="M15 24h5l3-7 4 14 3-7h4" {...S(3.5)} />
    </>
  ),
  frame: (
    <>
      <path d="M10 5h28v38H10z" {...S(3.5)} />
      <circle cx="24" cy="17" r="5" {...F} />
      <path d="M14 38c0-7 4-12 10-12s10 5 10 12z" {...F} />
    </>
  ),
  chain: (
    <>
      <path d="M20 18 17 15a7 7 0 0 0-10 10l7 7a7 7 0 0 0 10 0l3-3" {...S(5)} />
      <path d="m28 30 3 3a7 7 0 0 0 10-10l-7-7a7 7 0 0 0-10 0l-3 3" {...S(5)} />
      <path d="m18 7 3 5m13 24 3 5" {...S(3.5)} />
    </>
  ),
  jar: (
    <>
      <path d="M13 10h22M15 15h18v23a4 4 0 0 1-4 4H19a4 4 0 0 1-4-4z" {...S(3.5)} />
      <path d="m24 20 2 5 5 .3-4 3.3 1.4 5.2-4.4-2.8-4.4 2.8 1.4-5.2-4-3.3 5-.3z" {...F} />
    </>
  ),
  hourglass: (
    <g {...F}>
      <rect x="10" y="5" width="28" height="4" rx="2" />
      <rect x="10" y="39" width="28" height="4" rx="2" />
      <path d="M15 11h18c0 6-4 9-7 12 3 3 7 6 7 14H15c0-8 4-11 7-14-3-3-7-6-7-12z" />
    </g>
  ),
  monitor: (
    <>
      <rect x="5" y="7" width="38" height="25" rx="4" {...S(4)} />
      <g {...F}>
        <path d="M21 32h6l1.5 6h-9z" />
        <rect x="13" y="38" width="22" height="4" rx="2" />
      </g>
    </>
  ),
  speaker: (
    <>
      <g {...F}>
        <path d="M5.9 32A14 14 0 1 1 30.1 32z" />
        <path d="M8.2 35h19.6A14 14 0 0 1 8.2 35z" />
      </g>
      <path d="M32.6 12.8a19 19 0 0 1 0 24.4M39.3 10.1a26 26 0 0 1 0 29.8" {...S(4)} />
    </>
  ),
  branch: (
    <>
      <g {...F}>
        <circle cx="15" cy="10" r="5" />
        <circle cx="15" cy="38" r="5" />
        <circle cx="33" cy="14" r="5" />
      </g>
      <path d="M15 15v18M33 19c0 9-18 6-18 14" {...S(4)} />
    </>
  ),
  people: (
    <g {...F}>
      <circle cx="18" cy="15" r="6.5" />
      <path d="M5 40c0-8.3 5.8-14 13-14s13 5.7 13 14z" />
      <circle cx="32" cy="13" r="5" />
      <path d="M26.6 23.6c1.6-1 3.4-1.6 5.4-1.6 6.1 0 11 4.9 11 11v2h-9.7c-.6-4.6-3.2-8.7-6.7-11.4z" />
    </g>
  ),
  parcel: (
    <>
      <path d="M24 5 41 14v20L24 43 7 34V14z" {...S(4)} />
      <path d="m7 14 17 9 17-9M24 23v20M15.5 9.5l17 9" {...S(4)} />
    </>
  ),
  tag: (
    <>
      <path d="M7 7h16l18 18-16 16L7 23z" {...S(4)} />
      <circle cx="15" cy="15" r="3.5" {...F} />
    </>
  ),
  figure: (
    <g {...F}>
      <circle cx="24" cy="9.5" r="5" />
      <path d="M13 18.5h22a6 6 0 0 1 5.8 7.5L32 41.5a2.5 2.5 0 0 1-2.4 2H18.4a2.5 2.5 0 0 1-2.4-2L7.2 26A6 6 0 0 1 13 18.5z" />
    </g>
  ),
  house: (
    <>
      <path d="M7 20 24 6l17 14v20a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2z" {...S(4)} />
      <rect x="19.5" y="28" width="9" height="14" rx="1.5" {...F} />
    </>
  ),
  banknote: (
    <>
      <rect x="4" y="12" width="40" height="24" rx="4" {...S(4)} />
      <circle cx="24" cy="24" r="5.5" {...F} />
      <circle cx="12.5" cy="24" r="2" {...F} />
      <circle cx="35.5" cy="24" r="2" {...F} />
    </>
  ),
  generic: (
    <>
      <circle cx="24" cy="24" r="18" {...S(4)} />
      <path d="M24 12 27 21 36 24 27 27 24 36 21 27 12 24 21 21z" {...F} />
    </>
  ),
}

/** The simplified 24 grid drawings: thin details dropped (the dish's knob, the chain's break
 * marks, the scale's needle, the star's points, the speaker's ring and outer arc, the parcel's
 * tape, the banknote's corner marks), marks 2 to 2.5 units. */
const SMALL: Record<Glyph, ReactNode> = {
  lamp: (
    <g {...F}>
      <path d="M8 4h8l4 9H4z" />
      <path d="M11 13h2v5h-2zM7 18h10l1.5 3h-13z" />
    </g>
  ),
  bulb: (
    <g {...F}>
      <path d="M12 2A7.5 7.5 0 0 0 7.5 15.5V17h9v-1.5A7.5 7.5 0 0 0 12 2z" />
      <rect x="8.5" y="18.5" width="7" height="3" rx="1.5" />
    </g>
  ),
  door: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="4" {...S(2)} />
      <circle cx="12" cy="9.5" r="3.5" {...F} />
    </>
  ),
  dish: (
    <g {...F}>
      <path d="M3 16c0-5 4-9 9-9s9 4 9 9z" />
      <rect x="2" y="17.5" width="20" height="3" rx="1.5" />
    </g>
  ),
  scale: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="4" {...S(2)} />
      <path d="M8 10a4 4 0 0 1 8 0" {...S(2)} />
    </>
  ),
  band: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="5" {...S(2)} />
      <path d="M8 12h2.5l1.5-3 2 6 1.5-3H16" {...S(2)} />
    </>
  ),
  frame: (
    <>
      <rect x="4" y="2" width="16" height="20" {...S(2)} />
      <circle cx="12" cy="9" r="3" {...F} />
      <path d="M7 19c0-4 2-6 5-6s5 2 5 6z" {...F} />
    </>
  ),
  chain: (
    <>
      <path d="M10 9 8.5 7.5a3.5 3.5 0 0 0-5 5l3.5 3.5a3.5 3.5 0 0 0 5 0" {...S(2.5)} />
      <path d="m14 15 1.5 1.5a3.5 3.5 0 0 0 5-5L17 8a3.5 3.5 0 0 0-5 0" {...S(2.5)} />
    </>
  ),
  jar: (
    <>
      <path d="M6 4h12M7 7h10v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2z" {...S(2)} />
      <circle cx="12" cy="14" r="2.5" {...F} />
    </>
  ),
  hourglass: (
    <g {...F}>
      <rect x="4" y="2" width="16" height="2.5" rx="1.25" />
      <rect x="4" y="19.5" width="16" height="2.5" rx="1.25" />
      <path d="M7 5.5h10c0 3-2 5-4 6.5 2 1.5 4 3.5 4 6.5H7c0-3 2-5 4-6.5-2-1.5-4-3.5-4-6.5z" />
    </g>
  ),
  monitor: (
    <>
      <rect x="2.5" y="3.5" width="19" height="13" rx="2" {...S(2)} />
      <g {...F}>
        <path d="M10.5 16.5h3l.5 3h-4z" />
        <rect x="6.5" y="19.5" width="11" height="2.5" rx="1.25" />
      </g>
    </>
  ),
  speaker: (
    <>
      <path d="M3.4 17.5A7.5 7.5 0 1 1 14.6 17.5z" {...F} />
      <path d="M17.7 5.7a11 11 0 0 1 0 13.6" {...S(2)} />
    </>
  ),
  branch: (
    <>
      <g {...F}>
        <circle cx="7.5" cy="5" r="2.75" />
        <circle cx="7.5" cy="19" r="2.75" />
        <circle cx="16.5" cy="7" r="2.75" />
      </g>
      <path d="M7.5 7.5v9M16.5 9.5c0 4.5-9 3-9 7" {...S(2)} />
    </>
  ),
  people: (
    <g {...F}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 21c0-4.2 2.9-7 6.5-7s6.5 2.8 6.5 7z" />
      <circle cx="17" cy="7" r="2.5" />
      <path d="M13.6 12.6c.8-.4 1.6-.6 2.4-.6 3.3 0 5.5 2.6 5.5 6v1h-4.1c-.3-2.6-1.6-4.7-3.8-6.4z" />
    </g>
  ),
  parcel: (
    <>
      <path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z" {...S(2)} />
      <path d="M3.5 7 12 11.5 20.5 7M12 11.5v10" {...S(2)} />
    </>
  ),
  tag: (
    <>
      <path d="M3.5 3.5h8l9 9-8 8-9-9z" {...S(2)} />
      <circle cx="7.6" cy="7.6" r="1.6" {...F} />
    </>
  ),
  figure: (
    <g {...F}>
      <circle cx="12" cy="4.75" r="2.75" />
      <path d="M6.5 9.5h11a3 3 0 0 1 2.9 3.8l-4.3 7.2a1.5 1.5 0 0 1-1.4 1H9.3a1.5 1.5 0 0 1-1.4-1l-4.3-7.2a3 3 0 0 1 2.9-3.8z" />
    </g>
  ),
  house: (
    <>
      <path d="M4 10.5 12 3.5l8 7V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" {...S(2)} />
      <rect x="10" y="14.5" width="4" height="6.5" {...F} />
    </>
  ),
  banknote: (
    <>
      <rect x="2" y="5.5" width="20" height="13" rx="2" {...S(2)} />
      <circle cx="12" cy="12" r="3" {...F} />
    </>
  ),
  generic: (
    <>
      <circle cx="12" cy="12" r="9" {...S(2)} />
      <circle cx="12" cy="12" r="3" {...F} />
    </>
  ),
}

/** Below this size the simplified drawing is used. */
export const GLYPH_SMALL_BELOW = 40

const known = (name: string): Glyph => (Object.hasOwn(FULL, name) ? (name as Glyph) : 'generic')

/** The glyph `name` at `size` px, decorative (the orb or tile carries the portal's name). An
 * unknown name draws `generic`. */
export function OrbGlyph({ name, size = 48 }: { name: string; size?: number }) {
  const glyph = known(name)
  const small = size < GLYPH_SMALL_BELOW
  return (
    <svg
      viewBox={small ? '0 0 24 24' : '0 0 48 48'}
      width={size}
      height={size}
      aria-hidden="true"
      data-glyph={glyph}
      data-drawing={small ? 'small' : 'full'}
    >
      {small ? SMALL[glyph] : FULL[glyph]}
    </svg>
  )
}
