// The orbs' glyphs (#390): one plain one-colour silhouette for each of the manifest's ten
// (GLYPHS in @silas/sdk), drawn in currentColor on a 24-unit grid. Placeholders: the art issue
// (#394) re-authors them. An unknown name draws `generic`.
import type { Glyph } from '@silas/sdk'
import type { ReactNode } from 'react'

const PATHS: Record<Glyph, ReactNode> = {
  lamp: (
    <>
      <path d="M8 4h8l3 8H5z" />
      <path d="M12 12v7M8 20h8" />
    </>
  ),
  door: (
    <>
      <path d="M6 21V3h12v18M4 21h16" />
      <circle cx="15" cy="12" r="1" />
    </>
  ),
  dish: (
    <>
      <path d="M3 13h18a9 6 0 0 1-18 0z" />
      <path d="M12 7v3M9 8v2M15 8v2" />
    </>
  ),
  scale: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 10a4 3 0 0 1 8 0M12 10l2-2" />
    </>
  ),
  band: (
    <>
      <rect x="8" y="2" width="8" height="20" rx="3" />
      <rect x="7" y="8" width="10" height="8" rx="2" />
    </>
  ),
  frame: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="1" />
      <path d="M7 17l3-4 2 2 3-4 2 6z" />
    </>
  ),
  chain: (
    <>
      <rect x="2" y="9" width="10" height="6" rx="3" />
      <rect x="12" y="9" width="10" height="6" rx="3" />
    </>
  ),
  jar: (
    <>
      <path d="M8 3h8v3H8zM7 6h10l1 3v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9z" />
      <path d="M9 13h6" />
    </>
  ),
  hourglass: <path d="M6 3h12M6 21h12M7 3c0 6 10 6 10 9s-10 3-10 9M17 3c0 6-10 6-10 9s10 3 10 9" />,
  generic: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
}

/** The glyph `name` at `size` px, decorative: the orb or tile carries the portal's name. */
export function GlyphIcon({ name, size = 48 }: { name: string; size?: number }) {
  const paths = Object.hasOwn(PATHS, name) ? PATHS[name as Glyph] : PATHS.generic
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-glyph={Object.hasOwn(PATHS, name) ? name : 'generic'}
    >
      {paths}
    </svg>
  )
}
