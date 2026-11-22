// Product pictures: a 40 px square with rounded corners, from the copy the portal keeps
// (amazon.picture), or a plain placeholder. Nothing is ever loaded from Amazon itself.
import { useQuery } from '@silas/sdk/react'
import type { CSSProperties } from 'react'
import { picture } from '../contract.ts'
import { muted } from './shared.tsx'

const SIZE = 40

const box: CSSProperties = {
  width: SIZE,
  height: SIZE,
  flex: `0 0 ${String(SIZE)}px`,
  borderRadius: 8,
  objectFit: 'contain',
  background: 'var(--wb-control-bg)',
  border: '1px solid var(--wb-control-border)',
  display: 'block',
}

/** One product's picture, or the placeholder while there is none. */
export function Picture({ id }: { id: string | null }) {
  const found = useQuery(picture, { id: id ?? '' }, { enabled: id !== null })
  const data = found.data
  if (data === undefined) return <span style={box} aria-hidden data-testid="picture-empty" />
  return <img src={`data:${data.type};base64,${data.data}`} alt="" style={box} />
}

/** Up to three pictures of an order's products, and "+2" for the rest. */
export function Pictures({ items }: { items: readonly { asin: string; image: string | null }[] }) {
  const shown = items.slice(0, 3)
  const rest = items.length - shown.length
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4, flex: '0 0 auto' }}>
      {shown.map((it) => (
        <Picture key={it.asin} id={it.image} />
      ))}
      {rest > 0 && <span style={muted}>+{rest}</span>}
    </span>
  )
}
