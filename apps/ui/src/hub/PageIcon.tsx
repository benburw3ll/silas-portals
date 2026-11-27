// The rail's page glyphs (docs/design/v1-screens.md, section 7): line drawings in the text colour,
// drawn on a 24 unit grid, decorative (each link has its name).
import type { ReactNode } from 'react'
import type { PageId } from './route.ts'

const ICONS: Record<PageId, ReactNode> = {
  portals: (
    <>
      <circle cx="7" cy="7" r="3.2" />
      <circle cx="17" cy="7" r="3.2" />
      <circle cx="7" cy="17" r="3.2" />
      <circle cx="17" cy="17" r="3.2" />
    </>
  ),
  alerts: (
    <>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2.5h-15Z" />
      <path d="M12 3v2M10.3 20.5a2 2 0 0 0 3.4 0" />
    </>
  ),
  desktop: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M9 20h6M12 16.5V20" />
    </>
  ),
  automations: <path d="M13.5 2.5 5 13.5h6l-1.5 8L19 10h-6l.5-7.5Z" />,
  silas: (
    <>
      <path d="M5 10 3 3.5l5.5 3.2M19 10l2-6.5-5.5 3.2" />
      <path d="M5 11a7 7 0 0 1 14 0c0 5-3.5 9-7 9s-7-4-7-9Z" />
      <path d="M8.5 12.5 11 14M15.5 12.5 13 14" />
    </>
  ),
  memory: (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="1.5" />
      <path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
    </>
  ),
  usage: <path d="M4 20V11M9.5 20V4M15 20v-7M20.5 20V8" />,
  settings: (
    <>
      <path d="M3 7h10M17 7h4M3 17h4M11 17h10" />
      <circle cx="15" cy="7" r="2.2" />
      <circle cx="9" cy="17" r="2.2" />
    </>
  ),
  system: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
      <path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3" />
    </>
  ),
  gallery: (
    <>
      <path d="M12 3 21 12 12 21 3 12Z" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
}

/** A page's glyph, 20 px, in the link's colour. */
export function PageIcon({ page }: { page: PageId }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[page]}
    </svg>
  )
}
