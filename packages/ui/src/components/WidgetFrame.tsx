import { createContext, useContext, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Family, Tone } from '../tokens.ts'
import { LockPin } from './LockPin.tsx'
import { WidgetChromeContext, WidgetCompactContext } from './WidgetChrome.tsx'
import styles from './WidgetFrame.module.css'

/**
 * A widget's one-line view (#295, docs/design/v1-screens.md "The compact line"): the frame adds
 * the tone dot and the title; the widget gives one value and a short state text.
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
  /** Shows the pin. Widgets leave it out: in the app, the window's lock fills it in. */
  lock?: { locked: boolean; onToggle: () => void }
  /** The widget's one-line view; declaring it makes the widget compact by default (#295). */
  compact?: CompactLine
  /** Content width in pixels; the frame adds its padding and shadow room. */
  width?: number
  /** Shows a close control in the header (the scene's focus view, #392). */
  onClose?: () => void
  /**
   * On the portal's page (#468): `wide` gives the body the page's full width; left out, the body
   * sits in a centred column at most 720 px wide. Read `useWidgetPage().page` to lay it out.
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
 * Where the scene's focus view is (#468): `page` while the body is popped out onto the hub
 * screen as the portal's page. The focus view supplies the two moves, and the frame draws a
 * control for the one that applies: `popOut` ("Open the full page") in the ring or the stage,
 * `popIn` ("Back to the ring") on the page. Window mode and the compact widget supply neither.
 */
export interface WidgetPage {
  page: boolean
  popOut?: () => void
  popIn?: () => void
  /** The way back's words on the page, such as "Back to the console" (#699); else the ring's. */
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
}

export const WidgetKeepContext = createContext<WidgetKeep | null>(null)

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

/** Controls inside the header keep their clicks; a drag starts anywhere else on it. */
const INTERACTIVE = 'button, a, input, select, textarea, [role="button"], [role="switch"]'

/**
 * A widget's window: the family's surface, a header with title and status, and the pin. Every
 * component inside picks up the family's tokens from here. In the app, an unlocked widget drags
 * by its header, and in edit mode a widget drags from anywhere and its content rests. A compact
 * widget's header is its one line, the same element whether the body shows or not, so nothing
 * under the mouse moves when it expands.
 */
export function WidgetFrame({
  family,
  title,
  subtitle,
  actions,
  lock,
  compact,
  width,
  onClose,
  page,
  className,
  children,
}: WidgetFrameProps) {
  const shown = useWidgetFamily(family)
  const chrome = useContext(WidgetChromeContext)
  const given = useContext(WidgetCloseContext)
  const close = onClose ?? given
  const onPage = useWidgetPage()
  const keep = useContext(WidgetKeepContext)
  // The focus view's move (#468): out to the portal's page, or back in, when it supplies one.
  const moveTo = onPage.page ? onPage.popIn : onPage.popOut
  const move =
    moveTo === undefined
      ? undefined
      : onPage.page
        ? { label: onPage.back ?? 'Back to the ring', glyph: '↙', onClick: moveTo }
        : { label: 'Open the full page', glyph: '⤢', onClick: moveTo }
  const fold = useContext(WidgetCompactContext)
  const editing = chrome?.editing === true
  const movable = chrome !== null && (editing || !chrome.locked)
  const pin =
    lock ??
    (chrome === null || editing
      ? undefined
      : { locked: chrome.locked, onToggle: chrome.onToggleLock })
  const drag = (e: MouseEvent) => {
    if (chrome === null || e.button !== 0) return
    if (e.target instanceof Element && e.target.closest(INTERACTIVE) !== null) return
    e.preventDefault()
    chrome.onDragStart()
  }
  // A saved per-widget choice wins; else the default, only for a widget with a compact line.
  const enabled =
    fold !== null &&
    (fold.setting === null ? compact !== undefined && fold.defaultOn : fold.setting === 'on')
  // Without a compact line, the status line is the line's state text, so the body skips it.
  const state = compact === undefined ? subtitle : compact.state
  const status = compact === undefined ? undefined : subtitle
  return (
    <div data-wb-family={shown} data-wb-page={page} className={cx(styles.frame, className)}>
      <section className={styles.window} aria-label={title}>
        {/* The width is the content's, as in v0.1, so padding never squeezes the layout. */}
        <div style={width === undefined ? undefined : { width }}>
          {enabled ? (
            <>
              <header
                className={cx(
                  styles.line,
                  movable && styles.movable,
                  pin !== undefined && styles.pinned,
                )}
                data-wb-drag-handle=""
                data-wb-compact=""
                onMouseDown={movable ? drag : undefined}
              >
                <span
                  className={styles.dot}
                  style={{ background: `var(--wb-tone-${compact?.tone ?? 'neutral'})` }}
                  aria-hidden
                />
                <h1 className={styles.lineTitle}>{title}</h1>
                {compact?.value !== undefined && (
                  <span className={styles.lineValue}>{compact.value}</span>
                )}
                {state !== undefined && <span className={styles.lineState}>{state}</span>}
              </header>
              {fold.expanded && (
                <div
                  className={cx(!fold.reducedMotion && styles.fade)}
                  data-wb-body=""
                  data-wb-fade={fold.reducedMotion ? undefined : ''}
                >
                  {(status !== undefined || actions !== undefined) && (
                    <div className={styles.status}>
                      {status !== undefined && <p className={styles.subtitle}>{status}</p>}
                      {actions !== undefined && <div className={styles.actions}>{actions}</div>}
                    </div>
                  )}
                  {children}
                </div>
              )}
            </>
          ) : (
            <>
              <header
                className={cx(styles.header, movable && styles.movable)}
                data-wb-drag-handle=""
                onMouseDown={movable ? drag : undefined}
              >
                <div className={styles.titles}>
                  <h1 className={styles.title}>{title}</h1>
                  {subtitle !== undefined && <p className={styles.subtitle}>{subtitle}</p>}
                </div>
                {actions !== undefined && <div className={styles.actions}>{actions}</div>}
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
                    className={styles.close}
                    aria-label={move.label}
                    title={move.label}
                    onClick={move.onClick}
                  >
                    <span aria-hidden>{move.glyph}</span>
                  </button>
                )}
                {close !== null && (
                  <button
                    type="button"
                    className={styles.close}
                    aria-label={`Close ${title}`}
                    onClick={close}
                  >
                    ×
                  </button>
                )}
              </header>
              {children}
            </>
          )}
        </div>
      </section>
      {editing && (
        <div
          className={styles.arranging}
          title="Drag to move. Untick Arrange widgets in the tray when done."
          data-testid="arranging"
          onMouseDown={drag}
        />
      )}
      {pin !== undefined && (
        <LockPin className={styles.pin} locked={pin.locked} onToggle={pin.onToggle} />
      )}
    </div>
  )
}
