// Two small glyphs drawn as SVG, so no font turns them into emoji: a tick and a play triangle.

export function CheckGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden style={{ display: 'block' }}>
      <path
        d="M2.5 6.3 5 8.7l4.6-5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PlayGlyph({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden style={{ display: 'block' }}>
      <path d="M2.5 1.5v7l6-3.5z" fill="currentColor" />
    </svg>
  )
}
