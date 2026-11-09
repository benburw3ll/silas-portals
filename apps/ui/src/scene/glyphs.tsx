// The orbs' glyphs (#390): the art's one-colour silhouettes (#394, @silas/ui's art), 48 px on the
// orbs and the simplified drawing for the collection's smaller tiles. An unknown name draws
// `generic`.
import { OrbGlyph } from '@silas/ui'

/** The glyph `name` at `size` px, decorative: the orb or tile carries the portal's name. */
export function GlyphIcon({ name, size = 48 }: { name: string; size?: number }) {
  return <OrbGlyph name={name} size={size} />
}
