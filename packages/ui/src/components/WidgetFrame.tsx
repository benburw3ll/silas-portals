import { createContext, useContext, type PointerEvent, type ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Family, Tone } from '../tokens.ts'
import styles from './WidgetFrame.module.css'

/**
 * A widget's one-line view (#295, docs/design/v1-screens.md "The compact line"): one value and a
 * short state text, with the dot's tone. Nothing draws it since the fold went (#793, ADR-0039:
 * the console shows every body whole); the `line` glance is the SDK's, built from the server's
 * daily line.
 */
export interface CompactLine {
  /** One value in the number font, such as "82%"; "--" when there is no data. */
  value?: ReactNode
  /** A short state text in muted type, such as "Quiet". */
  state?: ReactNode
  /** The dot's tone for the portal's state; neutral when left out. */
  tone?: Tone
}

// The words every portal's compact line uses for these states, so they never disagree: one copy in
// the SDK, which core's free glance line reads too (#388).
export { COMPACT_STATE_TEXT, COMPACT_STATE_TONE } from '@silas/sdk'

export interface WidgetFrameProps {
  family: Family
  title: string
  /** A status line under the title, such as "Plan resets in 3 h". */
  subtitle?: ReactNode
  /** The right of the header: a StaleBadge, buttons. */
  actions?: ReactNode
  /**
   * The widget's one-line view (#295). Unread: the frame draws the body whole whatever it says
   * (ADR-0039), and the fold that showed it is gone (#793). It stays so the plugins that pass it
   * compile, until it and their `compactLine()` helpers go together.
   */
  compact?: CompactLine
  /** Content width in pixels; the frame adds its padding and shadow room. */
  width?: number
  /** Shows a close control in the header (the scene's focus view, #392). */
  onClose?: () => void
  /**
   * In the grown console (ADR-0069), where `useWidgetPage().page` is true: `wide` marks a body that
   * lays itself out for the room. Read `useWidgetPage().page` to lay it out.
   */
  page?: 'wide' | undefined
  className?: string
  children: ReactNode
}

/**
 * A close for every frame under it: the scene's focus view gives it (#392), so each widget's
 * frame shows the control without the widget passing `onClose`.
 */
export const WidgetCloseContext = createContext<(() => void) | null>(null)

/**
 * Where the scene's focus view is (#468, ADR-0069): `page` while the console is grown round the
 * body, which lays out wide. The focus view supplies the moves, and the frame draws one control,
 * pressed while `page`: `popOut` ("Expand") off it, `popIn` (its `back` words, such as "Shrink",
 * else "Back") on it. With no move to make, it draws none: the focus view leaves `popOut` out
 * where growing would not change the console's shape. A plain body supplies neither.
 */
export interface WidgetPage {
  page: boolean
  popOut?: () => void
  popIn?: () => void
  /** The way back's words on the page, such as "Shrink" (ADR-0069); else "Back". */
  back?: string
}

export const WidgetPageContext = createContext<WidgetPage>({ page: false })

/**
 * The "Keep open" control (#700, docs/design/desktop-console.md section 9): the page that shows
 * a body in the console's pane supplies it (not pressed), and a body kept open beside the console
 * (pressed, to let it go). Its own glyph, never the lock's pin; none anywhere else.
 */
export interface WidgetKeep {
  kept: boolean
  onToggle: () => void
  /** A kept body's lock (ADR-0046), beside "Let go": a kept body supplies it, nothing else. */
  lock?: WidgetKeepLock | undefined
}

/**
 * The lock on a body kept open on the desktop (ADR-0046). Locked (the start), the window stays
 * where it is. Unlocked, a press on the header outside its controls drags the window, and "Put
 * back" returns it to the shell's own place; locking it again saves where it is.
 */
export interface WidgetKeepLock {
  locked: boolean
  onToggle: () => void
  /** A primary press on the header outside its controls, while unlocked. */
  onDrag: () => void
  /** "Put back", shown while unlocked. */
  onPutBack: () => void
}

export const WidgetKeepContext = createContext<WidgetKeep | null>(null)

/**
 * Opens another portal's body in the console (ADR-0068 decision 7), as a press on its row would:
 * a portal under another as a tab (`tabOf`) opens on its tab. The scene's focus view supplies it;
 * null where nothing shows the body in the console's world.
 */
export const WidgetOpenContext = createContext<((portal: string) => void) | null>(null)

/** The way a body opens another portal's body, such as a chip naming it; null with none. */
export const useOpenPortal = (): ((portal: string) => void) | null => useContext(WidgetOpenContext)

/** A padlock, closed or open (ADR-0046): the kept body's lock. Its own glyph, not the old pin. */
function PadlockGlyph({ open = false, size = 12 }: { open?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect
        x="2.5"
        y="5.5"
        width="7"
        height="5"
        rx="1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d={open ? 'M8 5.5V3a2 2 0 0 0-4 0v0.5' : 'M4 5.5V4a2 2 0 0 1 4 0v1.5'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** A press the header leaves to its control: a button, a link or a field. */
const onControl = (target: EventTarget) =>
  target instanceof Element &&
  target.closest('button, a, input, select, textarea, label, [contenteditable="true"]') !== null

/** The kept mark (#700): a small window resting on a line. Its own glyph, not the lock's pin. */
export function KeepGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect
        x="2.5"
        y="1.5"
        width="7"
        height="6.5"
        rx="1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M1 10.5h10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/** Whether this body is on the portal's page, and the moves the frame's controls make. */
export function useWidgetPage(): WidgetPage {
  return useContext(WidgetPageContext)
}

/**
 * A family set by the page that shows a body (O22, #693): the console pane wraps a body in
 * `<WidgetFamilyOverride value="console">` and every frame under it takes that family, whatever
 * its plugin passes. No override (the default) leaves each frame's own `family`.
 */
const WidgetFamilyContext = createContext<Family | null>(null)
export const WidgetFamilyOverride = WidgetFamilyContext.Provider

/** The family a frame shows: the page's override when one is set, else the frame's own. */
export function useWidgetFamily(family: Family): Family {
  return useContext(WidgetFamilyContext) ?? family
}

/**
 * A widget's body: the family's surface and a header with title and status, and no window chrome
 * (no pin, no drag and no compact fold, ADR-0039; only a body kept open on the desktop has a lock
 * that lets its header move its window, ADR-0046). Every component inside picks up the family's
 * tokens from here.
 */
export function WidgetFrame({
  family,
  title,
  subtitle,
  actions,
  width,
  onClose,
  page,
  className,
  children,
}: WidgetFrameProps) {
  const shown = useWidgetFamily(family)
  const given = useContext(WidgetCloseContext)
  const close = onClose ?? given
  const onPage = useWidgetPage()
  const keep = useContext(WidgetKeepContext)
  // The focus view's move (ADR-0069): Expand, or pressed, its way back, when it supplies one.
  const moveTo = onPage.page ? onPage.popIn : onPage.popOut
  const move =
    moveTo === undefined
      ? undefined
      : { label: onPage.page ? (onPage.back ?? 'Back') : 'Expand', onClick: moveTo }
  // A kept body's lock (ADR-0046): unlocked, the header is its window's handle.
  const lock = keep?.lock
  const movable = lock !== undefined && !lock.locked
  const grab = (e: PointerEvent<HTMLElement>) => {
    if (!movable || e.button !== 0 || !e.isPrimary || onControl(e.target)) return
    lock.onDrag()
  }
  return (
    <div data-wb-family={shown} data-wb-page={page} className={cx(styles.frame, className)}>
      <section className={styles.window} aria-label={title}>
        {/* The width is the content's, as in v0.1, so padding never squeezes the layout. */}
        <div style={width === undefined ? undefined : { width }}>
          <header
            className={cx(styles.header, movable && styles.unlocked)}
            onPointerDown={movable ? grab : undefined}
          >
            <div className={styles.titles}>
              <h1 className={styles.title}>{title}</h1>
              {subtitle !== undefined && <p className={styles.subtitle}>{subtitle}</p>}
            </div>
            {actions !== undefined && <div className={styles.actions}>{actions}</div>}
            {movable && (
              <button type="button" className={styles.putBack} onClick={lock.onPutBack}>
                Put back
              </button>
            )}
            {lock !== undefined && (
              <button
                type="button"
                className={cx(styles.close, styles.lock)}
                aria-pressed={!lock.locked}
                aria-label={lock.locked ? 'Unlock to move' : 'Lock in place'}
                title={lock.locked ? 'Unlock to move' : 'Lock in place'}
                onClick={lock.onToggle}
              >
                <PadlockGlyph open={!lock.locked} />
              </button>
            )}
            {keep !== null && (
              <button
                type="button"
                className={cx(styles.close, styles.keep)}
                aria-pressed={keep.kept}
                aria-label={keep.kept ? 'Let go' : 'Keep open'}
                title={keep.kept ? 'Let go' : 'Keep open'}
                onClick={keep.onToggle}
              >
                <KeepGlyph />
              </button>
            )}
            {move !== undefined && (
              <button
                type="button"
                className={cx(styles.close, styles.move)}
                aria-pressed={onPage.page}
                aria-label={move.label}
                title={move.label}
                onClick={move.onClick}
              >
                <span aria-hidden>⤢</span>
              </button>
            )}
            {close !== null && (
              <button
                type="button"
                className={styles.close}
                aria-label={`Close ${title}`}
                title="Close"
                onClick={close}
              >
                ×
              </button>
            )}
          </header>
          {children}
        </div>
      </section>
    </div>
  )
}
