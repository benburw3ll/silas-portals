// A screen's home (#99): what hub.html shows on a paired browser or in the Mac app, in place of
// the hub's pages, which need admin and stay on the hub machine. The portals this screen can open,
// as tiles in the console's look: each its glyph, its name and its live line (the scene's line
// views, read under `plugin:*`, kept current by core.glanceChanged under `layout`), and each a
// link to the portal's page (widget/screen.tsx). Colour only for a state that wants the owner.
import { LineText } from '@silas/ui'
import { useSceneData, type Portal } from '../scene/data.ts'
import { GlyphIcon } from '../scene/glyphs.tsx'
import { portalHref } from '../widget/screen.tsx'
import styles from './ScreenHome.module.css'

/**
 * The portals a screen can open: every one that is on, in the console's saved order, then any
 * the order doesn't name (a screen without `layout` reads no order at all).
 */
export function screenPortals(portals: readonly Portal[], belt: readonly Portal[]): Portal[] {
  const on = portals.filter((p) => !p.state.off)
  const first = new Set(belt.map((p) => p.id))
  return [...belt, ...on.filter((p) => !first.has(p.id))]
}

/** A tile's line: the portal's value while ready, else its state word; tone only for trouble. */
const lineOf = (p: Portal) => p.value ?? p.state.word
const toneOf = (p: Portal) =>
  p.state.tone === 'bad' || p.state.tone === 'warn' ? p.state.tone : undefined

function Tile({ portal: p }: { portal: Portal }) {
  const line = lineOf(p)
  return (
    <li>
      <a className={styles.tile} href={portalHref(p.id)}>
        <span className={styles.glyph} aria-hidden="true">
          <GlyphIcon name={p.glyph} size={28} />
        </span>
        <span className={styles.text}>
          <span className={styles.name}>{p.name}</span>
          <span className={styles.line} data-tone={toneOf(p)}>
            {line === '' ? ' ' : <LineText text={line} />}
          </span>
        </span>
      </a>
    </li>
  )
}

export function ScreenHome() {
  const { portals, belt, list } = useSceneData()
  const shown = screenPortals(portals, belt)
  return (
    <div className={styles.page} data-wb-family="console">
      <div className={styles.column}>
        <header className={styles.head}>
          <h1 className={styles.brand}>
            <i aria-hidden="true" />
            Silas Portals
          </h1>
          <p className={styles.quiet}>Settings live on the hub.</p>
        </header>
        <main>
          {list === 'failed' && shown.length === 0 && (
            <p className={styles.empty} role="status">
              The hub isn&apos;t answering right now.
            </p>
          )}
          {list === 'ready' && shown.length === 0 && (
            <p className={styles.empty} role="status">
              No portal is on yet. Switch one on from the hub&apos;s Portals page.
            </p>
          )}
          {shown.length > 0 && (
            <ul className={styles.grid} aria-label="Portals">
              {shown.map((p) => (
                <Tile key={p.id} portal={p} />
              ))}
            </ul>
          )}
        </main>
      </div>
    </div>
  )
}
